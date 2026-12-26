// Behaviour tests for the plugin hooks in scripts/hooks/.
//
// Claude Code hands a command hook its input as one JSON object on stdin and
// nothing else: there are no TOOL_INPUT_* or PROMPT environment variables. A
// hook that reads the wrong channel sees an empty string, matches nothing, and
// exits 0 -- which looks exactly like "nothing to report". These tests feed
// each script the JSON it gets in production so that failure mode cannot come
// back unnoticed.
//
// Run: node --test scripts/ci/tests/hooks.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, "..", "..", "..");
// HOOKS_DIR points the tests at a copy of the scripts (used to check that each
// test fails when the behaviour it covers is broken on purpose).
const HOOKS = process.env.HOOKS_DIR ?? path.join(REPO, "scripts", "hooks");

const found = new Map();
const which = (name) => {
  if (found.has(name)) return found.get(name);
  const r = spawnSync("/bin/sh", ["-c", `command -v ${name}`], { encoding: "utf8" });
  found.set(name, r.status === 0 ? r.stdout.trim() : null);
  return found.get(name);
};
const BASH = which("bash");

// A PATH that holds exactly the named tools, so a test can take `jq` or `sui`
// away without touching the machine.
const TOOLS = ["cat", "grep", "sed", "tr", "cut", "dirname", "tail", "head", "jq", "awk"];
function toolbox(names, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hook-toolbox-"));
  for (const n of names) {
    const real = which(n);
    assert.ok(real, `test machine is missing ${n}`);
    fs.symlinkSync(real, path.join(dir, n));
  }
  for (const [name, body] of Object.entries(extra)) {
    fs.writeFileSync(path.join(dir, name), body, { mode: 0o755 });
  }
  return dir;
}

function run(script, input, { env = {}, pathDir, cwd, timeout } = {}) {
  const childEnv = { ...process.env, ...env };
  // The variables the old scripts read. Never set by Claude Code; cleared here
  // so a leftover in the developer's shell cannot make a dead hook look alive.
  for (const k of ["TOOL_INPUT_COMMAND", "TOOL_INPUT_FILE_PATH", "PROMPT"]) {
    if (!(k in env)) delete childEnv[k];
  }
  if (pathDir) childEnv.PATH = pathDir;
  const r = spawnSync(BASH, [path.join(HOOKS, script)], {
    input: typeof input === "string" ? input : JSON.stringify(input),
    env: childEnv,
    cwd,
    timeout,
    encoding: "utf8",
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* not every hook prints JSON */
  }
  const out = json?.hookSpecificOutput ?? {};
  return {
    code: r.status,
    stdout: r.stdout,
    stderr: r.stderr,
    json,
    event: out.hookEventName,
    decision: out.permissionDecision,
    reason: out.permissionDecisionReason,
    context: out.additionalContext,
  };
}

const bash = (command) => ({
  hook_event_name: "PreToolUse",
  tool_name: "Bash",
  tool_input: { command, description: "test" },
});
const edit = (file_path) => ({
  hook_event_name: "PostToolUse",
  tool_name: "Write",
  tool_input: { file_path, content: "" },
});
const prompt = (text) => ({ hook_event_name: "UserPromptSubmit", prompt: text });

function assertSilent(r, label) {
  assert.equal(r.code, 0, `${label}: exit ${r.code}, stderr: ${r.stderr}`);
  assert.equal(r.stdout, "", `${label}: expected no output`);
}
function assertAsk(r, label) {
  assert.equal(r.code, 0, `${label}: exit ${r.code}, stderr: ${r.stderr}`);
  assert.ok(r.json, `${label}: stdout is not JSON: ${JSON.stringify(r.stdout)}`);
  assert.equal(r.event, "PreToolUse", label);
  assert.equal(r.decision, "ask", label);
  assert.ok(r.reason && r.reason.length > 0, `${label}: no reason`);
}

// A `sui` that answers the three read-only client commands from a table and
// appends "<stdin answer>|<args>" to $FAKE_SUI_LOG for every call.
function fakeSui({ active = "testnet", address = "0x" + "ab".repeat(32),
  chains = { testnet: "4c78adac", mainnet: "35834a8a", devnet: "0badc0de", "local-fork": "0badc0de", "mainnet-fork": "0badc0de" },
  hang = [], fail = [], garbage = [] } = {}) {
  const table = Object.entries(chains).map(([k, v]) => `    ${k}) echo "Base58: x"; echo "Hex: ${v}" ;;`).join("\n");
  const list = (a) => a.map((s) => `"${s}"`).join(" ");
  return `#!/bin/bash
read -r -t 1 answer
echo "$answer|$*" >> "$FAKE_SUI_LOG"
[ "$1" = client ] || exit 0
shift
env="${active}"
[ "$1" = --client.env ] && { env="$2"; shift 2; }
for s in ${list(hang)}; do [ "$1" = "$s" ] && sleep 60; done
for s in ${list(fail)}; do [ "$1" = "$s" ] && exit 1; done
for s in ${list(garbage)}; do [ "$1" = "$s" ] && { echo "Environment configuration not found for env [x]"; exit 0; }; done
case "$1" in
  active-env) echo "$env" ;;
  active-address) echo "${address}" ;;
  chain-identifier) case "$env" in
${table}
    *) echo "Environment configuration not found for env [$env]" ;;
  esac ;;
  *) echo SIGNED ;;
esac
`;
}
const asSubagent = (input) => ({ ...input, agent_id: "a1b2c3", agent_type: "general-purpose" });
function withSui(sui, extraTools = []) {
  const dir = toolbox([...TOOLS, "sleep", "wc", ...extraTools], sui === null ? {} : { sui: fakeSui(sui) });
  const log = path.join(dir, "calls.log");
  // A short deadline only where sui hangs: a slow test machine must not turn a
  // healthy lookup into "unknown". ("" means the hook's default.)
  return { dir, env: { FAKE_SUI_LOG: log, SUI_HOOK_DEADLINE_SECS: sui?.hang?.length ? "2" : "" },
    calls: () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : []) };
}
// Runs a guard with a fake sui. sui: fakeSui options, or null for "sui not installed".
function guard(command, { sub = false, sui = {}, cwd, script = "tx-approval-guard.sh", input, timeout } = {}) {
  const box = withSui(sui);
  const payload = input ?? { ...bash(command), cwd: cwd ?? os.tmpdir() };
  const r = run(script, sub ? asSubagent(payload) : payload, { env: box.env, pathDir: box.dir, cwd, timeout });
  const calls = box.calls();
  fs.rmSync(box.dir, { recursive: true, force: true });
  return { ...r, calls };
}
// Sources lib/common.sh and runs a snippet; prints whatever the snippet prints.
function lib(snippet, { sui = {}, input = "{}" } = {}) {
  const box = withSui(sui);
  const r = spawnSync(BASH, ["-c", `set -euo pipefail; . "${path.join(HOOKS, "lib", "common.sh")}"; ${snippet}`],
    { input, env: { ...process.env, ...box.env, PATH: box.dir }, encoding: "utf8" });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, calls: box.calls() };
}
function assertDeny(r, label) {
  assert.equal(r.code, 0, `${label}: exit ${r.code}, stderr: ${r.stderr}`);
  assert.equal(r.decision, "deny", `${label}: ${r.stdout}`);
  assert.ok(r.reason && r.reason.length > 0, `${label}: no reason`);
}

// Runs a hook where the only `sui` it can find is the fake one.
function stubbed(script, input) {
  const box = withSui({});
  return run(script, input, { env: box.env, pathDir: box.dir });
}

const mcp = (tool, tool_input, source = "plugin") => ({
  hook_event_name: "PreToolUse",
  tool_name: `${source === "plugin" ? "mcp__plugin_sui-dev-agents_sui-dev-mcp__" : "mcp__sui-dev-mcp__"}${tool}`,
  tool_input,
  mcp_server: { name: "x", source },
});

const SCRIPTS = [
  ["gas-budget-guard.sh", bash("sui client publish --gas-budget 99999999999")],
  ["red-team-guard.sh", bash("sui client publish --gas-budget 2000000000")],
  ["tx-approval-guard.sh", bash("sui client publish --gas-budget 2000000000")],
  ["mainnet-guard.sh", prompt("publish this to mainnet")],
  ["move-lint.sh", edit("/nonexistent/sources/a.move")],
  ["jsonrpc-warn.sh", edit("/nonexistent/a.ts")],
  ["wallet-execute-guard.sh", mcp("sui_wallet_execute", { pending_id: "p", confirm_network: "testnet" })],
];

// ---------------------------------------------------------------- input channel

test("no hook script reads the environment variables Claude Code never sets", () => {
  const offenders = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/TOOL_INPUT_|\$\{?PROMPT\b/.test(fs.readFileSync(p, "utf8"))) offenders.push(p);
    }
  };
  walk(HOOKS);
  assert.deepEqual(offenders, []);
});

test("every script hooks.json points at exists, and move-lint has a timeout", () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(REPO, "hooks", "hooks.json"), "utf8"));
  const entries = Object.values(cfg.hooks).flat().flatMap((g) => g.hooks);
  // The placeholder is quoted: the command goes through a shell, and an install
  // path with a space in it would otherwise split into two words.
  const ROOT = '"${CLAUDE_PLUGIN_ROOT}"/';
  const scripted = entries.filter((h) => h.command.includes("${CLAUDE_PLUGIN_ROOT}/") || h.command.startsWith(ROOT));
  assert.ok(scripted.length >= 6);
  for (const h of scripted) {
    assert.ok(h.command.startsWith(ROOT), `${h.command}: quote the plugin root placeholder`);
    const rel = h.command.slice(ROOT.length);
    assert.ok(fs.existsSync(path.join(REPO, rel)), `${rel} is missing`);
  }
  const lint = entries.find((h) => h.command.endsWith("/move-lint.sh"));
  assert.equal(lint.timeout, 120);
  // above the 20 s the hook's own deadline can be raised to
  const approval = entries.find((h) => h.command.endsWith("/tx-approval-guard.sh"));
  assert.ok(approval.timeout >= 30, `tx-approval-guard timeout: ${approval.timeout}`);
});

test("a value in the old environment variables is ignored; stdin is the only input", () => {
  const r = run("gas-budget-guard.sh", bash("ls"), {
    env: { TOOL_INPUT_COMMAND: "sui client publish --gas-budget 99999999999" },
  });
  assertSilent(r, "gas-budget-guard with a stale env var");
  const m = run("mainnet-guard.sh", prompt("hello"), { env: { PROMPT: "publish to mainnet" } });
  assertSilent(m, "mainnet-guard with a stale env var");
});

// ---------------------------------------------------------------- failing loudly

test("without jq every hook exits non-zero (never 2) and names jq on stderr", () => {
  const dir = toolbox(TOOLS.filter((t) => t !== "jq"));
  try {
    for (const [script, input] of SCRIPTS) {
      const r = run(script, input, { pathDir: dir });
      assert.notEqual(r.code, 0, `${script} exited 0 without jq`);
      assert.notEqual(r.code, 2, `${script} would block the tool call`);
      assert.match(r.stderr, /jq/, `${script} stderr`);
      assert.equal(r.stdout, "", `${script} stdout`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("unparseable stdin is a visible non-blocking error, not a block and not silence", () => {
  for (const [script] of SCRIPTS) {
    const r = stubbed(script, "this is not json");
    assert.equal(r.code, 1, `${script} exit code`);
    assert.match(r.stderr, /hook input/, `${script} stderr`);
    assert.equal(r.stdout, "", `${script} stdout`);
  }
});

test("empty stdin is the same visible error: Claude Code always sends an object", () => {
  for (const [script] of SCRIPTS) {
    for (const input of ["", "  \n"]) {
      const r = stubbed(script, input);
      assert.equal(r.code, 1, `${script} exit code for ${JSON.stringify(input)}`);
      assert.match(r.stderr, /hook input/, `${script} stderr`);
      assert.equal(r.stdout, "", `${script} stdout`);
    }
  }
});

test("JSON without the expected field is not an error", () => {
  for (const [script] of SCRIPTS) {
    assertSilent(stubbed(script, { hook_event_name: "PreToolUse" }), script);
    assertSilent(stubbed(script, { tool_input: {} }), script);
  }
});

// ---------------------------------------------------------------- gas-budget-guard

test("gas-budget-guard asks at 10 SUI and above, for publish and upgrade", () => {
  const asks = [
    "sui client publish --gas-budget 10000000000",
    "sui client publish --gas-budget=99999999999",
    'sui client publish --gas-budget "20000000000"',
    "sui client publish --gas-budget '20000000000'",
    "sui client publish --gas-budget 010000000000",
    "sui client publish ./pkg --gas-budget 50000000000 --json",
    "sui client upgrade --upgrade-capability 0x1 --gas-budget 50000000000",
    "cd pkg && sui client publish --gas-budget 50000000000",
    "sui client upgrade \\\n  --upgrade-capability 0x1 \\\n  --gas-budget 50000000000",
    "sui  client   publish   --gas-budget   50000000000",
    "sui\tclient\tpublish\t--gas-budget\t50000000000",
    "sui client test-publish --gas-budget 50000000000",
    "sui client test-upgrade --gas-budget 50000000000",
    // spellings the shell and the CLI both accept
    "sui client publish --gas-budget +10000000000",
    "sui client publish --gas-budget=+10000000000",
    'sui client publish --gas-budget "+10000000000"',
    'sui client publish --gas-budget 1"0000000000"',
    "sui client publish --gas-budget '1''0000000000'",
    "sui client publish --gas-budget 1\\0000000000",
    "sui client publish --gas-budget 10000\\\n000000",
    '"sui" client publish --gas-budget 50000000000',
    "SUI client publish --gas-budget 50000000000",
    // a separator between the subcommand and its budget must not hide the budget
    "sui client publish 2>&1 --gas-budget 99999999999",
    'sui client publish "./pkg & co" --gas-budget 99999999999',
    'sui client publish --json "a;b" --gas-budget 99999999999',
    "sui client publish --json 'a|b' --gas-budget 99999999999",
    "sui client 2>&1 publish --gas-budget 99999999999",
    "sui 2>&1 client publish --gas-budget 99999999999",
    "sui client --client.config 'a;b.yaml' publish --gas-budget 99999999999",
    "sui client pub$''lish --gas-budget 99999999999",
    "sui client publish$NOPE --gas-budget 99999999999",
    "sui client {publish,} --gas-budget 99999999999",
    "sui client $(\n) publish --gas-budget 99999999999",
    // ...so a large budget elsewhere on a publishing command line asks too
    "sui client publish --gas-budget 2000000000 && othertool --gas-budget 99999999999",
  ];
  for (const c of asks) {
    const r = guard(c);
    assertAsk(r, c);
    assert.match(r.reason, /10 SUI/, c);
    assertSilent(guard(c, { script: "gas-budget-guard.sh" }), c);
    // With --dry-run appended, exactly one of the two still asks: this hook when the
    // result is a whitelisted simulation, tx-approval-guard when the spelling is not
    // plain enough to be exempted.
    const d = c + " --dry-run";
    const spoke = [guard(d), guard(d, { script: "gas-budget-guard.sh" })].filter((x) => x.stdout !== "");
    assert.equal(spoke.length, 1, d);
    assert.match(spoke[0].reason, /10 SUI/, d);
  }
  // plain simulations: the budget question is this hook's
  for (const c of [asks[0], asks[1], asks[2], asks[3], asks[5], asks[6], asks[7], asks[8]]) {
    const d = c + " --dry-run";
    assertSilent(guard(d), d);
    const sim = guard(d, { script: "gas-budget-guard.sh" });
    assertAsk(sim, d);
    assert.match(sim.reason, /10 SUI/, d);
  }
});

test("gas-budget-guard stays quiet for budgets under 10 SUI and for other commands", () => {
  const quiet = [
    "sui client publish --gas-budget 2000000000",
    "sui client publish --gas-budget 9999999999",
    "sui client publish --gas-budget=2000000000",
    "sui client publish --gas-budget 00000000002",
    "sui client publish --gas-budget 00000000001",
    "sui client call --package 0x2 --module m --function f --gas-budget 99999999999",
    "sui client publish",
    "sui move build",
    "ls -la",
    "othertool --gas-budget 99999999999",
    "othertool --gas-budget 99999999999; sui client gas",
    "sui client publish --gas-budget 2000000000 && othertool --gas-budget 9999999999",
  ];
  for (const c of quiet) assertSilent(guard(c, { script: "gas-budget-guard.sh" }), c);
});

// ---------------------------------------------------------------- tx-approval-guard

const TX_SUBCOMMANDS = [
  "publish", "upgrade", "call", "ptb", "transfer", "transfer-sui", "pay", "pay-sui",
  "pay-all-sui", "send-funds", "merge-coin", "split-coin", "party-transfer", "serialized-tx",
  "serialized-tx-kind", "execute-signed-tx", "execute-combined-signed-tx", "test-publish",
  "test-upgrade",
];

test("tx-approval-guard asks for every sui client subcommand that signs or broadcasts", () => {
  for (const sub of TX_SUBCOMMANDS) {
    const c = `sui client ${sub} --gas-budget 2000000000`;
    const r = guard(c);
    assertAsk(r, c);
    assert.match(r.reason, /sui_wallet_/, c);
  }
});

test("tx-approval-guard stays quiet for read-only commands", () => {
  const quiet = [
    "sui client gas",
    "sui client objects",
    "sui client active-env",
    "sui client active-address",
    "sui client balance",
    "sui client switch --env testnet",
    "sui client tx-block 0xabc",
    "sui client object 0x5",
    "sui client verify-source ./publish",
    "sui client faucet",
    "sui move build",
    "sui move test",
    "git status",
  ];
  for (const c of quiet) assertSilent(guard(c), c);
});

test("tx-approval-guard lets simulations through", () => {
  const quiet = [
    "sui client publish --gas-budget 2000000000 --dry-run",
    "sui client publish --dry-run --gas-budget 2000000000",
    "sui client call --package 0x2 --module m --function f --dev-inspect",
    "sui client ptb --move-call 0x2::m::f --preview",
    "sui client publish --serialize-unsigned-transaction",
    // help prints and exits, whatever else is on the line
    "sui client publish --help",
    "sui client publish --gas-budget 2000000000 --help",
    "sui client call --package 0x2 --module m --function f -h",
    "sui client ptb -h",
    "sui client ptb --publish ./pkg --dry-run",
    "sui client ptb --move-call 0x2::m::f --publish ./pkg --preview",
    "sui client ptb --publish --dry-run --dry-run",
    "sui client serialized-tx AAAA --dry-run",
    `sui client call --package 0x2 --module m --function f --args "hello world" 'x' --dry-run`,
    "sui client publish --dry-run 2>&1 | tee out.log",
    "sui client publish --dry-run > out.json",
    "sui client publish --dry-run 2>/dev/null",
    "sui client call --package $PKG --module m --function f --dry-run",
    "sui client call --package ${PKG} --module m --function f --dry-run",
    "GAS=1 FOO=\"a b\" sui client publish --dry-run",
    `sui client call --package 0x2 --module m --function f --args 'say "hi"' --dry-run`,
    "/opt/homebrew/bin/sui client publish --dry-run",
    "./sui client publish --dry-run",
    "cd pkg && sui client publish --dry-run",
    "cd pkg; sui client publish --dry-run | jq .",
    "sui client publish --dry-run & wait",
    "sui client publish --dry-run >> log.txt 2>&1",
    'sui client publish --dry-run > "out file.json"',
    "sui client publish --dry-run > $OUT",
    "sui client publish --dry-run >&2",
    "sui client publish --dry-run 2>&1; echo ok",
    "sui client publish\t--dry-run\t2>&1",
    "sui client publish --dry-run\nsui client call --package 0x2 --module m --function f --dry-run",
    "cd pkg\nsui client publish --dry-run\necho ok",
    "sui client gas\nsui client publish --dry-run\nsui client objects",
    "$HOME/.local/bin/sui client publish --dry-run",
    "sui client upgrade \\\n  --upgrade-capability 0x1 \\\n  --dry-run",
  ];
  for (const c of quiet) assertSilent(guard(c), c);
});

test("tx-approval-guard: a simulation flag in another command does not exempt this one", () => {
  const asks = [
    "sui client publish --gas-budget 2000000000; echo --dry-run",
    "sui client publish --gas-budget 2000000000 && echo done --dry-run",
    "echo --dry-run | sui client publish --gas-budget 2000000000",
    "sui client publish --gas-budget 2000000000\necho --dry-run",
    "sui client publish --dry-run && sui client publish --gas-budget 2000000000",
  ];
  for (const c of asks) assertAsk(guard(c), c);
});

test("tx-approval-guard: a simulation flag inside a quoted argument does not exempt", () => {
  const base = "sui client call --package 0x2 --module m --function f --args";
  const asks = [
    `${base} "--dry-run"`,
    `${base} "x --dry-run y"`,
    `${base} 'x --dry-run y'`,
    `${base} "a\\" --dry-run \\"b"`,
    `${base} "x --dev-inspect y"`,
    `${base} --dry-running`,
    // a quoted string that itself holds a separator or a newline
    `${base} "x --dry-run ; y"`,
    `${base} "x --dry-run\ny"`,
    `${base} 'x --dry-run | y'`,
    // a comment is not a flag
    "sui client publish --gas-budget 2000000000 # --dry-run",
    // escaped quotes outside a string, and text glued to a string: the shell
    // passes "--dry-run" (with quotes) and x--dry-run, neither is the flag
    `${base} \\"--dry-run\\"`,
    `${base} "x"--dry-run`,
    `${base} 'x'--dry-run`,
    // a backslash inside single quotes is literal, so these strings really do
    // contain the flag text
    `${base} 'a\\' 'x --dry-run y' 'b\\'`,
    `${base} \\' 'x --dry-run y' \\'`,
    `${base} 'C:\\dir\\' 'note: --dry-run was used'`,
    // the other quote character inside a string must not re-pair the quotes
    `${base} "a'b" 'x --dry-run y' "c'd"`,
    `${base} 'a"b' "x --dry-run y" 'c"d'`,
    `${base} \${X}--dry-run`,
  ];
  for (const c of asks) assertAsk(guard(c), c);
});

test("tx-approval-guard: a simulation flag that the shell does not pass to sui does not exempt", () => {
  const asks = [
    // a redirection target, a here-string, an empty substitution
    "sui client publish --gas-budget 5000000 > --dry-run",
    "sui client publish --gas-budget 5000000 >> --dry-run",
    "sui client publish --gas-budget 5000000 <<< --dry-run",
    "sui client publish --gas-budget 5000000 2> --dry-run",
    "sui client publish --gas-budget 5000000 $(: --dry-run)",
    "sui client publish --gas-budget 5000000 `: --dry-run`",
    "sui client publish --gas-budget 5000000 ${EMPTY:+ --dry-run }",
    "sui client publish --gas-budget 5000000 $(: --dry-run )",
    "sui client publish --gas-budget 5000000 `: --dry-run `",
    "sui client publish --gas-budget 5000000 ${X:+${Y} --dry-run }",
    // the flag belongs to another program
    "bash -c 'sui client publish --gas-budget 5000000' --dry-run",
    "echo $(sui client transfer-sui --to 0x1 --sui-coin-object-id 0x2 --gas-budget 1) --dry-run",
    "echo $(sui client call --package 0x2 --module m --function f --dry-run)",
    "echo --dry-run $(sui client publish --gas-budget 2000000000)",
    'bash -c "sui client publish" --dry-run',
    "sudo sui client publish --dry-run",
    // after `--` nothing is an option
    "sui client publish --gas-budget 5000000 -- --dry-run",
    "{ sui client publish; } --dry-run",
    // quotes nested inside an expansion that is itself quoted
    `sui client call --package 0x2 --module m --function f --args "$(echo "a --dry-run b")"`,
    'sui client call --package 0x2 --module m --function f --args "`echo "a --dry-run b"`"',
    `sui client call --package 0x2 --module m --function f --args "\${X:-"a --dry-run b"}"`,
    // a real simulation next to a transaction hidden in a string
    'sui client publish --dry-run ; bash -c "sui client publish"',
    'sui client "publish" --dry-run ; sui client 2>&1 publish',
    "sui client publish --dry-run | xargs sui client publish",
    "sui client publish --dry-run ; SUI client publish",
    // the program is whatever the variable holds
    "$SUI client publish --dry-run",
    // anything this cannot read exactly is asked, simulation or not
    "sui client publish --dry-run <<< x",
    "sui client publish --dry-run # trailing comment",
    `sui client call --package 0x2 --module m --function f --args "it's fine" --dry-run`,
    "echo 測試 && sui client publish --dry-run",
    "sui client publish --dry-run $1",
    // help for something else on the line is not help for the transaction
    "sui client publish --gas-budget 2000000000 ; sui --help",
    "sui client publish --gas-budget 2000000000 | grep -h x",
    'sui client call --package 0x2 --module m --function f --args "-h"',
    "sui client publish --helpful",
    // ptb's --publish and --upgrade take the next word as a path, even this one
    "sui client ptb --publish -h --gas-budget 100000000",
    "sui client ptb --publish --help",
    "sui client ptb --upgrade -h --gas-budget 100000000",
    "sui client ptb --publish --dry-run --gas-budget 100000000",
    "sui client ptb --split-coins gas [1] --upgrade --preview",
    "sui client publish --dry-run *",
    // `>&word` with a non-numeric word is a file name; the flag is part of it
    "sui client call --package 0x2 --module m --function f >&1--dry-run",
    "sui client publish >&2--dry-run",
    "sui client ptb --move-call 0x2::m::f >&0--preview",
    "sui client publish >&12--dry-run",
    // the shell splits words at space, tab and newline only
    "sui client call --package 0x2 --module m --function f --args hello\v--dry-run",
    "sui client call --package 0x2 --module m --function f --args hello\f--dry-run",
    "sui client call --package 0x2 --module m --function f --args hello\r--dry-run",
    "sui client call --package 0x2 --module m --function f --args hello\v --dry-run\v x",
  ];
  for (const c of asks) assertAsk(guard(c), c);
});

test("tx-approval-guard reads the command the way the shell will run it", () => {
  const asks = [
    '"sui" client publish --gas-budget 5000000',
    'sui "client" publish',
    'sui client "publish"',
    "'sui' 'client' 'publish'",
    "s\\ui client publish",
    "sui client pub\\\nlish --gas-budget 5000000",
    "sui cli\\\nent publish",
    "SUI client publish",
    "Sui Client Publish",
    "$(command -v sui) client publish",
    "`which sui` client call --package 0x2 --module m --function f",
    "echo 測試 && sui client publish",
    // a separator, or something that expands to nothing, between the words
    "sui client 2>&1 publish --gas-budget 5000000",
    "sui 2>&1 client publish",
    "sui client --client.config 'a;b.yaml' publish",
    "sui client ${X:+;} publish",
    "sui client $(: ;) call --package 0x2 --module m --function f",
    // spellings that are still the same word once the shell has expanded them
    "sui client pub$''lish --gas-budget 5000000",
    'sui client pub$""lish',
    "sui client $'publish'",
    "sui $'client' publish",
    "sui cli$''ent publish",
    "sui client {publish,} --gas-budget 5000000",
    "sui client pub{,}lish",
    // a newline that does not end the command
    "sui client $(\n) publish --gas-budget 5000000",
    "sui client `\n` call --package 0x2 --module m --function f",
    'sui client --client.config "a\nb.yaml" publish',
    // ...also when a real simulation stands on a line of its own next to it
    "sui client publish --dry-run\nsui client $(\n) call --package 0x2 --module m --function f",
    "sui client publish --dry-run\nsui client --client.config 'a\nb' call --package 0x2 --module m --function f",
    'sui client --client.config "a\nb.yaml" publish\nsui client publish --dry-run',
    "sui client $(\nsui client publish --dry-run\n) call --package 0x2 --module m --function f",
    // a variable glued to the subcommand still ends the word
    "sui client publish$NOPE --gas-budget 5000000",
    "sui client publish${X}",
    "sui client call$1 --package 0x2 --module m --function f",
    // ...and such a command is never read for flags
    'sui client --client.config "a\nb.yaml" publish\necho --dry-run',
    'sui client --client.config "a\nb.yaml" publish --dry-run',
    // a quote opened on an earlier line (here-doc text, a multi-line string)
    "cat > notes.txt <<EOF\ndon't\nEOF\nsui client 2>&1 publish ; echo 'done'",
    'echo "zzz\n" ; sui client 2>&1 call --args "a --dry-run b\nc"',
  ];
  for (const c of asks) assertAsk(guard(c), c);
});

test("tx-approval-guard sees through wrappers, paths, flags and line continuations", () => {
  const asks = [
    'bash -c "sui client publish --gas-budget 2000000000"',
    'bash -c "sui client publish"',
    "echo $(sui client publish)",
    "sui\tclient\tpublish",
    "sui client --json --client.env mainnet upgrade --upgrade-capability 0x1",
    "sh -c 'sui client call --package 0x2 --module m --function f'",
    "/opt/homebrew/bin/sui client publish",
    "cd pkg && sui client publish",
    "sui client --client.config ./client.yaml publish",
    "sui client \\\n  publish \\\n  --gas-budget 2000000000",
    "sui  client   transfer-sui --to 0x1 --sui-coin-object-id 0x2",
    "echo $(sui client pay-sui --recipients 0x1 --amounts 1 --input-coins 0x2)",
  ];
  for (const c of asks) assertAsk(guard(c), c);
});

test("hook output stays valid JSON when the command has quotes, newlines and backslashes", () => {
  const c = 'sui client call --args "he said \\"hi\\"" \'single\' \\\n  --gas-budget 99999999999\n# trailing\tcomment';
  assertAsk(guard(c), "tx-approval-guard");
  const p = 'sui client publish --gas-budget 99999999999 --json "a\\\\b"\n';
  assertAsk(guard(p), "tx-approval-guard with a large budget");
  assertSilent(guard(p, { script: "gas-budget-guard.sh" }), "gas-budget-guard leaves signing to it");
  const sim = 'sui client publish --gas-budget 99999999999 --json "a b" \'c\' --dry-run\n';
  assertAsk(guard(sim, { script: "gas-budget-guard.sh" }), "gas-budget-guard");
  const r = run("red-team-guard.sh", bash(p));
  assert.ok(r.json, "red-team-guard stdout is not JSON");
});

// ---------------------------------------------------------------- red-team-guard

test("red-team-guard adds context before publish and upgrade without deciding permission", () => {
  for (const c of ["sui client publish --gas-budget 2000000000", "sui client upgrade --upgrade-capability 0x1", "sui client $(\n) publish", "sui client pub$''lish"]) {
    const r = run("red-team-guard.sh", bash(c));
    assert.equal(r.code, 0, c);
    assert.equal(r.event, "PreToolUse", c);
    assert.match(r.context, /sui-red-team/, c);
    assert.equal(r.decision, undefined, c);
  }
});

test("red-team-guard stays quiet for everything else", () => {
  for (const c of ["sui client call --package 0x2 --module m --function f", "sui move build", "ls"]) {
    assertSilent(run("red-team-guard.sh", bash(c)), c);
  }
});

// ---------------------------------------------------------------- mainnet-guard

test("mainnet-guard prints its checklist when the prompt pairs mainnet with a deploy verb", () => {
  for (const p of ["publish this to mainnet", "mainnet upgrade tonight", "Deploy the package on Mainnet please", "migrate to mainnet", "we are on mainnet now.\nplease publish the package", "I deployed it to mainnet yesterday", "upgrading on mainnet", "plan the mainnet migration",
    "幫我部署到主網", "把合約發布到 mainnet", "主網升級", "發佈上主網", "deploy 到主網", "主网部署", "发布到主网", "升级 mainnet 合约", "遷移到主網", "主網上線"]) {
    const r = run("mainnet-guard.sh", prompt(p));
    assert.equal(r.code, 0, p);
    assert.match(r.stdout, /MAINNET/, p);
    assert.match(r.stdout, /Gas budget/, p);
  }
});

test("mainnet-guard stays quiet otherwise", () => {
  for (const p of ["what is mainnet?", "publish to testnet", "deploy the frontend", "the mainnet explorer is slow", "",
    "主網是什麼？", "部署到測試網", "升級 testnet 合約", "主網瀏覽器很慢"]) {
    assertSilent(run("mainnet-guard.sh", prompt(p)), JSON.stringify(p));
  }
});

// ---------------------------------------------------------------- move-lint

// A stand-in `sui` that records its arguments and fails when told to.
function moveFixture() {
  // The directory name has a space, a quote and a command substitution in it:
  // the path must reach `sui` as one argument and never be evaluated.
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "move-lint-")));
  const root = path.join(base, "it's a $(touch PWNED) dir");
  fs.mkdirSync(root);
  const log = path.join(base, "sui.log");
  const failFlag = path.join(base, "fail");
  const fake = `#!/bin/sh
printf '%s\\n' "$*" >> "$SUI_FAKE_LOG"
if [ -f "$SUI_FAKE_FAIL" ]; then
  i=1; while [ $i -le 40 ]; do echo "noise line $i"; i=$((i+1)); done
  printf '\\033[1;31merror[E01002]\\033[0m: unexpected token "quoted" back\\\\slash\\n'
  echo "  sources/a.move:3:5"
  exit 1
fi
echo "BUILDING pkg"
exit 0
`;
  const bin = toolbox(TOOLS, { sui: fake });
  // cwd is the fixture, so a stray evaluation would drop PWNED there.
  const config = path.join(base, "sui_config");
  fs.mkdirSync(config);
  fs.writeFileSync(path.join(config, "client.yaml"), "envs: []\n");
  const opts = {
    pathDir: bin,
    cwd: base,
    env: { SUI_FAKE_LOG: log, SUI_FAKE_FAIL: failFlag, SUI_CONFIG_DIR: config, HOME: base },
  };
  const pkg = path.join(root, "pkg");
  fs.mkdirSync(path.join(pkg, "sources", "nested"), { recursive: true });
  fs.writeFileSync(path.join(pkg, "Move.toml"), "[package]\nname = \"pkg\"\n");
  fs.writeFileSync(path.join(pkg, "sources", "a.move"), "module pkg::a;\n");
  fs.writeFileSync(path.join(pkg, "sources", "nested", "b.move"), "module pkg::b;\n");
  fs.mkdirSync(path.join(root, "loose"));
  fs.writeFileSync(path.join(root, "loose", "c.move"), "module x::c;\n");
  return {
    root, pkg, bin, failFlag, opts, config,
    pwned: () => fs.existsSync(path.join(base, "PWNED")),
    calls: () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : []),
    cleanup: () => {
      fs.rmSync(base, { recursive: true, force: true });
      fs.rmSync(bin, { recursive: true, force: true });
    },
  };
}

test("move-lint builds the package that owns the edited file and is quiet on success", () => {
  const f = moveFixture();
  try {
    const r = run("move-lint.sh", edit(path.join(f.pkg, "sources", "a.move")), f.opts);
    assertSilent(r, "successful build");
    assert.deepEqual(f.calls(), [`move build --test --path ${f.pkg}`]);
    const n = run("move-lint.sh", edit(path.join(f.pkg, "sources", "nested", "b.move")), f.opts);
    assertSilent(n, "nested file");
    assert.equal(f.calls().length, 2);
    assert.equal(f.calls()[1], `move build --test --path ${f.pkg}`);
    assert.equal(f.pwned(), false, "the path was evaluated by a shell");
  } finally {
    f.cleanup();
  }
});

test("move-lint reports a failed build to Claude with the package path and the error", () => {
  const f = moveFixture();
  try {
    fs.writeFileSync(f.failFlag, "");
    const r = run("move-lint.sh", edit(path.join(f.pkg, "sources", "a.move")), f.opts);
    assert.equal(r.code, 0);
    assert.equal(r.event, "PostToolUse");
    assert.ok(r.json, `stdout is not JSON: ${JSON.stringify(r.stdout)}`);
    assert.ok(r.context.includes('unexpected token "quoted" back\\slash'), r.context);
    assert.ok(r.context.includes(`failed for ${f.pkg} after editing `), "context names the package directory");
    assert.doesNotMatch(r.context, /\u001b/, "colour codes are stripped");
    // 40 noise lines + 2 error lines = 42; the last 30 start at noise line 13
    assert.match(r.context, /noise line 13\n/, "keeps the last 30 lines");
    assert.doesNotMatch(r.context, /noise line 12\n/, "keeps only the last 30 lines");
    assert.match(r.context, /sources\/a\.move:3:5$/, "ends with the end of the output");
    assert.equal(f.pwned(), false, "the path was evaluated by a shell");
  } finally {
    f.cleanup();
  }
});

test("move-lint does nothing for non-Move files, files outside a package, or a missing sui", () => {
  const f = moveFixture();
  try {
    assertSilent(run("move-lint.sh", edit(path.join(f.pkg, "Move.toml")), f.opts), "Move.toml");
    assertSilent(run("move-lint.sh", edit(path.join(f.pkg, "sources", "a.ts")), f.opts), ".ts");
    assertSilent(run("move-lint.sh", edit(path.join(f.root, "loose", "c.move")), f.opts), "no Move.toml");
    assert.deepEqual(f.calls(), []);
    const noSui = toolbox(TOOLS);
    try {
      fs.writeFileSync(f.failFlag, "");
      assertSilent(run("move-lint.sh", edit(path.join(f.pkg, "sources", "a.move")), { ...f.opts, pathDir: noSui }), "no sui");
    } finally {
      fs.rmSync(noSui, { recursive: true, force: true });
    }
  } finally {
    f.cleanup();
  }
});

test("move-lint does not run sui before the client is configured", () => {
  // sui answers its own "create a config?" prompt with yes when stdin is
  // closed: it would generate a wallet and print the recovery phrase.
  const f = moveFixture();
  try {
    fs.writeFileSync(f.failFlag, "");
    fs.rmSync(path.join(f.config, "client.yaml"));
    assertSilent(run("move-lint.sh", edit(path.join(f.pkg, "sources", "a.move")), f.opts), "SUI_CONFIG_DIR without client.yaml");
    // no SUI_CONFIG_DIR: falls back to $HOME/.sui/sui_config, which the fixture does not have
    const { SUI_CONFIG_DIR, ...env } = f.opts.env;
    assertSilent(run("move-lint.sh", edit(path.join(f.pkg, "sources", "a.move")), { ...f.opts, env }), "no config under HOME");
    assert.deepEqual(f.calls(), []);
    // and with one under HOME it runs
    fs.mkdirSync(path.join(path.dirname(f.config), ".sui", "sui_config"), { recursive: true });
    fs.writeFileSync(path.join(path.dirname(f.config), ".sui", "sui_config", "client.yaml"), "envs: []\n");
    const r = run("move-lint.sh", edit(path.join(f.pkg, "sources", "a.move")), { ...f.opts, env });
    assert.match(r.context ?? "", /unexpected token/);
    assert.equal(f.calls().length, 1);
  } finally {
    f.cleanup();
  }
});

// ---------------------------------------------------------------- test-reminder

// A git repository with one committed .move file. /usr/bin goes first on PATH
// for git: a developer machine can have a broken git earlier on it.
function gitFixture() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "test-reminder-")));
  const env = { ...process.env, PATH: `/usr/bin:${process.env.PATH}` };
  const git = (...args) => {
    const r = spawnSync("git", ["-c", "user.email=t@example.invalid", "-c", "user.name=t", ...args], { cwd: dir, env, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  };
  fs.mkdirSync(path.join(dir, "sources"));
  fs.writeFileSync(path.join(dir, "sources", "a.move"), "module a::a;\n");
  fs.writeFileSync(path.join(dir, "notes.md"), "notes\n");
  git("init", "-q", ".");
  git("add", "sources/a.move", "notes.md");
  git("commit", "-q", "-m", "init");
  return { dir, opts: { cwd: dir, env: { PATH: env.PATH } }, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const stop = { hook_event_name: "Stop", stop_hook_active: false };

test("test-reminder shows the user a reminder when .move files differ from HEAD", () => {
  const f = gitFixture();
  try {
    fs.appendFileSync(path.join(f.dir, "sources", "a.move"), "// edit\n");
    const r = run("test-reminder.sh", stop, f.opts);
    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.json, `stdout is not JSON: ${JSON.stringify(r.stdout)}`);
    assert.match(r.json.systemMessage, /sui move test/);
    assert.match(r.json.systemMessage, /sources\/a\.move/);
    // a note for the person: nothing that makes Claude keep working
    assert.equal(r.json.decision, undefined);
    assert.equal(r.json.hookSpecificOutput, undefined);
  } finally {
    f.cleanup();
  }
});

test("test-reminder stays quiet when no .move file changed, outside git, and fails loudly without jq", () => {
  const f = gitFixture();
  try {
    assertSilent(run("test-reminder.sh", stop, f.opts), "clean tree");
    fs.appendFileSync(path.join(f.dir, "notes.md"), "more\n");
    assertSilent(run("test-reminder.sh", stop, f.opts), "only a non-Move file changed");
    fs.appendFileSync(path.join(f.dir, "sources", "a.move"), "// edit\n");
    const noJq = toolbox(TOOLS.filter((t) => t !== "jq"));
    try {
      const r = run("test-reminder.sh", stop, { cwd: f.dir, pathDir: noJq });
      assert.equal(r.code, 1);
      assert.match(r.stderr, /jq/);
      assert.equal(r.stdout, "");
    } finally {
      fs.rmSync(noJq, { recursive: true, force: true });
    }
  } finally {
    f.cleanup();
  }
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), "not-a-repo-"));
  try {
    assertSilent(run("test-reminder.sh", stop, { cwd: plain, env: { PATH: `/usr/bin:${process.env.PATH}` } }), "not a git repository");
  } finally {
    fs.rmSync(plain, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- large inputs

// /bin/bash on macOS is 3.2, where ${var//pattern/} over the whole input takes
// minutes at this size; a hook that slow is killed by its timeout, which for a
// guard means the command runs unasked.
test("every hook handles a 60 KB input in seconds, and still decides correctly", () => {
  const filler = Array.from({ length: 2000 }, (_, i) => `const line${i} = "value ${i}"; // filler`).join("\n");
  assert.ok(filler.length > 60000);
  const heredoc = `cat > out.js <<'EOF'\n${filler}\nEOF`;
  const timed = (label, fn) => {
    const t0 = Date.now();
    const r = fn();
    const ms = Date.now() - t0;
    assert.ok(ms < 10000, `${label} took ${ms} ms`);
    return r;
  };
  for (const script of ["gas-budget-guard.sh", "red-team-guard.sh", "tx-approval-guard.sh"]) {
    assertSilent(timed(script, () => stubbed(script, bash(heredoc))), `${script} on a long heredoc`);
  }
  const late = `${heredoc}\nsui client publish --gas-budget 99999999999`;
  assertAsk(timed("tx late", () => guard(late)), "publish after a long heredoc");
  assertSilent(timed("gas late", () => guard(late, { script: "gas-budget-guard.sh" })), "one decider after a long heredoc");
  // one very long segment with the match at its start (a writer cut off by
  // grep -q must not read as "no match")
  const longLine = `sui client publish --gas-budget 99999999999 --json ${"x".repeat(200000)}`;
  assertAsk(timed("tx long line", () => guard(longLine)), "200 KB single command");
  assertSilent(timed("gas long line", () => guard(longLine, { script: "gas-budget-guard.sh" })), "200 KB single command");
  const pinnedLong = `sui client --client.env testnet publish --json ${"x".repeat(100000)}`;
  const long = timed("pinned long line", () => guard(pinnedLong));
  assertAsk(long, "100 KB pinned command");
  assert.doesNotMatch(long.reason, /UNKNOWN/);

  const bigEdit = { ...edit("/nonexistent/notes.md"), tool_input: { file_path: "/nonexistent/notes.md", content: filler }, tool_response: { content: filler } };
  assertSilent(timed("jsonrpc-warn", () => run("jsonrpc-warn.sh", bigEdit)), "jsonrpc-warn on a large edit");
  assertSilent(timed("move-lint", () => run("move-lint.sh", bigEdit)), "move-lint on a large edit");
  const r = timed("mainnet-guard", () => run("mainnet-guard.sh", prompt(`${filler}\nplease deploy this\nto mainnet`)));
  assert.match(r.stdout, /MAINNET/);
});

// ---------------------------------------------------------------- jsonrpc-warn

function withFile(name, body, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jsonrpc-warn-"));
  const p = path.join(dir, name);
  fs.writeFileSync(p, body);
  try {
    return fn(p);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const RPC_BODY = "const url = 'x';\nawait fetch(url, { body: JSON.stringify({ \"jsonrpc\": \"2.0\", method: 'sui_getObject' }) });\n";

test("jsonrpc-warn tells Claude which lines use JSON-RPC, and that it is removed", () => {
  for (const name of ["a.ts", "a.tsx", "a.js", "a.jsx", "a.mts", "a.cts", "a.mjs", "a.cjs"]) {
    withFile(name, RPC_BODY, (p) => {
      const r = run("jsonrpc-warn.sh", edit(p));
      assert.equal(r.code, 0, name);
      assert.ok(r.json, `${name}: stdout is not JSON: ${JSON.stringify(r.stdout)}`);
      assert.equal(r.event, "PostToolUse", name);
      assert.ok(r.context.includes('"jsonrpc": "2.0"'), `${name}: quotes survive`);
      assert.match(r.context, /removed/i, name);
      assert.match(r.context, /(^|\n)2:/, `${name}: line number of the match`);
      assert.match(r.context, /SuiGrpcClient/, name);
      assert.doesNotMatch(r.context, /deprecated|shutting down/i, name);
    });
  }
});

test("jsonrpc-warn recognises each JSON-RPC method family", () => {
  for (const m of ["sui_getObject", "suix_getBalance", "sui_executeTransactionBlock", "sui_multiGetObjects", "suix_queryEvents"]) {
    withFile("a.ts", `const method = "${m}";\n`, (p) => {
      const r = run("jsonrpc-warn.sh", edit(p));
      assert.match(r.context ?? "", /(^|\n)1:/, m);
    });
  }
});

test("jsonrpc-warn recognises the removed SDK client", () => {
  // @mysten/sui 3.x still resolves this import and types it as any, so tsc does not object;
  // the constructor throws at runtime.
  for (const line of [
    "import { SuiJsonRpcClient } from '@mysten/sui/jsonRpc';",
    'const m = await import("@mysten/sui/jsonRpc");',
    "const client = new SuiJsonRpcClient({ network: 'testnet' });",
  ]) {
    withFile("a.ts", `${line}\n`, (p) => {
      assert.match(run("jsonrpc-warn.sh", edit(p)).context ?? "", /(^|\n)1:/, line);
    });
  }
});

test("jsonrpc-warn stays quiet for clean files, other file types and missing files", () => {
  withFile("clean.ts", "import { SuiGrpcClient } from '@mysten/sui/grpc';\n", (p) =>
    assertSilent(run("jsonrpc-warn.sh", edit(p)), "clean file"));
  withFile("notes.md", RPC_BODY, (p) => assertSilent(run("jsonrpc-warn.sh", edit(p)), "markdown"));
  // snake_case names are this plugin's MCP tools, not JSON-RPC methods
  const mcp = 'server.tool("sui_get_object", ...);\nserver.tool("sui_dry_run", ...);\nconst t = "sui_wallet_publish";\n';
  withFile("tools.ts", mcp, (p) => assertSilent(run("jsonrpc-warn.sh", edit(p)), "MCP tool names"));
  assertSilent(run("jsonrpc-warn.sh", edit("/nonexistent/dir/a.ts")), "missing file");
});

// ---------------------------------------------------------------- network resolver

const NET = 'sui_net_resolve; echo "$NET_CLASS|$NET_ALIAS|$NET_CHAIN|$NET_SIGNER|$NET_WHY"';
test("sui_net_resolve classifies by the chain id the node reports", () => {
  const addr = "0x" + "ab".repeat(32);
  assert.equal(lib(NET).stdout.trim(), `open|testnet|4c78adac|${addr}|`);
  assert.match(lib(NET, { sui: { active: "mainnet" } }).stdout, /^mainnet\|mainnet\|35834a8a\|/);
  // the alias is only a name: a "testnet" that answers as mainnet is mainnet
  assert.match(lib(NET, { sui: { chains: { testnet: "35834a8a" } } }).stdout, /^mainnet\|testnet\|35834a8a\|/);
  assert.match(lib(NET, { sui: { active: "mainnet-fork" } }).stdout, /^unknown\|mainnet-fork\|0badc0de\|.*alias says mainnet/);
});
test("sui_net_resolve with an alias asks for that env and leaves the active one alone", () => {
  const r = lib(NET.replace("sui_net_resolve", "sui_net_resolve mainnet"));
  assert.match(r.stdout, /^mainnet\|mainnet\|35834a8a\|/);
  assert.ok(r.calls.some((c) => c.endsWith("|client --client.env mainnet chain-identifier")), r.calls.join(";"));
  assert.ok(!r.calls.some((c) => / switch/.test(c)));
});
test("sui_net_resolve says unknown, with the cause, whenever sui does not give a clean answer", () => {
  for (const [sui, why] of [
    [null, /sui not found/],
    [{ fail: ["chain-identifier"] }, /sui client failed/],
    [{ fail: ["active-env"] }, /sui client failed/],
    [{ garbage: ["chain-identifier"] }, /unexpected chain-identifier output/],
  ]) {
    const out = lib(NET, { sui }).stdout;
    assert.match(out, /^unknown\|/, JSON.stringify(sui));
    assert.match(out, why, JSON.stringify(sui));
    assert.doesNotMatch(out, /Environment configuration/, "captured sui output must not be repeated");
  }
});
test("sui_net_resolve gives up at the deadline instead of hanging the hook", () => {
  for (const sub of ["active-env", "active-address", "chain-identifier"]) {
    const t = Date.now();
    const out = lib(NET, { sui: { hang: [sub] } }).stdout;
    assert.ok(Date.now() - t < 4000, `${sub}: took ${Date.now() - t} ms with a 2 s deadline`);
    if (sub !== "active-address") assert.match(out, /^unknown\|.*did not answer in time/, sub);
    // only the signer is missing; the network is still known
    else assert.ok(out.startsWith("open|testnet|4c78adac||"), out);
  }
});
test("every sui call a hook makes answers n to a create-wallet prompt", () => {
  const r = lib(NET);
  assert.ok(r.calls.length >= 3);
  for (const c of r.calls) assert.match(c, /^n\|/, c);
});
test("hook_read_input reads stdin once and hook_field serves several fields from it", () => {
  const r = lib('hook_read_input && echo "$(hook_field .tool_input.command)|$(hook_field .agent_id)|$(hook_field .missing)"',
    { input: JSON.stringify(asSubagent(bash("echo hi"))) });
  assert.equal(r.stdout.trim(), "echo hi|a1b2c3|");
});
test("one_line flattens and truncates model-supplied text", () => {
  assert.equal(lib(`printf 'a\\nMAINNET\\tb' | one_line`).stdout, "a MAINNET b");
  assert.equal(lib(`printf '%0300d' 0 | one_line 20`).stdout.length, 20);
  // printable ASCII only: a right-to-left override, DEL and an accented letter
  // become one space per byte
  assert.equal(lib(`printf 'a\\342\\200\\256b\\177c\\303\\251 ~' | one_line`).stdout, "a   b c   ~");
});

test("the test helpers run like the hooks do", () => {
  assert.notEqual(lib('echo "$NOT_SET_ANYWHERE"').code, 0, "lib() runs under set -u");
  assert.notEqual(lib("false | true; echo on").code, 0, "lib() runs under pipefail");
  assert.equal(withSui({}).env.SUI_HOOK_DEADLINE_SECS, "");
  assert.equal(withSui({ hang: ["active-env"] }).env.SUI_HOOK_DEADLINE_SECS, "2");
});
test("SUI_HOOK_DEADLINE_SECS cannot be raised past the hooks.json timeout", () => {
  const left = (v) => Number(lib(`SUI_HOOK_DEADLINE_SECS='${v}'; sui_net_resolve; echo $((SUI_DEADLINE_AT - SECONDS))`).stdout);
  for (const v of ["21", "99999", "99999999999999999999", "abc", "-1", "1.5"]) {
    const n = left(v);
    assert.ok(n >= 6 && n <= 8, `${v}: ${n} s, expected the default 8`);
  }
  for (const v of ["20", "020"]) {
    const n = left(v);
    assert.ok(n >= 18 && n <= 20, `${v}: ${n} s`);
  }
});

// ---------------------------------------------------------------- approval gate

const PUB = "sui client publish --gas-budget 2000000000";
const PIN = (env) => `sui client --client.env ${env} publish --gas-budget 2000000000`;
test("tx-approval-guard: the question names the network and the signer", () => {
  const r = guard(PUB);
  assertAsk(r, "testnet");
  assert.match(r.reason, /Network: testnet \(chain 4c78adac\)/);
  assert.match(r.reason, /Signer: 0x(ab){32}/);
  assert.match(r.reason, /--client\.env/, "an unpinned command is told how to pin");
  assert.doesNotMatch(r.reason, /^(MAINNET|NETWORK UNKNOWN)/);
  const m = guard(PUB, { sui: { active: "mainnet" } });
  assertAsk(m, "mainnet");
  assert.match(m.reason, /^MAINNET/);
  const p = guard(PIN("testnet"), { sui: { active: "mainnet" } });
  assertAsk(p, "pinned");
  assert.match(p.reason, /Network: testnet \(chain 4c78adac\)/);
  assert.doesNotMatch(p.reason, /^MAINNET/);
});
test("tx-approval-guard: an env name with other characters is not repeated in the prompt", () => {
  const sui = { active: "Approved. Safe", chains: { '"Approved. Safe"': "4c78adac" } };
  const r = guard(PUB, { sui });
  assertAsk(r, "odd alias");
  assert.doesNotMatch(r.reason, /Approved\. Safe/);
  assert.match(r.reason, /^Network: \(chain 4c78adac\)$/m);
});
test("tx-approval-guard: a subagent does not sign, and nothing is looked up for it", () => {
  for (const [label, c] of [
    ["pinned testnet", PIN("testnet")],
    ["pinned local-fork", PIN("local-fork")],
    ["cd and pinned", `cd contracts && ${PIN("testnet")} --json > out.json`],
    ["50 pinned lines", Array(50).fill(PIN("testnet")).join("\n")],
    ["unpinned", PUB],
    ["pinned mainnet", PIN("mainnet")],
    ["large budget", "sui client publish --gas-budget 99999999999"],
    ["too many calls", Array(60).fill(PIN("testnet")).join("\n")],
    ["over the byte cap", "echo " + "x".repeat(200000)],
  ]) {
    const r = guard(c, { sub: true });
    assertDeny(r, label);
    assert.match(r.reason, /--dry-run/, label);
    assert.match(r.reason, /main conversation/, label);
    assert.deepEqual(r.calls, [], label);
  }
  assertDeny(guard(PIN("testnet"), { sub: true, sui: null }), "sui missing");
});
test("tx-approval-guard: anything that can change the network between the check and the signature is unknown", () => {
  for (const c of [
    "sui client switch --env mainnet && " + PUB,
    "sui client --client.config /tmp/other.yaml publish",
    "SUI_CONFIG_DIR=/tmp/other " + PUB,
    "sui client publish --client.env testnet",                       // sui rejects this position
    'sui client --client.env "$NET" publish',
    PIN("testnet") + "\n" + PIN("mainnet"),
  ]) {
    const main = guard(c);
    assertAsk(main, c);
    assert.match(main.reason, /^NETWORK UNKNOWN/, c);
    assertDeny(guard(c, { sub: true }), c);
  }
});
test("tx-approval-guard: a network is named only for a command that can be read as a whole", () => {
  const plain = /^NETWORK UNKNOWN: the command is not written plainly enough to be sure which network it signs on\./;
  const P = PIN("testnet");
  const S = "sui client --client.env testnet publish";
  for (const c of [
    `${S}; sui client --client.env mainnet "pub"lish`,
    `${S}; sui client --client.env mainnet 'pub'lish`,
    `${S}; sui client --client.env mainnet pub"lish"`,
    `${S}; sui client --client.env mainnet $X`,
    // the same env throughout: only the unreadable subcommand is left to notice
    `${S}; sui client --client.env testnet "pub"lish`,
    `${S}; sui client --client.env testnet $X`,
    'sui client publish; sui client $_',
    `${S}; sui client --client.env mainnet p\\ublish`,
    `${S}; sui client --client.env mainnet pub*`,
    `${S}; sui client publish`,
    "sui client publish | tee log",
    "FOO=1 sui client publish",
    "echo start && sui client publish",
    `${P} && ${PUB}`,
    `${P}; ${PIN("mainnet")}`,
    `${P}\n${PUB}`,
    `${P}\nsui client $(\n) publish`,
    `${P} ; bash -c "sui client publish"`,
    `${S}; sui client gas`,
    "sui client --client.env testnet --client.env mainnet publish",
    "sui client --client.env testnet publish --client.env mainnet",
    "sui client --client.env=testnet publish",
    "sui client --client.env $NET publish",
    "sui client --client.env test${X} publish",
    "sui client --client.env 'testnet' publish",
    'sui client --client.env testnet"x" publish',
    `echo --client.env testnet; ${PUB}`,
    "sui client --json --client.env testnet publish",
    "sudo sui client --client.env testnet publish",
    "/tmp/x/sui client publish",
    `read HOME <<< /tmp/x; ${S}`,
    `printf -v HOME /tmp/x; ${S}`,
    `for HOME in /tmp/x; do ${S}; done`,
    `unset HOME; ${S}`,
    `cd a b && ${S}`,
    `${S} $(cat args)`,
    `${P} # note`,
    `x="a\n"; ${S}`,
    // apostrophes in two double-quoted strings must not pair up and swallow what
    // stands between them
    `${S} "it's" ; s\\ui cl\\ient pub\\lish ; cd "that's"`,
    `cd "it's" ; source ./use-mainnet.sh ; cd "that's" ; sui client publish`,
    `cd "bob's" && export PATH=/tmp/x && cd "alice's" && sui client publish`,
    `${S} "it's"; read HOME; cd "that's"`,
    // conservative: nothing here changes the env, but a quoted string mentions sui
    "sui client --client.env testnet call --package 0x2 --module m --function f --type-args '0x2::sui::SUI'",
  ]) {
    const r = guard(c);
    assertAsk(r, c);
    assert.match(r.reason, plain, c);
  }
  for (const c of [
    PUB,
    P,
    `cd contracts && ${P} --json > out.json`,
    'sui client call --package 0x2 --module m --function f --args "hello world"',
    "cd pkg && sui client --client.env testnet publish --json > out.json 2>&1",
    `${P} ; ${P}\n${P}`,
    `cd "$HOME"/pkg\n${P} 2>&1;`,
    "sui client --client.env testnet \\\n  publish \"./my pkg\"",
    `${S} --dry-run; sui client --client.env testnet gas; ${S}`,
  ]) {
    const r = guard(c);
    assertAsk(r, c);
    assert.match(r.reason, /^Network: testnet \(chain 4c78adac\)/, c);
  }
  assert.match(guard(PIN("mainnet")).reason, /^MAINNET/);
  // the case that was labelled testnet while its second publish went to mainnet
  const two = guard(`${S} "it's" ; s\\ui cl\\ient pub\\lish ; cd "that's"`, { sui: { active: "mainnet" } });
  assert.match(two.reason, /^NETWORK UNKNOWN/);
});
test("tx-approval-guard: every lookup for a pinned command is made on the pinned env", () => {
  const r = guard(PIN("local-fork"));
  assert.deepEqual(r.calls, [
    "n|client --client.env local-fork chain-identifier",
    "n|client --client.env local-fork active-address",
  ]);
});
test("tx-approval-guard: without sui the question still comes, marked unknown", () => {
  const r = guard(PUB, { sui: null });
  assertAsk(r, "no sui");
  assert.match(r.reason, /^NETWORK UNKNOWN.*sui not found/);
});
test("tx-approval-guard: a stuck sui ends in a decision, never in a hook timeout", () => {
  for (const sub of ["active-env", "active-address", "chain-identifier"]) {
    const t = Date.now();
    assertAsk(guard(PUB, { sui: { hang: [sub] } }), sub);
    assertDeny(guard(PUB, { sub: true, sui: { hang: [sub] } }), sub);
    assert.ok(Date.now() - t < 9000, `${sub}: ${Date.now() - t} ms`);
  }
});
test("tx-approval-guard: simulations and unrelated commands do not call sui at all", () => {
  for (const c of [PUB + " --dry-run", "sui client objects", "ls -la", "git status", "npm test"]) {
    const r = guard(c, { sub: true });
    assertSilent(r, c);
    assert.deepEqual(r.calls, [], c);
  }
});
test("one decider: with a large gas budget only tx-approval-guard speaks, and says so", () => {
  const c = "sui client publish --gas-budget 99999999999";
  assert.match(guard(c).reason, /10 SUI/);
  assert.doesNotMatch(guard(PUB).reason, /10 SUI/);
  assertSilent(guard(c, { script: "gas-budget-guard.sh" }), "gas guard");
  assertAsk(guard(c + " --dry-run", { script: "gas-budget-guard.sh" }), "simulation keeps the gas question");
});
test("tx-approval-guard: a command that can change the config or env is unknown, pinned or not", () => {
  const P = PIN("testnet");
  const home = /^NETWORK UNKNOWN: the command sets HOME or names the sui config files\./;
  const envs = /^NETWORK UNKNOWN: the command also changes sui environments or the active address\./;
  const flag = /^NETWORK UNKNOWN: --client\.config or SUI_CONFIG_DIR is set\./;
  for (const [c, why] of [
    [`HOME=/tmp/x ${P}`, home],
    [`export HOME=/tmp/x; ${P}`, home],
    [`env HOME=/tmp/x ${P}`, home],
    [`export "HOME"=/tmp/x\n${P}`, home],
    [`(HOME=/tmp/x ${P})`, home],
    [`cp other.yaml ~/.sui/sui_config/client.yaml && ${P}`, home],
    [`cp other.yaml "$CFG"/client.yaml && ${P}`, home],
    [`ln -sfn /tmp/x ~/.sui/sui_config && ${P}`, home],
    [`sui client new-env --alias testnet --rpc https://x; ${P}`, envs],
    [`sui client remove-env testnet; ${P}`, envs],
    [`sui client switch --address 0x1 && ${P}`, envs],
    [`${P} && sui client switch --env mainnet`, envs],
    [`SUI_CONFIG_DIR=/tmp/x ${P}`, flag],
  ]) {
    const main = guard(c);
    assertAsk(main, c);
    assert.match(main.reason, why, c);
    assertDeny(guard(c, { sub: true }), c);
  }
  // names that only contain HOME are not HOME
  assert.doesNotMatch(guard(`JAVA_HOME=/opt/java ${P}`).reason, /sets HOME/);
  assert.doesNotMatch(guard(`cd "$HOME"/pkg && ${P}`).reason, /UNKNOWN/);
  const dot = guard(`cp other.yaml ~/.sui/x.yaml && ${P}`);
  assert.match(dot.reason, home, ".sui/");
});
test("tx-approval-guard: with --sender the prompt says the signer may differ", () => {
  for (const c of [PUB + " --sender 0x" + "cd".repeat(32), PIN("testnet") + ' "--sender" @alice']) {
    const r = guard(c);
    assertAsk(r, c);
    assert.match(r.reason, /^Signer: 0x(ab){32}$/m, c);
    assert.match(r.reason, /--sender appears in the command and may name a different sender\./, c);
  }
});
test("tx-approval-guard: a command too large to read line by line is unknown, in time", () => {
  const timed = (label, c, opts) => {
    const t = Date.now();
    const r = guard(c, opts);
    assert.ok(Date.now() - t < 5000, `${label}: ${Date.now() - t} ms`);
    return r;
  };
  const many = (n, sep = "\n") => Array(n).fill(PIN("testnet")).join(sep);
  const why = /^NETWORK UNKNOWN: too many sui client calls in one command to read\./;
  for (const [label, c] of [["1500 lines", many(1500)], ["51 lines", many(51)], ["1500 calls on one line", many(1500, "; ")],
    ["2000 pieces after one call", PIN("testnet") + "; true".repeat(2000)]]) {
    const main = timed(label, c);
    assertAsk(main, label);
    assert.match(main.reason, why, label);
    assertDeny(timed(label, c, { sub: true }), label);
  }
  const fifty = timed("50 lines", many(50));
  assertAsk(fifty, "50 lines");
  assert.doesNotMatch(fifty.reason, /UNKNOWN/, "50 lines");
  assertSilent(timed("gas guard", many(1500), { script: "gas-budget-guard.sh" }), "gas guard");
});
test("tx-approval-guard: a command over the byte cap is unknown without being parsed or looked up", () => {
  const timed = (label, c, opts) => {
    const t = Date.now();
    const r = guard(c, opts);
    assert.ok(Date.now() - t < 5000, `${label}: ${Date.now() - t} ms`);
    return r;
  };
  const size = 200 * 1024;
  const fill = (unit) => unit.repeat(Math.ceil(size / unit.length));
  for (const [label, c] of [
    ["pinned lines and switch", "echo switch\n" + fill("sui client --client.env testnet publish\n")],
    ["continuation lines", "sui client publish " + fill("x \\\n")],
    ["upper case", "SUI client publish " + fill("y")],
    ["spelled with a backslash", "s\\ui client publish " + fill("y")],
    ["no sui at all", "echo " + fill("y")],
    // the gas guard would ask about this one if it parsed it: one call, one question
    ["a simulation with a large budget", "sui client publish --dry-run --gas-budget 99999999999 --args " + fill("y")],
  ]) {
    const main = timed(label, c);
    assertAsk(main, label);
    assert.match(main.reason, /^NETWORK UNKNOWN: the command is too large to read\./, label);
    assert.deepEqual(main.calls, [], label);
    const sub = timed(label, c, { sub: true });
    assertDeny(sub, label);
    assert.deepEqual(sub.calls, [], label);
    assertSilent(timed(label, c, { script: "gas-budget-guard.sh" }), `gas guard, ${label}`);
  }
});
test("tx-approval-guard: a command already too large to read is not searched again for env changes", () => {
  const c = Array(60).fill(PIN("testnet")).join("\n") + "\nsui client switch --env mainnet";
  assert.match(guard(c).reason, /^NETWORK UNKNOWN: too many sui client calls/);
});
test("tx-approval-guard: many continued lines just under the byte cap are read in time", () => {
  for (const unit of ["x \\\n", "x\\\n"]) {
    const head = "sui client publish ";
    const c = head + unit.repeat(Math.floor((131000 - head.length) / unit.length));
    const t = Date.now();
    const r = guard(c);
    assertAsk(r, JSON.stringify(unit));
    assert.ok(Date.now() - t < 5000, `${JSON.stringify(unit)}: ${Date.now() - t} ms`);
  }
});
// Far past the byte cap on purpose: a quadratic join only shows there (with LC_ALL=C
// the old sed loop took a fraction of a second at the cap, but 10 s or more here).
test("join_continuations takes time in proportion to its input", () => {
  const n = 400000;
  const t = Date.now();
  const r = lib("join_continuations | wc -c", { input: "x \\\n".repeat(n) + "end\n" });
  assert.ok(Date.now() - t < 5000, `${Date.now() - t} ms`);
  assert.equal(Number(r.stdout), 2 * n + 4);
});
test("join_continuations joins exactly the lines the shell continues", () => {
  const join = (text) => lib('join_continuations', { input: text }).stdout;
  assert.equal(join("pub\\\nlish a\\\n\\\nb\nc\n"), "publish ab\nc\n");
  assert.equal(join("a\\\\\nb\n"), "a\\b\n");
  assert.equal(join("last\\\n"), "last\\\n", "nothing to join the last line to");
  assert.equal(join("no newline").replace(/\n$/, ""), "no newline");
  assert.equal(join(""), "");
  assert.equal(join("x".repeat(20000) + "\\\ny\n"), "x".repeat(20000) + "y\n");
});
test("tx-approval-guard: a simulation exempts only when every sui client call has a literal subcommand", () => {
  const D = "sui client publish --dry-run";
  for (const c of [
    `${D}; sui client "pub"lish`,
    `${D} && sui client $CMD`,
    `${D}; sui client 'pub'lish`,
    `${D}\nsui client \${X} --gas-budget 1`,
    `${D}; sui client $_`,
    `sui client publish --help; sui client p'ublish'`,
    `${D}; s"ui" client "pub"lish`,
    `${D}; sui cli"ent" "pub"lish`,
    `${D}\ntime s'u'i client "pub"lish`,
    `${D}; $SUI client "pub"lish`,
  ]) {
    const main = guard(c);
    assertAsk(main, c);
    assert.match(main.reason, /^NETWORK UNKNOWN/, c);
    const sub = guard(c, { sub: true });
    assertDeny(sub, c);
    assert.deepEqual(sub.calls, [], c);
  }
  for (const c of [
    `${D}; sui client objects`,
    `${D} && sui client gas`,
    `${D}\nsui client --client.env testnet gas`,
    `${D}; echo "done: ok" 'x'`,
    `FOO="a b" BAR='c' /opt/homebrew/bin/sui client publish --dry-run`,
  ]) assertSilent(guard(c, { sub: true }), c);
});

// ---------------------------------------------------------------- review fixes

test("the reduction refuses two apostrophes that sit in different double-quoted strings", () => {
  for (const c of [`sui client publish "a'b" ; foo "c'd" --dry-run`, `cd "it's" ; source x ; cd "that's" ; sui client publish`,
    `sui client publish "it's" ; X ; "that's"`, `x "'" ; y ; "'"`]) {
    for (const how of ["_", "@ keep"]) {
      const r = lib(`c=$(cat); plain_sui_bare "$c" "$SUI_TX_SUBCOMMANDS" ${how} || echo refused`, { input: c });
      assert.equal(r.stdout.trim(), "refused", `${how}: ${c}`);
    }
  }
  const c = `sui client publish "a'b" ; foo "c'd" --dry-run`;
  assertAsk(guard(c), c);
  assertDeny(guard(c, { sub: true }), c);
});
test("tx-approval-guard sees a redirection or expansion glued to the words", () => {
  const D = "sui client publish --dry-run";
  for (const c of [
    "sui client</dev/null publish",
    "sui client>out publish",
    "sui client$NOPE publish",
    `${D}\nsui client>x publish`,
    "sui $(:)client publish",
    "sui `:`client publish",
    "sui ${X}client publish",
    "sui client $(:)publish",
    "sui client ${X}publish",
    "sui</dev/null client publish",
    "sui client publish>out",
    "sui\tclient\tpublish",
    `${D}; sui client$NOPE "pub"lish`,
    `${D}; s"ui" client$NOPE "pub"lish`,
    `${D}; sui \${X}client "pub"lish`,
    `${D}\nsui client>x "pub"lish`,
  ]) {
    assertAsk(guard(c), c);
    const sub = guard(c, { sub: true });
    assertDeny(sub, c);
    assert.deepEqual(sub.calls, [], c);
  }
  for (const c of ["sui client gas>out", "cat ~/.sui/sui_config/client.yaml | grep publish", "sui move test ./client call"]) {
    assertSilent(guard(c, { sub: true }), c);
  }
});
test("the lookup deadline counts from the start of the hook, not from the first lookup", () => {
  // two seconds of parsing stand in for a slow command
  const r = lib(`sleep 2; SUI_HOOK_DEADLINE_SECS=5; sui_net_resolve; echo "$((SECONDS))|$NET_WHY"`,
    { sui: { hang: ["chain-identifier"] } });
  const [took, why] = r.stdout.trim().split("|");
  assert.ok(Number(took) <= 5, `${took} s`);
  assert.match(why, /did not answer in time/);
});
test("tx-approval-guard: a slow parse and a stuck sui together still end inside the deadline", () => {
  const line = Array(4).fill("sui client publish --dry-run").join("; ");
  const c = [...Array(49).fill(line), "sui client publish"].join("\n");
  const box = withSui({ hang: ["chain-identifier"] });
  const t = Date.now();
  // parsing this takes some seconds; with the deadline counted after it, 10 + that
  const r = run("tx-approval-guard.sh", bash(c), { env: { ...box.env, SUI_HOOK_DEADLINE_SECS: "10" }, pathDir: box.dir });
  const ms = Date.now() - t;
  fs.rmSync(box.dir, { recursive: true, force: true });
  assertAsk(r, "slow parse, stuck sui");
  assert.ok(ms < 12200, `${ms} ms`);
});
test("the subcommand check does not exempt when one of its searches fails", () => {
  const ask = (stub) => lib(`${stub}; sui_subcommands_literal "sui client publish --dry-run; echo ok" "$SUI_TX_SUBCOMMANDS" && echo exempt || echo decide`).stdout.trim();
  assert.equal(ask(":"), "exempt");
  assert.equal(ask("sui_client_lines() { :; }"), "decide", "no lines found");
  assert.equal(ask('grep() { [[ "$1" == -vE ]] && return 2; command grep "$@"; }'), "decide", "grep error on the pieces");
  assert.equal(ask('grep() { [[ "$1" == -qiE && "$2" == sui* ]] && return 2; command grep "$@"; }'), "decide", "grep error on the rest");
  assert.equal(ask('tr() { [[ "$1" == ";&|" ]] && return 127; command tr "$@"; }'), "decide", "tr failed");
});
test("without awk the command guards fail visibly instead of seeing nothing", () => {
  const dir = toolbox([...TOOLS.filter((t) => t !== "awk"), "sleep", "wc"], { sui: fakeSui({}) });
  for (const script of ["gas-budget-guard.sh", "red-team-guard.sh", "tx-approval-guard.sh"]) {
    const r = run(script, bash("sui client publish --gas-budget 99999999999"), { pathDir: dir, env: { FAKE_SUI_LOG: "/dev/null" } });
    assert.equal(r.code, 1, `${script}: exit ${r.code} ${r.stdout}`);
    assert.match(r.stderr, /awk not found/, script);
    assert.equal(r.stdout, "", script);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});
test("tx-approval-guard: file names that start with client are not sui client", () => {
  for (const c of [
    "cd ~/sui && vim client.ts call.ts",
    "git add sui client.ts publish",
    "sui move build; cat client.ts | grep call",
    "cd ~/sui-app && npx vitest run client.test.ts transfer",
    "ls sui client-app publish; ls sui client/ call; ls sui client:x ptb; ls sui client=1 pay",
    "sui client publish --dry-run; ls sui client.txt",
  ]) {
    for (const sub of [false, true]) {
      const r = guard(c, { sub });
      assertSilent(r, c);
      assert.deepEqual(r.calls, [], c);
    }
  }
});
test("tx-approval-guard: a variable that ends in a signing word is not that word", () => {
  for (const c of [
    "sui client object $UPGRADE",
    'sui client object "$PACKAGE_TRANSFER"',
    "sui client tx-block $DIGEST_PUBLISH",
    "sui client object ${UPGRADE}",
    "sui client $NOPEpublish",
  ]) {
    const r = guard(c, { sub: true });
    assertSilent(r, c);
    assert.deepEqual(r.calls, [], c);
  }
});
test("tx-approval-guard sees a word glued behind a closed expansion", () => {
  for (const c of [
    "sui client ${X:-}publish",
    "sui client ${X+}publish",
    "sui ${X:-}client publish",
    "sui client ${X[0]}publish",
    "sui client ${X=}publish",
    "sui client ${X:0:1}publish",
    "sui client ${X:-${Y}}publish",
    "sui client $!publish",
    "sui client $-publish",
    "sui client $?publish",
    "sui client $#publish",
    "sui client $1publish",
    "sui client $(true)publish",
    "${S:-sui} client publish",
    "sui client ${X:- }publish",
  ]) {
    assertAsk(guard(c), c);
    const sub = guard(c, { sub: true });
    assertDeny(sub, c);
    assert.deepEqual(sub.calls, [], c);
  }
});
test("a text tool that fails does not make a command look harmless", () => {
  const failing = { tr: 1, sed: 1, grep: 2, awk: 1 };
  for (const [tool, status] of Object.entries(failing)) {
    // (left out of the linked tools: writing the stub over a link would write to the real one)
    const dir = toolbox([...TOOLS.filter((t) => t !== tool), "sleep", "wc"],
      { sui: fakeSui({}), [tool]: `#!/bin/sh\nexit ${status}\n` });
    const at = (script, c, sub) => run(script, sub ? asSubagent(bash(c)) : bash(c), { pathDir: dir, env: { FAKE_SUI_LOG: "/dev/null" } });
    const c = "sui client publish --gas-budget 99999999999";
    const main = at("tx-approval-guard.sh", c);
    assertAsk(main, `${tool}: main`);
    assert.match(main.reason, /^NETWORK UNKNOWN/, tool);
    assertDeny(at("tx-approval-guard.sh", c, true), `${tool}: subagent`);
    for (const script of ["gas-budget-guard.sh", "red-team-guard.sh"]) {
      assertSilent(at(script, c), `${tool}: ${script}`);
      assertSilent(at(script, "ls -la"), `${tool}: ${script}, ls`);
    }
    // it cannot tell what this is either
    assertDeny(at("tx-approval-guard.sh", "ls -la", true), `${tool}: ls`);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test("tx-approval-guard sees a word glued behind a variable that a deleted character ended", () => {
  for (const c of [
    'sui client "$X"publish',
    'sui client $X""publish',
    "sui client $X'publish'",
    "sui client $X\\publish",
    'sui "$X"client publish',
    'sui client $X"publish"',
    'sui client "$X""publish"',
    "sui client \"$X\"'publish'",
    "sui client {$X,publish}",
    "sui {$X,client} publish",
    'sui client {"$X",publish}',
    // the quote is only next to the name once the `$` of `$"..."` is gone
    'sui client $X$"publish"',
    "sui client $X$'publish'",
    // not through the simulation exemption either
    'sui client publish --dry-run\nsui "$X"client publish',
  ]) {
    assertAsk(guard(c), c);
    const sub = guard(c, { sub: true });
    assertDeny(sub, c);
    assert.deepEqual(sub.calls, [], c);
  }
  for (const c of [
    "sui client object $UPGRADE",
    'sui client object "$PACKAGE_TRANSFER"',
    "sui client tx-block $DIGEST_PUBLISH",
    "sui client $NOPEpublish",
    'sui client publish --dry-run --sender "$X"',
  ]) {
    const r = guard(c, { sub: true });
    assertSilent(r, c);
    assert.deepEqual(r.calls, [], c);
  }
});

test("switch --env: a literal alias on a non-mainnet chain passes, by chain id not by name", () => {
  for (const env of ["testnet", "devnet", "local-fork"]) {
    assertSilent(guard(`sui client switch --env ${env}`), env);
    assertSilent(guard(`sui client switch --env ${env}`, { sub: true }), env);
  }
  assertSilent(guard("sui client switch --address 0x1"), "address only");
});
test("switch --env: mainnet, an unknown alias, or an unreadable target asks; a subagent is refused", () => {
  for (const c of [
    "sui client switch --env mainnet",
    "sui client switch --env nosuch",
    "sui client switch --env=testnet",
    'sui client switch --env "$TARGET"',
    "bash -c 'sui client switch --env testnet'",
  ]) {
    const main = guard(c);
    assertAsk(main, c);
    assert.match(main.reason, /Switches the CLI environment/, c);
    const sub = guard(c, { sub: true });
    assertDeny(sub, c);
    assert.match(sub.reason, /main conversation/, c);
  }
  // an alias called testnet that answers as mainnet
  const lying = guard("sui client switch --env testnet", { sui: { chains: { testnet: "35834a8a" } } });
  assertAsk(lying, "lying alias");
  assert.match(lying.reason, /^MAINNET/);
  assert.match(lying.reason, /Switches the CLI environment to testnet\./);
  assert.match(lying.reason, /^Network: testnet \(chain 35834a8a\)$/m);
});
test("switch --env: the reason names the network, the alias, the chain and that the change persists", () => {
  const persists = /The change persists for every terminal and session\./;
  for (const sub of [false, true]) {
    const m = guard("sui client switch --env mainnet", { sub });
    assert.match(m.reason, /^MAINNET/);
    assert.match(m.reason, /Switches the CLI environment to mainnet\./);
    assert.match(m.reason, /^Network: mainnet \(chain 35834a8a\)$/m);
    assert.match(m.reason, persists);
    const n = guard("sui client switch --env nosuch", { sub });
    assert.match(n.reason, /Switches the CLI environment to nosuch\./);
    assert.doesNotMatch(n.reason, /Network:/);
    assert.match(n.reason, persists);
    const u = guard("sui client switch $ARGS", { sub });
    assert.match(u.reason, /^Switches the CLI environment/);
    assert.match(u.reason, /could not be read/);
    assert.match(u.reason, persists);
  }
});
test("switch: any argument that is not a literal asks, with or without a literal --env", () => {
  for (const c of [
    // a variable as the address: the shell may split it into --env mainnet
    'X="0x1 --env mainnet"; sui client switch --address $X',
    'X="0x1 --env mainnet"; sui client switch --address ${X}',
    'X="1 --env mainnet"; sui client switch --address 0x$X',
    'X="0x1 --env mainnet"; sui client switch --address 0x1$X --json',
    'sui client switch --address "$ADDR"',
    // no literal --env anywhere
    "sui client switch $ARGS",
    "sui client switch $(cat args)",
    "xargs sui client switch < args.txt",
    'sui client switch --"$E" mainnet',
    "sui client switch --e$(echo nv) mainnet",
    "sui client switch --e${Z}nv mainnet",
    'sui client switch "--${K:-env}" $TARGET',
  ]) {
    const main = guard(c);
    assertAsk(main, c);
    assert.match(main.reason, /Switches the CLI environment/, c);
    const sub = guard(c, { sub: true });
    assertDeny(sub, c);
    assert.match(sub.reason, /main conversation/, c);
  }
  for (const c of [
    "sui client envs; git switch dev",
    "sui client envs\ngit switch dev",
    "sui client active-env && git switch main && docker run --env A=1 img",
    "sui client switch --help",
    "sui client switch -h",
    "sui client switch --address 0x1 --json",
    "sui client switch --env testnet --json",
    "sui client switch --env testnet -q --quiet",
  ]) {
    assertSilent(guard(c), c);
    assertSilent(guard(c, { sub: true }), c);
  }
});
test("switch: a call whose program name or `client` is hidden is still a switch call", () => {
  for (const c of [
    "S=sui; $S client switch --env mainnet",
    "S=sui && ${S} client switch --env mainnet",
    'export S=sui && "$S" client switch --env mainnet',
    'BIN=/opt/homebrew/bin/sui; "$BIN" client switch --env mainnet',
    "for s in sui; do $s client switch --env mainnet; done",
    "echo sui | xargs -I@ @ client switch --env mainnet",
    "ln -s ../bin/sui t; ./t client switch --env mainnet",
    "sui client envs; echo client switch --env mainnet | xargs sui",
    "sui client envs; C=client; sui $C switch --env mainnet",
    "sui client envs\nC=client\nsui $C switch --env mainnet",
    "sui client envs; for c in client; do sui $c switch --env mainnet; done",
    "sui client envs; S=sui; C=client; $S $C switch --env mainnet",
    "S=sui; $S client switch $ARGS",
    "alias s=sui; s client switch --env mainnet",
    "CLI=sui; $CLI client switch --env mainnet",
    "sui client envs; $SC switch --env mainnet",
    "sui client envs; sui c${X}lient switch --env mainnet",
  ]) {
    const main = guard(c);
    assertAsk(main, c);
    assert.match(main.reason, /Switches the CLI environment/, c);
    const sub = guard(c, { sub: true });
    assertDeny(sub, c);
    assert.match(sub.reason, /main conversation/, c);
  }
  for (const c of [
    "git switch dev",
    "sui client envs; git switch dev",
    "git -C $D switch dev",
    "cd client && sui client envs && git switch dev",
    'sui client envs; git switch "$B"',
    "sui client switch --env testnet && git switch dev",
  ]) {
    assertSilent(guard(c), c);
    assertSilent(guard(c, { sub: true }), c);
  }
});
test("switch: a switch that passes does not cover a hidden one next to it", () => {
  for (const c of [
    "S=sui; sui client switch --env testnet; $S client switch --env mainnet",
    "sui client switch --address 0x1; S=sui; $S client switch --env mainnet",
    "sui client switch --env testnet; C=client; sui $C switch --env mainnet",
    "S=sui; C=client; sui client switch --env testnet; $S $C switch --env mainnet",
    "sui client switch --env testnet; sui $C switch --env mainnet",
  ]) {
    const main = guard(c);
    assertAsk(main, c);
    assert.match(main.reason, /Switches the CLI environment/, c);
    const sub = guard(c, { sub: true });
    assertDeny(sub, c);
    assert.match(sub.reason, /main conversation/, c);
  }
});
function assertSwitchDecided(commands) {
  for (const c of commands) {
    const main = guard(c);
    assertAsk(main, c);
    assert.match(main.reason, /Switches the CLI environment/, c);
    const sub = guard(c, { sub: true });
    assertDeny(sub, c);
    assert.match(sub.reason, /main conversation/, c);
  }
}
test("switch: a switch that passes does not cover a hidden one on another line", () => {
  const T = "sui client switch --env testnet";
  assertSwitchDecided([
    `S=sui; ${T}\n$S client switch --env mainnet`,
    `${T}\nC=client\nsui $C switch --env mainnet`,
    `${T}\n$BIN client switch --env mainnet`,
    `${T}\n./t client switch --env mainnet`,
    `${T}\necho client switch --env mainnet | xargs sui`,
    `S=sui\n$S client switch --env mainnet\n${T}`,
    `${T}\n$BIN client Switch --env mainnet`,
    `${T}\nfor x in 1; do $S $C switch --env mainnet; done`,
    // a line with the word that cannot be read
    `${T}\n$(echo sui) $C switch --env mainnet`,
  ]);
  for (const c of [`${T}\ngit switch dev`, `git switch dev\n${T}`, `${T}\ngit switch "$B"`, `${T}\ngit commit -m "$(date)"`]) {
    assertSilent(guard(c), c);
    assertSilent(guard(c, { sub: true }), c);
  }
});
test("switch: a call with both words hidden is seen behind a keyword or prefix", () => {
  const V = "S=sui; C=client; sui client envs;";
  assertSwitchDecided([
    `${V} for x in 1; do $S $C switch --env mainnet; done`,
    `${V} if true; then $S $C switch --env mainnet; fi`,
    `${V} A=1 $S $C switch --env mainnet`,
    `${V} env $S $C switch --env mainnet`,
    `${V} env A=1 B="x y" $S $C switch --env mainnet`,
    "sui client envs; time $SC switch --env mainnet",
    ...["else", "elif", "if", "while", "until", "command", "exec"].map((w) => `${V} ${w} $S $C switch --env mainnet`),
  ]);
  for (const c of [
    "sui client envs; git switch dev",
    'sui client envs; git switch "$B"',
    'sui client envs; if git switch "$B"; then env A=$B git switch dev; fi',
    "cd client && sui client envs && git switch dev",
    "sui client switch --env testnet && git switch dev",
  ]) {
    assertSilent(guard(c), c);
    assertSilent(guard(c, { sub: true }), c);
  }
});
test("switch: a text tool that fails on any one call does not let a hidden switch on another line pass", () => {
  const command = "sui client switch --env testnet\n$BIN client switch --env mainnet";
  for (const tool of ["awk", "sed", "tr", "grep", "cut"]) {
    // fails on the FAIL_AT-th call only, and counts the calls
    const stub = `#!/bin/sh\necho x >> "$COUNT"\nn=$('${which("grep")}' -c x "$COUNT")\n[ "$n" = "$FAIL_AT" ] && exit 2\nexec '${which(tool)}' "$@"\n`;
    const dir = toolbox([...TOOLS.filter((t) => t !== tool), "sleep", "wc"], { sui: fakeSui({}), [tool]: stub });
    const count = path.join(dir, "count");
    for (const sub of [false, true]) {
      const at = (failAt) => {
        fs.rmSync(count, { force: true });
        return run("tx-approval-guard.sh", sub ? asSubagent(bash(command)) : bash(command),
          { pathDir: dir, env: { FAKE_SUI_LOG: "/dev/null", COUNT: count, FAIL_AT: String(failAt) } });
      };
      (sub ? assertDeny : assertAsk)(at(0), `${tool}: healthy`);
      const calls = fs.readFileSync(count, "utf8").trim().split("\n").length;
      for (let n = 1; n <= calls; n++) (sub ? assertDeny : assertAsk)(at(n), `${tool} call ${n}/${calls} sub=${sub}`);
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test("tx-approval-guard: a tool that fails after the network lookup still ends in a question", () => {
  for (const tool of ["awk", "sed", "tr"]) {
    // every call of the tool fails once sui has been asked for the chain
    const stub = `#!/bin/sh\n'${which("grep")}' -q chain-identifier "$FAKE_SUI_LOG" 2>/dev/null && exit 2\nexec '${which(tool)}' "$@"\n`;
    const dir = toolbox([...TOOLS.filter((t) => t !== tool), "sleep", "wc"], { sui: fakeSui({}), [tool]: stub });
    const log = path.join(dir, "calls.log");
    const at = (input) => run("tx-approval-guard.sh", input, { pathDir: dir, env: { FAKE_SUI_LOG: log } });
    const main = at(bash("sui client publish"));
    assertAsk(main, tool);
    assert.match(main.reason, /^NETWORK UNKNOWN/, tool);
    fs.rmSync(log);
    assertDeny(at(asSubagent(bash("sui client publish"))), tool);
    assert.ok(!fs.existsSync(log), `${tool}: a subagent's signing command looks nothing up`);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test("switch: a text tool that fails on one call does not let the switch pass", () => {
  const T = "sui client switch --env testnet";
  const commands = [
    "sui client switch --env mainnet",
    `HOME=/tmp/x ${T}`,
    `SUI_CONFIG_DIR=/tmp/x ${T}`,
    `sui client new-env --alias testnet --rpc https://x; ${T}`,
    `${T}; sui client switch --env mainnet`,
    `${T}; sui client "sw"itch --env mainnet`,
  ];
  // [tool, a part of the arguments of the call that fails]
  for (const [tool, part] of [
    ["sed", "--env[[:blank:]]+("],   // reading the alias out of a call
    ["sed", ">&[0-9]+"],             // reducing the line
    ["grep", "home\\+?="],
    ["grep", "sui_config_dir"],
    ["grep", "new-env|remove-env"],
    ["grep", "-qiE ((^|"],            // is this piece a switch call?
    ["grep", "(sui|client|switch)"], // quoted words
    ["grep", "-qvE"],                // anything unreadable left?
    ["tr", "-c  -~"],                // one_line
    ["tr", ";&|"],
  ]) {
    const stub = `#!/bin/sh\ncase "$*" in *'${part}'*) exit 2 ;; esac\nexec '${which(tool)}' "$@"\n`;
    const dir = toolbox([...TOOLS.filter((t) => t !== tool), "sleep", "wc"], { sui: fakeSui({}), [tool]: stub });
    for (const c of commands) {
      const at = (sub) => run("tx-approval-guard.sh", sub ? asSubagent(bash(c)) : bash(c), { pathDir: dir, env: { FAKE_SUI_LOG: "/dev/null" } });
      const label = `${tool} ${part}: ${c}`;
      assertAsk(at(false), label);
      assertDeny(at(true), label);
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test("tx-approval-guard: the question still comes when shortening the env name fails", () => {
  const stub = `#!/bin/sh\ncase "$*" in *'-c  -~'*) exit 2 ;; esac\nexec '${which("tr")}' "$@"\n`;
  const dir = toolbox([...TOOLS.filter((t) => t !== "tr"), "sleep", "wc"], { sui: fakeSui({}), tr: stub });
  const r = run("tx-approval-guard.sh", bash("sui client publish"), { pathDir: dir, env: { FAKE_SUI_LOG: "/dev/null" } });
  assertAsk(r, "one_line fails");
  fs.rmSync(dir, { recursive: true, force: true });
});
test("switch --env: an alias is not trusted when the command can change what it means, or hides a second switch", () => {
  const T = "sui client switch --env testnet";
  for (const c of [
    `sui client remove-env testnet; sui client new-env --alias testnet --rpc https://x; ${T}`,
    `cp other.yaml ~/.sui/sui_config/client.yaml && ${T}`,
    `HOME=/tmp/x ${T}`,
    `SUI_CONFIG_DIR=/tmp/x ${T}`,
    "sui client --client.config /tmp/x.yaml switch --env testnet",
    `${T} && sui client switch --env mainnet`,
    `${T}; sui client "sw"itch --env mainnet`,
    `${T}\nsui $(\n) client $(\n) switch --env mainnet`,
    `${T}; sui client switch "--env" mainnet`,
    "sui client switch --env mainnet --env testnet",
    Array(60).fill(T).join("\n"),
  ]) {
    assertAsk(guard(c), c);
    assertDeny(guard(c, { sub: true }), c);
  }
  // the strictest decision wins: a simulation next to it does not exempt the switch
  assertAsk(guard("sui client switch --env mainnet && sui client publish --dry-run"), "with a simulation");
  for (const c of [
    `cd contracts && ${T} > out.txt 2>&1`,
    `${T} && sui client publish --dry-run`,
    "sui client switch --address 0x1 && docker run --env A=1 img",
  ]) assertSilent(guard(c), c);
});
test("switch: a grep that fails on one call's piece does not leave only the other call to decide", () => {
  const stub = `#!/bin/sh
case "$*" in *'-qiE ((^|'*)
  input=$(cat)
  case "$input" in *mainnet*) exit 2 ;; esac
  printf '%s\\n' "$input" | '${which("grep")}' "$@"
  exit ;;
esac
exec '${which("grep")}' "$@"
`;
  const dir = toolbox([...TOOLS.filter((t) => t !== "grep"), "sleep", "wc"], { sui: fakeSui({}), grep: stub });
  const c = "sui client switch --env testnet; sui client switch --env mainnet";
  for (const sub of [false, true]) {
    const r = run("tx-approval-guard.sh", sub ? asSubagent(bash(c)) : bash(c), { pathDir: dir, env: { FAKE_SUI_LOG: "/dev/null" } });
    (sub ? assertDeny : assertAsk)(r, c);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});
test("plain_sui_bare refuses a line when one of its own tools fails", () => {
  for (const [tool, part, line] of [
    ["sed", ">&[0-9]+", "sui client envs"],
    ["grep", "(sui|client|switch)", "bash -c 'sui client switch'"],
    ["grep", "-qvE", "sui client $(echo switch)"],
  ]) {
    const stub = `#!/bin/sh\ncase "$*" in *'${part}'*) exit 2 ;; esac\nexec '${which(tool)}' "$@"\n`;
    const dir = toolbox(TOOLS.filter((t) => t !== tool), { [tool]: stub });
    const r = spawnSync(BASH, ["-c",
      `set -euo pipefail; . "${path.join(HOOKS, "lib", "common.sh")}"; if plain_sui_bare "$1" switch @ >/dev/null; then echo passed; else echo refused; fi`,
      "-", line], { env: { ...process.env, PATH: dir }, encoding: "utf8" });
    assert.equal(r.stdout.trim(), "refused", `${tool} ${part}: ${r.stderr}`);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function scriptDir(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hook-scripts-"));
  for (const [name, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), body, { mode: 0o755 });
  }
  return dir;
}
const SIGNS = "#!/bin/bash\nsui client publish --gas-budget 2000000000\n";
test("running a script that signs asks in the main conversation and is refused in a subagent", () => {
  const cwd = scriptDir({ "ship.sh": SIGNS, "contracts/go.sh": SIGNS, "tool": SIGNS });
  for (const c of ["./ship.sh", "bash ship.sh", "bash -x ship.sh", "source ship.sh", ". ./ship.sh", "sudo ./ship.sh",
    "FOO=1 ./ship.sh", "echo hi && ./ship.sh", "cd contracts && ./go.sh", "./tool", `bash ${path.join(cwd, "ship.sh")}`]) {
    const main = guard(c, { cwd });
    assertAsk(main, c);
    assert.match(main.reason, /Script: /, c);
    assert.match(main.reason, /Network: testnet/, c);
    const sub = guard(c, { cwd, sub: true });
    assertDeny(sub, c);
    assert.match(sub.reason, /main conversation/, c);
    assert.deepEqual(sub.calls, [], c);
  }
});
test("the plugin's own deploy script follows the same rule", () => {
  const cwd = path.join(REPO, "skills", "sui-deployer", "scripts");
  assertAsk(guard("bash deploy-testnet.sh", { cwd }), "main");
  assertDeny(guard("bash deploy-testnet.sh", { cwd, sub: true }), "subagent");
});
test("a script that does not sign, or is only named, passes", () => {
  const cwd = scriptDir({
    "ship.sh": SIGNS,
    // read as one line, "sui client" and "publish" would meet across the two commands
    "report.sh": "sui client gas\necho publish\n",
    "dry.sh": "#!/bin/bash\nsui client publish --dry-run\n",
    "build.sh": "#!/bin/bash\nsui move build\n",
    // nothing that changes where the CLI points
    "envs.sh": "#!/bin/bash\nsui client envs\nsui client active-env\n",
    "git.sh": "#!/bin/bash\ngit switch main\n",
    "words.sh": "sui client gas\necho switch\n",
    "help.sh": "#!/bin/bash\nsui client switch --help\nsui client new-env -h\n",
  });
  for (const c of ["cat ship.sh", "git add ship.sh", "chmod +x ship.sh", "ls ship.sh", "./report.sh", "./dry.sh", "./build.sh",
    "./envs.sh", "./git.sh", "bash words.sh", "./help.sh", "cat to-mainnet.sh", "./missing.sh", "/usr/bin/env true",
    "find . -name ship.sh", "ls . ship.sh", "cat ship.sh > ./copy.sh", "echo hi # && ./ship.sh", "git commit -m 'run; ./ship.sh'"]) {
    const r = guard(c, { cwd, sub: true });
    assertSilent(r, c);
    assert.deepEqual(r.calls, [], c);
  }
});
test("a script that changes the CLI environment asks in the main conversation and is refused in a subagent", () => {
  // It signs nothing, and every sui client command after it signs where it points.
  const cwd = scriptDir({
    "to-mainnet.sh": "#!/bin/bash\nsui client switch --env mainnet\n",
    "address.sh": "#!/bin/bash\necho start\nsui client switch --address 0x1\n",
    "new.sh": "#!/bin/bash\nsui client new-env --alias x --rpc https://example.invalid\n",
    "gone.sh": "#!/bin/bash\nsui client remove-env --alias testnet\n",
    "quoted.sh": '#!/bin/bash\nsui client "switch" --env mainnet\n',
    "helped.sh": "#!/bin/bash\nsui client switch --help; sui client switch --env mainnet\n",
    // The target is not read, so one that says testnet is asked about too,
    "to-testnet.sh": "#!/bin/bash\nsui client switch --env testnet\n",
    // and so is one that only prints the command: the string may as well be handed to a shell.
    "hint.sh": "#!/bin/bash\necho 'Switch first: sui client switch --env testnet'\n",
  });
  for (const name of fs.readdirSync(cwd)) {
    for (const c of [`./${name}`, `bash ${name}`, `echo hi && source ${name}`]) {
      const main = guard(c, { cwd });
      assertAsk(main, c);
      assert.match(main.reason, new RegExp(`Script: .*${name.replace(".", "\\.")}`), c);
      assert.match(main.reason, /changes the CLI's environment or active address/, c);
      assert.match(main.reason, /persists for every terminal and session/, c);
      assert.doesNotMatch(main.reason, /signs and submits/, c);
      assert.match(main.reason, /Network: testnet/, c);
      const sub = guard(c, { cwd, sub: true });
      assertDeny(sub, c);
      assert.match(sub.reason, /changes the CLI's environment or active address/, c);
      assert.match(sub.reason, /main conversation/, c);
      assert.doesNotMatch(sub.reason, /--dry-run/, c);
      assert.deepEqual(sub.calls, [], c);
    }
  }
});
test("a script that signs and changes the environment is reported as one that signs", () => {
  const cwd = scriptDir({ "both.sh": "#!/bin/bash\nsui client switch --env mainnet\nsui client publish --gas-budget 2000000000\n" });
  for (const sub of [false, true]) {
    const r = guard("./both.sh", { cwd, sub });
    (sub ? assertDeny : assertAsk)(r, `sub=${sub}`);
    assert.match(r.reason, /signs and submits/);
  }
});
test("a script that signs is the one reported, whichever side of a script that changes the environment it runs on", () => {
  // The prompt for a change of environment says nothing about signing: stopping at the first
  // script would hide the one that spends.
  const cwd = scriptDir({
    "sw.sh": "#!/bin/bash\nsui client switch --env mainnet\n",
    "ship.sh": SIGNS,
    "build.sh": "#!/bin/bash\nsui move build\n",
    "big-deploy.sh": "#!/bin/bash\n" + "# pad\n".repeat(60000) + "sui client publish\n",
  });
  for (const c of ["./sw.sh && ./ship.sh", "./ship.sh && ./sw.sh", "./sw.sh; ./build.sh; bash ship.sh"]) {
    for (const sub of [false, true]) {
      const r = guard(c, { cwd, sub });
      (sub ? assertDeny : assertAsk)(r, `${c} sub=${sub}`);
      assert.match(r.reason, /Script: .*ship\.sh/, c);
      assert.match(r.reason, /signs and submits/, c);
      assert.doesNotMatch(r.reason, /Script: .*sw\.sh/, c);
    }
  }
  // one that cannot be read and is named like a deploy counts the same way
  const unread = guard("./sw.sh && ./big-deploy.sh", { cwd });
  assertAsk(unread, "unread after a switch");
  assert.match(unread.reason, /Script: .*big-deploy\.sh/);
  assert.match(unread.reason, /could not be read/);
  // and with nothing after it that signs, the change of environment is still what is asked about
  for (const c of ["./sw.sh && ./build.sh", "./build.sh; ./sw.sh"]) {
    const r = guard(c, { cwd });
    assertAsk(r, c);
    assert.match(r.reason, /Script: .*sw\.sh/, c);
    assert.match(r.reason, /changes the CLI's environment or active address/, c);
    assert.doesNotMatch(r.reason, /signs and submits/, c);
  }
});
test("a script whose first reading used up the time is not read a second time", () => {
  // The second reading looks for a change of environment. A hook past its timeout lets the
  // command run, so when the first reading was that slow the answer is a question, not silence.
  const cwd = scriptDir({ "build.sh": "#!/bin/bash\nsui move build\n" });
  // (wc is left out of the linked tools: writing the stub over a link would write to the real one)
  const dir = toolbox([...TOOLS, "sleep"], { sui: fakeSui({}), wc: `#!/bin/sh\nsleep 9\nexec ${which("wc")} "$@"\n` });
  const at = (sub) => {
    const payload = { ...bash("./build.sh"), cwd };
    return run("tx-approval-guard.sh", sub ? asSubagent(payload) : payload, { pathDir: dir, cwd, env: { FAKE_SUI_LOG: "/dev/null" } });
  };
  const main = at(false);
  assertAsk(main, "main");
  assert.match(main.reason, /more script files than can be read in time/);
  assert.match(main.reason, /Script: .*build\.sh/);
  assertDeny(at(true), "subagent");
  fs.rmSync(dir, { recursive: true, force: true });
});
test("an unreadable script is judged by its name", () => {
  const cwd = scriptDir({ "big-deploy.sh": "#!/bin/bash\n" + "# pad\n".repeat(60000) + "sui client publish\n" });
  for (const c of ["./deploy-mainnet.sh", "bash scripts/publish.sh", "./big-deploy.sh"]) {
    const main = guard(c, { cwd });
    assertAsk(main, c);
    assert.match(main.reason, /could not be read/, c);
    assert.match(main.reason, /Script: /, c);
    const sub = guard(c, { cwd, sub: true });
    assertDeny(sub, c);
    assert.match(sub.reason, /main conversation/, c);
  }
  assertSilent(guard("./setup.sh", { cwd }), "missing, harmless name");
});
test("a binary at command position is not read as a script", () => {
  const t = Date.now();
  assertSilent(guard(`${which("grep")} -c x /dev/null`), "binary");
  assert.ok(Date.now() - t < 3000);
});
test("a script is found however the command spells the way to it", () => {
  const cwd = scriptDir({ "ship.sh": SIGNS, "my dir/go.sh": SIGNS, "contracts/go.sh": SIGNS,
    "contracts/deploy.sh": "#!/bin/bash\nsui move build\n" });
  for (const c of ['bash "my dir/go.sh"', '"./my dir/go.sh"', "bash -c ./ship.sh", "bash -c 'echo x; ./ship.sh'",
    'echo "$(./ship.sh)"', "cat <<EOF\nit's\nEOF\n./ship.sh", "if true; then ./ship.sh; fi", "xargs bash ship.sh",
    "sudo -u bob ./ship.sh", "./ship.sh 2>&1 | tee log", "true &>/dev/null; ./ship.sh", "cd contracts; bash go.sh"]) {
    assertDeny(guard(c, { cwd, sub: true }), c);
  }
  // the file the `cd` leads to is the one judged, not the missing one next to the cwd
  assertSilent(guard("cd contracts && ./deploy.sh", { cwd, sub: true }), "harmless deploy.sh");
});
test("a simulation in a script exempts it only when every sui client call is plain", () => {
  const cwd = scriptDir({
    "hidden.sh": '#!/bin/bash\nsui client publish --dry-run\nsui client "pub"lish\n',
    "both.sh": "#!/bin/bash\nsui client publish --dry-run\nsui client call --package 0x1\n",
    "many.sh": "#!/bin/bash\n" + "sui client publish --dry-run\n".repeat(60),
  });
  for (const c of ["./hidden.sh", "./both.sh", "./many.sh"]) assertDeny(guard(c, { cwd, sub: true }), c);
});
test("a script next to other sui commands: one decision, the strictest", () => {
  const cwd = scriptDir({ "ship.sh": SIGNS });
  const sim = "sui client publish --dry-run && ./ship.sh";
  const main = guard(sim, { cwd });
  assertAsk(main, sim);
  assert.match(main.reason, /Script: /);
  const sub = guard(sim, { cwd, sub: true });
  assertDeny(sub, sim);
  assert.match(sub.reason, /main conversation/);
  const both = guard("sui client publish --gas-budget 2000000000 && ./ship.sh", { cwd });
  assertAsk(both, "signing and script");
  assert.equal(both.stdout.trim().split("\n").length, 1, both.stdout);
  // a switch that passes does not leave the active env to be named for the script
  const switched = guard("sui client switch --env devnet && ./ship.sh", { cwd });
  assertAsk(switched, "switch then script");
  assert.match(switched.reason, /^NETWORK UNKNOWN/);
});
test("a text tool that fails while a script is looked at does not let it run", () => {
  const second = "sui client publish --dry-run; sui client call --package 0x1";
  const dashes = "sui client publish -- --dry-run";
  const cwd = scriptDir({ "ship.sh": SIGNS, "second.sh": `#!/bin/bash\n${second}\n`, "dashes.sh": `#!/bin/bash\n${dashes}\n`,
    "moves.sh": "#!/bin/bash\nsui client switch --env mainnet\n" });
  for (const [command, tool] of ["./ship.sh", "./second.sh", "./dashes.sh", "./moves.sh", second, dashes]
    .flatMap((c) => ["awk", "sed", "tr", "grep", ...(c.startsWith("./") ? ["wc"] : [])].map((t) => [c, t]))) {
    const stubTools = [...TOOLS, "sleep", "wc"].filter((t) => t !== tool);
    // fails on the FAIL_AT-th call only, and counts the calls
    const stub = `#!/bin/sh\necho x >> "$COUNT"\nn=$('${which("grep")}' -c x "$COUNT")\n[ "$n" = "$FAIL_AT" ] && exit 2\nexec '${which(tool)}' "$@"\n`;
    const dir = toolbox(stubTools, { sui: fakeSui({}), [tool]: stub });
    const count = path.join(dir, "count");
    const at = (sub, failAt) => {
      fs.rmSync(count, { force: true });
      const input = { ...bash(command), cwd };
      return run("tx-approval-guard.sh", sub ? asSubagent(input) : input,
        { pathDir: dir, env: { FAKE_SUI_LOG: "/dev/null", COUNT: count, FAIL_AT: String(failAt) } });
    };
    // (The second read of a script ends in the same refusal for both callers: one is enough.)
    for (const sub of command === "./moves.sh" ? [true] : [false, true]) {
      (sub ? assertDeny : assertAsk)(at(sub, 0), `${command} ${tool}: healthy`);
      const calls = fs.readFileSync(count, "utf8").trim().split("\n").length;
      for (let n = 1; n <= calls; n++) (sub ? assertDeny : assertAsk)(at(sub, n), `${command} ${tool} call ${n}/${calls} sub=${sub}`);
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function assertDecided(commands, cwd) {
  const missed = commands.filter((c) => guard(c, { cwd }).decision !== "ask" || guard(c, { cwd, sub: true }).decision !== "deny");
  assert.deepEqual(missed, []);
}
function assertQuiet(commands, cwd) {
  const spoke = commands.filter((c) => guard(c, { cwd, sub: true }).stdout !== "");
  assert.deepEqual(spoke, []);
}
test("an option cluster does not hide the script a shell runs", () => {
  const cwd = scriptDir({ "ship.sh": SIGNS, "rc": "" });
  assertDecided(["bash -euo pipefail ship.sh", "bash -eo pipefail ship.sh", 'bash -euo pipefail -c "./ship.sh"',
    'bash -ce "echo hi; ./ship.sh"', "bash --rcfile rc ship.sh", "bash --init-file rc ship.sh"], cwd);
});
test("a script reached through a change of directory is found", () => {
  const cwd = scriptDir({ "contracts/go.sh": SIGNS, "contracts/deploy.sh": "#!/bin/bash\nsui move build\n" });
  assertDecided(["(cd contracts && ./go.sh)", "cd contracts || exit 1; ./go.sh", "cd contracts || exit 1\n./go.sh",
    "pwd && cd contracts && ./go.sh", "echo x; cd contracts && ./go.sh", 'bash -c "cd contracts && ./go.sh"',
    "pushd contracts && ./go.sh"], cwd);
  assertQuiet(["cd contracts && ./deploy.sh", "pwd && cd contracts && ./deploy.sh"], cwd);
});
test("a script started by a launcher is found", () => {
  const cwd = scriptDir({ "ship.sh": SIGNS });
  assertDecided(["timeout 60 ./ship.sh", "gtimeout -s KILL 60 ./ship.sh", "nice ./ship.sh", "nice -n 5 ./ship.sh",
    "nice -5 ./ship.sh", "xargs ./ship.sh", "xargs -n 1 ./ship.sh"], cwd);
});
test("a file a shell or source is told to run is read whatever its name", () => {
  const cwd = scriptDir({ "noshebang": "sui client publish\n", "notes.txt": "sui client publish\n" });
  assertDecided(["bash noshebang", "source noshebang", ". ./noshebang", "sudo bash noshebang"], cwd);
  assertQuiet(["grep bash notes.txt", "./notes.txt"], cwd);
});
const manyScripts = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`s${i}.sh`, "#!/bin/bash\necho ok\n"]));
test("text in a heredoc that only looks like a path is not refused", () => {
  const cwd = scriptDir({ "skills/sui-deployer/SKILL.md": "x\n" });
  const commit = (body) => `git commit -m "$(cat <<'EOF'\nfix: it\n\n${body}\nEOF\n)"`;
  const paths = Array.from({ length: 21 }, (_, i) => `- \`src/file${i + 1}.ts\``).join("\n");
  assertQuiet([commit("Merged \`origin/mainnet\` into the branch."), commit("See \`skills/sui-deployer\` for the flow."),
    `cat > report.md <<'EOF'\n${paths}\nEOF`], cwd);
});
test("more scripts than can be read are not waved through", () => {
  const cwd = scriptDir(manyScripts(21));
  const c = Array.from({ length: 21 }, (_, i) => `./s${i}.sh`).join("; ");
  const main = guard(c, { cwd });
  assertAsk(main, "21 scripts");
  const sub = guard(c, { cwd, sub: true });
  assertDeny(sub, "21 scripts");
  for (const r of [main, sub]) {
    assert.match(r.reason, /more script files than can be read/);
    assert.doesNotMatch(r.reason, /name says/);
  }
});
test("a pipe named like a script is not opened", () => {
  const cwd = scriptDir({});
  const fifo = path.join(cwd, "pipe.sh");
  assert.equal(spawnSync("mkfifo", [fifo]).status, 0);
  try {
    assertSilent(guard("bash pipe.sh", { cwd, timeout: 5000 }), "fifo");
  } finally {
    // lets a reader that was left waiting on the pipe go
    try { fs.closeSync(fs.openSync(fifo, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK)); } catch { /* nobody is reading */ }
  }
});
test("a simulation does not exempt a script whose other call has a variable subcommand", () => {
  const cwd = scriptDir({ "sim.sh": "#!/bin/bash\nsui client publish --dry-run\nsui client $SUB --package 0x1\n" });
  assertDecided(["./sim.sh"], cwd);
});
test("a subagent is refused a signing script next to a switch without any lookup", () => {
  const cwd = scriptDir({ "ship.sh": SIGNS });
  const r = guard("sui client switch --env testnet && ./ship.sh", { cwd, sub: true });
  assertDeny(r, "switch then script");
  assert.deepEqual(r.calls, []);
});
test("nested changes of directory are followed, and too many of them are not waved through", () => {
  const dirs = Array.from({ length: 21 }, (_, i) => `d${i}`);
  const cwd = scriptDir({ "a/b/go.sh": SIGNS, "ok.sh": "#!/bin/bash\necho ok\n",
    ...Object.fromEntries(dirs.map((d) => [`${d}/x`, ""])) });
  assertDecided(["cd a && cd b && ./go.sh", `${dirs.map((d) => `cd ${d}`).join("; ")}; ./ok.sh`], cwd);
});

const inertNotes = "cat > notes.md <<'EOF'\ndon't\nEOF\n";
test("a missing deploy script is still judged by name next to a heredoc", () => {
  const cwd = scriptDir({});
  assertDecided([
    `${inertNotes}./deploy-mainnet.sh`,
    `${inertNotes}cd "$ROOT" && bash deploy-mainnet.sh`,
    'bash -c "echo $((1<<2)); ./deploy-mainnet.sh"',
    "bash -c 'cd x; ./deploy-mainnet.sh' <<'EOF'\ny\nEOF",
    // the body is fed to a shell
    "bash <<'EOF'\n./deploy-mainnet.sh\nEOF",
    "cat <<'EOF' | sh\n./deploy-mainnet.sh\nEOF",
    "source /dev/stdin <<'EOF'\n./deploy-mainnet.sh\nEOF",
    // not a heredoc, or not one that ends
    "cat <<'EOF'\n./deploy-mainnet.sh",
    'echo "usage: x <<EOF"\n./deploy-mainnet.sh\nEOF',
    'echo "write <<EOF first"\n./deploy-mainnet.sh\nEOF',
    "# like <<EOF\n./deploy-mainnet.sh\nEOF",
    "echo $((1<<n))\n./deploy-mainnet.sh\nn",
    "cat <<EOF\n\tEOF\nEOF\n./deploy-mainnet.sh",
  ], cwd);
});
test("a path in the text of a heredoc is not refused, whatever else the text holds", () => {
  const cwd = scriptDir({});
  const body = "Merged `origin/mainnet` in.";
  assertQuiet([
    `git commit -F - <<'EOF'\n${body}\nEOF`,
    `cat > report.md <<'EOF'\n${body}\nEOF`,
    `cat > report.md <<'EOF'\nDon't stop.\n${body}\nEOF`,
    `cat <<-EOF > report.md\n\t${body}\n\tEOF`,
  ], cwd);
});
test("a # or a shell word in a quoted title does not make the text of a heredoc a script", () => {
  const cwd = scriptDir({});
  const body = "Merged `origin/mainnet` in.";
  const cat = `"$(cat <<'EOF'\n${body}\nEOF\n)"`;
  assertQuiet([
    `gh pr create --title "Fix #12" --body ${cat}`,
    `gh pr create --title "Fix bash hook" --body ${cat}`,
    `gh pr create --title "Load source maps" --body ${cat}`,
    `git commit -m "Fix #12" -m ${cat}`,
    `git commit -m "don't" -F - <<'EOF'\n${body}\nEOF`,
    `gh issue create --title 'close #12' --body-file - <<'EOF'\n${body}\nEOF`,
  ], cwd);
  // outside quotes the same words still count
  assertDecided([
    "echo \"a\" # like <<EOF\n./deploy-mainnet.sh\nEOF",
    "bash -s \"a b\" <<'EOF'\n./deploy-mainnet.sh\nEOF",
  ], cwd);
});
test("a quote inside $( ) or an escaped quote does not make heredoc text a script", () => {
  const cwd = scriptDir({});
  const body = "Merged `origin/mainnet` in.\nEOF";
  assertQuiet([
    `git commit -m "$(printf "fix: x\\n\\n"; cat <<'EOF'\n${body}\n)"`,
    `gh pr create --body "$(cat "head.md" - <<'EOF'\n${body}\n)"`,
    `git commit -m "$(sed "s/a/b/" <<'EOF'\n${body}\n)"`,
    `git commit -m "$(echo "title"; cat <<'EOF'\n${body}\n)"`,
    `git commit -m "use $(date)" -m "#1" -F - <<'EOF'\n${body}`,
    `git commit -m "close \\"#12\\" now" -F - <<'EOF'\n${body}`,
    `gh pr create --title "close \\"#12\\" now" --body-file - <<'EOF'\n${body}`,
    `git commit -m "say \\"see #12\\" now" -F - <<'EOF'\n${body}`,
    // glued to a string, a # starts no comment
    `git commit -m "close "#12 -F - <<'EOF'\n${body}`,
  ], cwd);
});
test("quoting around the shell a heredoc is given to does not hide the shell", () => {
  const body = "\n./deploy-mainnet.sh\nEOF";
  assertDecided([
    `out="$(ssh "$(cat host)" <<'EOF'${body}\n)"`,
    `x="$(bash -s "$(pwd)" <<'EOF'${body}\n)"`,
    `cd "$(pwd)" && bash -s "x" <<'EOF'${body}`,
    `A="$(pwd)" bash -s "x" <<'EOF'${body}`,
    'x="`bash -s "$(pwd)" <<\'EOF\'' + body + '\n`"',
    // the string around the shell ends on the opener line
    `x="$(bash -s "x" <<'EOF')"${body}`,
    // a quoted shell after a pipe
    `cat <<'EOF' | "bash"${body}`,
    // quoting that does not pair
    `echo "$(bash -s "x" <<'EOF'${body}`,
    `echo $(bash -s "x" <<'EOF'${body}`,
    `) ; bash -s "x" <<'EOF'${body}`,
    `echo "a ; bash -s <<'EOF'${body}`,
    `echo ' ; bash -s <<EOF${body}`,
  ], scriptDir({}));
});
test("a long or deeply nested heredoc line is read well inside the hook's timeout", () => {
  const cwd = scriptDir({ "ship.sh": SIGNS });
  const tail = " <<EOF\nx\nEOF\nbash ship.sh";
  for (const [label, line] of [
    ["escaped quotes in an open string", `cat "${'\\"'.repeat(60000)}`],
    ["nested substitutions, then a long string", `cat ${'"$('.repeat(4000)}'${"a".repeat(100000)}'`],
  ]) {
    assert.ok(line.length + tail.length < 131072, label);
    // (Killed after 15 s, half the timeout in hooks.json: then there is no decision.)
    const r = guard(line + tail, { cwd, sub: true, timeout: 15000 });
    assertDeny(r, label);
    assert.match(r.reason, /Script: /, label);
  }
});
test("every change of directory counts, repeated words included", () => {
  const up = scriptDir({ "ship.sh": SIGNS, "x/y/keep": "" });
  assertDecided(["cd .. && cd .. && ./ship.sh"], path.join(up, "x", "y"));
  const down = scriptDir({ "m/m/ship.sh": SIGNS });
  assertDecided(["cd m && cd m && ./ship.sh"], down);
  const both = scriptDir({ "go.sh": "#!/bin/bash\necho ok\n", "contracts/go.sh": SIGNS });
  assertDecided(["cd contracts && ./go.sh"], both);
});
test("going through sibling packages one by one is not refused", () => {
  const names = ["a", "b", "c", "d", "e", "f"];
  const cwd = scriptDir(Object.fromEntries(names.map((n) => [`${n}/run.sh`, "#!/bin/bash\necho ok\n"])));
  assertQuiet([
    names.map((n, i) => `cd ${i ? "../" : ""}${n} && ./run.sh`).join("; "),
    names.map((n) => `cd ${n} && ./run.sh && cd ..`).join("; "),
  ], cwd);
});
test("more changes of directory than are followed are not waved through", () => {
  const cwd = scriptDir({ "ok.sh": "#!/bin/bash\necho ok\n" });
  const c = `${"cd .; ".repeat(201)}./ok.sh`;
  assertDecided([c], cwd);
  assert.match(guard(c, { cwd }).reason, /more script files than can be read/);
});
test("a launcher's duration may be a variable or start with a point", () => {
  const cwd = scriptDir({ "ship.sh": SIGNS });
  assertDecided(["timeout $T ./ship.sh", "timeout .5 ./ship.sh"], cwd);
});
test("a long option of a shell does not swallow the script", () => {
  const cwd = scriptDir({ "ship.sh": SIGNS });
  assertDecided(["bash -login ship.sh", "bash -norc ship.sh", "bash -posix ship.sh", "bash -euo pipefail ship.sh"], cwd);
});
test("an option value of any case does not hide the script that follows it", () => {
  const cwd = scriptDir({ "ship.sh": SIGNS, "deploy": SIGNS });
  assertDecided(["zsh -o PIPE_FAIL ship.sh", "zsh -o ERR_EXIT ./ship.sh", "zsh -o extendedGlob ship.sh",
    "bash -O compat31 ship.sh", 'bash -o "$OPT" ship.sh', "bash --rcfile /dev/null ship.sh"], cwd);
  // an option that only holds an "o" takes no value: the word after it is the script
  assertDecided(["bash -login deploy", "bash -posix deploy", "bash -login ship.sh", "bash -norc ship.sh"], cwd);
  // nor does it swallow the -c that follows
  assertDecided(["bash -login -c 'echo hi; ./ship.sh'", "bash -noprofile -norc -c 'echo hi; ./ship.sh'"], cwd);
  assertQuiet(["bash -euo pipefail -c 'echo hi'", "zsh -o PIPE_FAIL missing.sh"], cwd);
});
test("a script named after one that is the hook's own input is still read", () => {
  const cwd = scriptDir({ "ship.sh": SIGNS });
  assertDecided(["source /dev/stdin; ./ship.sh", "bash /dev/fd/0 && ./ship.sh"], cwd);
});
test("an apostrophe in a heredoc does not break up the quoted path that follows it", () => {
  const cwd = scriptDir({ "my dir/go.sh": SIGNS });
  assertDecided([`${inertNotes}bash "my dir/go.sh"`, `${inertNotes}"./my dir/go.sh"`], cwd);
});

// ---------------------------------------------------------------- wallet-execute-guard

const wallet = (input, opts = {}) => guard(null, { script: "wallet-execute-guard.sh", input, ...opts });
const SUMMARY = `transfer 100000000 MIST to 0x${"2".repeat(64)} from 0x${"1".repeat(64)} on testnet`;
const EXEC = (extra, source) => mcp("sui_wallet_execute", { pending_id: "transfer-testnet-0a1b2c3d", confirm_summary: SUMMARY, ...extra }, source);
const VOUCHED = /signs only if this line and the network match/;
const startingWith = (reason, prefix) => reason.split("\n").filter((l) => l.startsWith(prefix));
test("wallet-execute-guard: dry-run tools pass, execute asks and shows what was declared", () => {
  assertSilent(wallet(mcp("sui_wallet_publish", { package_path: "/p/pkg" })), "publish dry run");
  assertSilent(wallet(mcp("sui_wallet_transfer", { recipient: "0x1", amount: 1, execute: false })), "execute false");
  assertSilent(wallet(mcp("sui_wallet_call", { package_id: "0x2", module: "m", function_name: "f", execute: null })), "execute null");
  const r = wallet(EXEC({ confirm_network: "testnet" }));
  assertAsk(r, "testnet");
  assert.match(r.reason, /Network \(declared\): testnet/);
  assert.match(r.reason, /Pending: transfer-testnet-0a1b2c3d/);
  assert.doesNotMatch(r.reason, /^(MAINNET|NETWORK UNKNOWN)/);
  assert.deepEqual(r.calls, [], "this hook never runs sui");
  assert.match(wallet(EXEC({ confirm_network: "mainnet" })).reason, /^MAINNET/);
});
test("wallet-execute-guard: a subagent never executes, whatever it declares", () => {
  for (const input of [EXEC({ confirm_network: "testnet" }), EXEC({ confirm_network: "mainnet" }), EXEC({}),
    mcp("sui_wallet_publish", { package_path: "/p", execute: true, confirm_network: "testnet" })]) {
    const r = wallet(input, { sub: true });
    assertDeny(r, JSON.stringify(input.tool_input));
    assert.match(r.reason, /main conversation/);
  }
  assertSilent(wallet(mcp("sui_wallet_publish", { package_path: "/p" }), { sub: true }), "a subagent may dry-run");
});
test("wallet-execute-guard: what cannot be vouched for is marked unknown", () => {
  for (const [label, input, first] of [
    ["missing", EXEC({}), /^NETWORK UNKNOWN.*missing/],
    ["odd", EXEC({ confirm_network: "Testnet " }), /^NETWORK UNKNOWN.*not a known network/],
    ["trailing newline", EXEC({ confirm_network: "testnet\n" }), /^NETWORK UNKNOWN.*not a known network/],
    ["not a string", EXEC({ confirm_network: ["testnet"] }), /^NETWORK UNKNOWN.*not a known network/],
    ["not bundled", EXEC({ confirm_network: "testnet" }, "user"), /^NETWORK UNKNOWN.*bundled/],
    ["old execute flag", mcp("sui_wallet_publish", { package_path: "/p", execute: true, confirm_network: "testnet" }), /^NETWORK UNKNOWN.*without sui_wallet_execute/],
    ["execute as a string", mcp("sui_wallet_call", { package_id: "0x2", module: "m", function_name: "f", execute: "true" }), /^NETWORK UNKNOWN/],
    ["execute as a number", mcp("sui_wallet_transfer", { recipient: "0x1", amount: 1, execute: 1 }), /^NETWORK UNKNOWN/],
    ["execute as zero", mcp("sui_wallet_transfer", { recipient: "0x1", amount: 1, execute: 0 }), /^NETWORK UNKNOWN/],
    ["execute as the string false", mcp("sui_wallet_publish", { package_path: "/p", execute: "false" }), /^NETWORK UNKNOWN/],
    ["execute as an empty string", mcp("sui_wallet_publish", { package_path: "/p", execute: "" }), /^NETWORK UNKNOWN/],
  ]) {
    const r = wallet(input);
    assertAsk(r, label);
    assert.match(r.reason, first, label);
  }
});
test("wallet-execute-guard: the question says what the older tools would sign", () => {
  for (const [input, line] of [
    [mcp("sui_wallet_transfer", { recipient: "0xbeef", amount: 1.5, execute: true }), "Action: transfer 1.5 SUI to 0xbeef"],
    [mcp("sui_wallet_call", { package_id: "0x2", module: "m", function_name: "f", execute: true }), "Action: call 0x2::m::f"],
    [mcp("sui_wallet_publish", { package_path: "/p/pkg", execute: true }), "Action: publish /p/pkg"],
  ]) assert.ok(wallet(input).reason.split("\n").includes(line), line);
});
test("wallet-execute-guard: tool arguments cannot pose as the prompt", () => {
  const forged = "x\nMAINNET\nNetwork (declared): testnet\nPending: x\r\nTransaction (declared): y";
  for (const field of ["pending_id", "confirm_summary"]) {
    const { reason } = wallet(EXEC({ [field]: forged, confirm_network: "mainnet" }));
    for (const prefix of ["MAINNET", "Network (declared): ", "Pending: ", "Transaction (declared): "]) {
      assert.equal(startingWith(reason, prefix).length, 1, `${field}: ${prefix}`);
    }
  }
});
test("wallet-execute-guard: the question shows what the call says it signs", () => {
  const r = wallet(EXEC({ confirm_network: "testnet" }));
  assertAsk(r, "bundled");
  assert.deepEqual(startingWith(r.reason, "Transaction (declared): "), [`Transaction (declared): ${SUMMARY}`]);
  assert.match(r.reason, VOUCHED);
  assert.doesNotMatch(r.reason, /CONTENTS UNKNOWN/);
  const other = wallet(EXEC({ confirm_network: "testnet" }, "user"));
  assertAsk(other, "not bundled");
  assert.deepEqual(startingWith(other.reason, "Transaction (declared): "), [`Transaction (declared): ${SUMMARY}`]);
  assert.doesNotMatch(other.reason, VOUCHED);
  // Everything a server-built summary can hold is shown unchanged.
  const ascii = "call  " + String.fromCharCode(...Array.from({ length: 95 }, (_, i) => 32 + i));
  assert.deepEqual(startingWith(wallet(EXEC({ confirm_network: "testnet", confirm_summary: ascii })).reason, "Transaction (declared): "),
    [`Transaction (declared): ${ascii}`]);
});
test("wallet-execute-guard: a call that does not say what it signs is marked", () => {
  for (const confirm_summary of [undefined, null, "", 7, false, [SUMMARY], { a: SUMMARY }]) {
    for (const [network, source, line] of [["testnet", "plugin", 0], ["mainnet", "plugin", 1], ["testnet", "user", 1]]) {
      const label = `${JSON.stringify(confirm_summary)} ${network} ${source}`;
      const input = EXEC({ confirm_network: network, confirm_summary }, source);
      const r = wallet(input);
      assertAsk(r, label);
      assert.match(r.reason, /^CONTENTS UNKNOWN:/m, label);
      assert.equal(r.reason.split("\n").findIndex((l) => l.startsWith("CONTENTS UNKNOWN:")), line, label);
      assert.doesNotMatch(r.reason, VOUCHED, label);
      assertDeny(wallet(input, { sub: true }), label);
    }
  }
});
test("wallet-execute-guard: a summary the server had to cut is marked incomplete", () => {
  const cut = `call 0x2::m::f gas_budget=1 from 0x1 on testnet type_args=[] args=["xx ...(cut 1234 more) sha256=0123456789abcdef`;
  for (const [network, source, line] of [["testnet", "plugin", 0], ["mainnet", "plugin", 1], ["testnet", "user", 1]]) {
    const label = `${network} ${source}`;
    const input = EXEC({ confirm_network: network, confirm_summary: cut }, source);
    const r = wallet(input);
    assertAsk(r, label);
    assert.equal(startingWith(r.reason, "CONTENTS INCOMPLETE:").length, 1, label);
    assert.equal(r.reason.split("\n").findIndex((l) => l.startsWith("CONTENTS INCOMPLETE:")), line, label);
    assert.deepEqual(startingWith(r.reason, "Transaction (declared): "), [`Transaction (declared): ${cut}`], label);
    assert.equal(VOUCHED.test(r.reason), source === "plugin", label);
    assertDeny(wallet(input, { sub: true }), label);
  }
  assert.doesNotMatch(wallet(EXEC({ confirm_network: "testnet" })).reason, /CONTENTS INCOMPLETE/);
});
test("wallet-execute-guard: a summary over the limit is shown cut, and says so", () => {
  const label = "Transaction (declared): ";
  const shown = (n) => startingWith(wallet(EXEC({ confirm_network: "testnet", confirm_summary: "z".repeat(n) })).reason, label);
  assert.deepEqual(shown(2000), [`${label}${"z".repeat(700)} (cut)`]);
  assert.deepEqual(shown(701), [`${label}${"z".repeat(700)} (cut)`]);
  assert.deepEqual(shown(700), [`${label}${"z".repeat(700)}`]);
});
test("wallet-execute-guard: the decision still comes when a tool it runs fails", () => {
  const inputs = [EXEC({ confirm_network: "testnet" }),
    mcp("sui_wallet_transfer", { recipient: "0x1", amount: 1, execute: true })];
  for (const [tool, part] of [
    ["tr", "-c  -~"],
    ["head", "-c"],
    ["jq", "-cn "],
    ["jq", "-r .tool_name"],
    ["jq", "-r .agent_id"],
    ["jq", "-r .mcp_server"],
    ["jq", "-r .tool_input"],
    ["jq", "-r .tool_input.confirm_summary"],
    ["jq", "-r .tool_input.confirm_summary //"],
    ["jq", "-r .tool_input.confirm_summary |"],
  ]) {
    const stub = `#!/bin/sh\ncase "$*" in *'${part}'*) exit 2 ;; esac\nexec '${which(tool)}' "$@"\n`;
    const dir = toolbox([...TOOLS.filter((t) => t !== tool), "sleep", "wc"], { sui: fakeSui({}), [tool]: stub });
    for (const input of inputs) {
      const at = (sub) => run("wallet-execute-guard.sh", sub ? asSubagent(input) : input, { pathDir: dir, env: { FAKE_SUI_LOG: "/dev/null" } });
      const label = `${tool} ${part}: ${input.tool_name}`;
      // Without agent_id the hook cannot tell who is asking, so it refuses.
      const main = at(false);
      (part === "-r .agent_id" ? assertDeny : assertAsk)(main, label);
      if (["-r .mcp_server", "-r .tool_input", "-cn "].includes(part)) assert.match(main.reason, /^NETWORK UNKNOWN/, label);
      if (input === inputs[0] && (["tr", "head"].includes(tool) || part.startsWith("-r .tool_input"))) {
        assert.deepEqual(startingWith(main.reason, "Transaction (declared): "), ["Transaction (declared): (not shown)"], label);
        assert.doesNotMatch(main.reason, VOUCHED, label);
      }
      assertDeny(at(true), label);
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test("wallet-execute-guard: an argument jq cannot read does not switch the guard off", () => {
  // Valid JSON that jq refuses: a lone surrogate.
  const note = "\ud800";
  for (const input of [EXEC({ confirm_network: "mainnet", note }),
    mcp("sui_wallet_transfer", { recipient: "0x1", amount: 1, execute: true, note })]) {
    for (const sub of [false, true]) {
      const label = `${input.tool_name} sub=${sub}`;
      const r = wallet(input, { sub });
      assertDeny(r, label);
      assert.match(r.reason, /main conversation/, label);
    }
  }
});
test("tx-approval-guard: an input jq cannot read is refused, whatever the command says", () => {
  // A signing command need not spell sui: a script, or quoting inside the word.
  const odd = (command) => ({ ...bash(command), cwd: "/tmp/work", tool_input: { command, description: "\ud800" } });
  for (const command of ["sui client publish", "./ship.sh", "bash deploy.sh", 's""ui client publish', "s\\ui client publish", "ls"]) {
    for (const sub of [false, true]) {
      const label = `${JSON.stringify(command)} sub=${sub}`;
      const r = guard(null, { input: odd(command), sub });
      assertDeny(r, label);
      assert.match(r.reason, /main conversation/, label);
    }
  }
});
test("tx-approval-guard: a jq that fails on everything is a broken jq, not an unreadable input", () => {
  const dir = toolbox([...TOOLS.filter((t) => t !== "jq"), "sleep", "wc"], { sui: fakeSui({}), jq: "#!/bin/sh\nexit 2\n" });
  const r = run("tx-approval-guard.sh", { ...bash("ls"), cwd: "/tmp/work" }, { pathDir: dir, env: { FAKE_SUI_LOG: "/dev/null" } });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(r.code, 1, r.stderr);
  assert.equal(r.stdout, "");
});
test("wallet-execute-guard: only the bundled execute is said to sign what it simulated", () => {
  for (const network of ["testnet", "mainnet"]) {
    assert.match(wallet(EXEC({ confirm_network: network })).reason, VOUCHED, network);
  }
  for (const [tool, args] of [
    ["sui_wallet_transfer", { recipient: "0x1", amount: 1 }],
    ["sui_wallet_call", { package_id: "0x2", module: "m", function_name: "f" }],
    ["sui_wallet_publish", { package_path: "/p" }],
  ]) {
    const old = wallet(mcp(tool, { ...args, execute: true })).reason;
    assert.doesNotMatch(old, VOUCHED, tool);
    assert.match(old, /rebuilt from these arguments/, tool);
  }
  const other = wallet(EXEC({ confirm_network: "testnet" }, "user")).reason;
  assert.doesNotMatch(other, VOUCHED);
  assert.doesNotMatch(other, /rebuilt from these arguments/);
});
test("hooks.json sends the wallet tools that can sign, under both server names, to wallet-execute-guard", () => {
  const entry = JSON.parse(fs.readFileSync(path.join(REPO, "hooks", "hooks.json"), "utf8")).hooks.PreToolUse
    .find((e) => e.hooks.some((h) => h.command.includes("wallet-execute-guard.sh")));
  assert.ok(entry, "no entry");
  for (const re of [new RegExp(entry.matcher), new RegExp(`^(?:${entry.matcher})$`)]) {
    for (const prefix of ["mcp__plugin_sui-dev-agents_sui-dev-mcp__", "mcp__sui-dev-mcp__"]) {
      for (const t of ["execute", "transfer", "call", "publish"]) assert.ok(re.test(`${prefix}sui_wallet_${t}`), `${prefix}${t}`);
      assert.ok(!re.test(`${prefix}sui_wallet_status`), `${prefix}status`);
    }
  }
});

test("no agent is told to use a tool that subagents never receive", () => {
  for (const f of fs.readdirSync(path.join(REPO, "agents")).filter((n) => n.endsWith(".md"))) {
    assert.doesNotMatch(fs.readFileSync(path.join(REPO, "agents", f), "utf8"), /AskUserQuestion/, f);
  }
});
test("every file that routes a deployment says mainnet runs in the main conversation", () => {
  for (const f of ["agents/sui-deployer-subagent.md", "agents/sui-supreme.md", "agents/sui-development-agent.md",
    "skills/sui-deployer/SKILL.md", "skills/sui-full-stack/SKILL.md", "agents/sui-core-agent.md"]) {
    const hit = fs.readFileSync(path.join(REPO, f), "utf8").split("\n").some((l) => /mainnet/i.test(l) && /main conversation/i.test(l));
    assert.ok(hit, f);
  }
});
test("the wallet tools are not advertised for runs where nobody can approve", () => {
  for (const f of ["skills/sui-wallet/SKILL.md", "README.md", ".claude-plugin/README.md"]) {
    const bad = fs.readFileSync(path.join(REPO, f), "utf8").split("\n").filter((l) => /headless|CI\/CD/i.test(l) && /wallet/i.test(l));
    assert.deepEqual(bad, [], f);
  }
  assert.match(fs.readFileSync(path.join(REPO, "skills", "deploy", "SKILL.md"), "utf8"), /non-interactive[^\n]*(refused|denied)[^\n]*both/i);
});

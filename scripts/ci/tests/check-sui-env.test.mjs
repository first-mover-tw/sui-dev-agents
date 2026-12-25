// The scripts users and agents run, and the SessionStart hook, must not let sui
// create a wallet, or repeat the recovery phrase sui prints when it does.
//
// `sui` is a stub and HOME is a throwaway directory, so nothing here touches
// the developer's sui config.
//
// Run: node --test scripts/ci/tests/check-sui-env.test.mjs
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const hooks = JSON.parse(fs.readFileSync(path.join(REPO, "hooks", "hooks.json"), "utf8"));
const HOOK = hooks.hooks.SessionStart[0].hooks[0].command;
const SCRIPT = `/bin/bash '${path.join(REPO, "scripts", "check-sui-env.sh")}'`;

// Scripts that stop without a config, and the sui calls they make with one
const STOPPERS = [
  ["skills/sui-deployer/scripts/deploy-devnet.sh", ["client active-env", "client chain-identifier", "client publish"]],
  ["skills/sui-deployer/scripts/deploy-testnet.sh", ["client active-env", "client chain-identifier", "client publish"]],
  ["skills/sui-developer/scripts/check-fast.sh", ["move build", "move lint"]],
  ["skills/sui-tester/scripts/run-tests.sh", ["move test", "move test", "move coverage"]],
  ["scripts/gas-report.sh", ["move test"]],
  ["skills/sui-tester/scripts/analyze_source.py", ["move coverage"], "python3", "-m t"],
].map(([file, calls, shell = "/bin/bash", args = ""]) => [
  path.basename(file),
  `${shell} '${path.join(REPO, file)}' ${args}`,
  calls,
]);

const tmpDirs = [];
after(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

// sui 1.86.1 without a client config: every client and move command asks
// "create one [Y/n]?", takes an empty answer or EOF as yes, and prints the new
// recovery phrase on stdout. Any other answer aborts with exit 1.
const PHRASE = "alpha bravo charlie delta echo foxtrot golf hotel india juliett kilo lima";
const UNCONFIGURED = `#!/bin/bash
[ "$1" = --version ] && { echo "sui 0.0.0-stub"; exit 0; }
echo "$1 $2" >> "$HOME/calls"
echo "No sui config found, create one [Y/n]?"
read -r answer
case "$answer" in
  ""|y|Y) ;;
  *) echo "No config found, aborting"; exit 1 ;;
esac
: > "$HOME/wallet-created"
echo "  secret recovery phrase : [${PHRASE}]"
echo testnet
`;
const CONFIGURED = `#!/bin/bash
[ "$1" = --version ] && { echo "sui 0.0.0-stub"; exit 0; }
echo "$1 $2" >> "$HOME/calls"
case "$2" in
  active-env) echo testnet ;;
  active-address) echo 0xabc ;;
  chain-identifier) echo "Hex: 4c78adac" ;;
  gas) echo "0x1 2000000000" ;;
  envs) printf 'top border\\n| testnet | https://example.invalid |\\n' ;;
esac
`;
const onEnv = (env, chain = "echo 'Hex: 4c78adac'") =>
  CONFIGURED.replace("echo testnet", `echo '${env}'`).replace("echo \"Hex: 4c78adac\"", chain);

function run(command, stub, input) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "check-sui-env-"));
  tmpDirs.push(home);
  fs.writeFileSync(path.join(home, "Move.toml"), '[package]\nname = "t"\n');
  if (stub) fs.writeFileSync(path.join(home, "sui"), stub, { mode: 0o755 });
  const r = spawnSync("/bin/sh", ["-c", command], {
    env: { HOME: home, PATH: `${home}:/usr/bin:/bin` },
    cwd: home,
    input,
    encoding: "utf8",
    timeout: 10_000,
  });
  const calls = path.join(home, "calls");
  return {
    code: r.status,
    out: r.stdout + r.stderr,
    created: fs.existsSync(path.join(home, "wallet-created")),
    logs: fs.readdirSync(home).filter((f) => /\.(log|txt)$/.test(f)),
    calls: fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").trim().split("\n") : [],
  };
}

for (const [name, command] of [["check-sui-env.sh", SCRIPT], ["SessionStart hook", HOOK]]) {
  // EOF, Enter, an explicit yes, and what Claude Code sends a hook
  for (const input of ["", "\n\n\n\n", "y\ny\ny\ny\n", '{"hook_event_name":"SessionStart"}\n']) {
    test(`${name}: no config, stdin ${JSON.stringify(input)}: no wallet, no phrase`, () => {
      const r = run(command, UNCONFIGURED, input);
      assert.ok(r.calls.length > 0, "sui client was never called; the test proves nothing");
      assert.equal(r.created, false, "sui was allowed to create a wallet");
      assert.doesNotMatch(r.out, /alpha|juliett|secret recovery|\[Y\/n\]/);
      assert.match(r.out, /no active environment/i);
      assert.doesNotMatch(r.out, /CLI not found/);
      assert.equal(r.code, 0, r.out);
    });
  }
}

for (const [name, command, expected] of STOPPERS) {
  for (const input of ["", "\n\n", "y\ny\n"]) {
    test(`${name}: no config, stdin ${JSON.stringify(input)}: stops before any other sui call`, () => {
      const r = run(command, UNCONFIGURED, input);
      assert.equal(r.code, 1, r.out);
      assert.deepEqual(r.calls, ["client active-address"]);
      assert.equal(r.created, false, "sui was allowed to create a wallet");
      assert.doesNotMatch(r.out, /alpha|juliett|secret recovery|\[Y\/n\]/);
      assert.deepEqual(r.logs, []);
      assert.match(r.out, /Could not read a Sui wallet config/);
    });
  }
  test(`${name}: with a config, does its work`, () => {
    const stub = name === "deploy-devnet.sh" ? onEnv("devnet", "echo 'Hex: 0badc0de'") : CONFIGURED;
    const r = run(command, stub, "");
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(r.calls, ["client active-address", ...expected]);
  });
}

for (const network of ["devnet", "testnet"]) {
  const [name, command] = STOPPERS.find(([n]) => n === `deploy-${network}.sh`);
  const others = ["mainnet", "devnet", "testnet", `${network}-stable`, "None", ""];
  for (const env of others.filter((e) => e !== network)) {
    test(`${name}: active environment ${JSON.stringify(env)}: publishes nothing`, () => {
      const r = run(command, onEnv(env), "");
      assert.equal(r.code, 1, r.out);
      assert.deepEqual(r.calls, ["client active-address", "client active-env"]);
      assert.match(r.out, new RegExp(`not '${network}'`));
      assert.match(r.out, new RegExp(`sui client switch --env ${network}`));
      assert.match(r.out, new RegExp(`sui client new-env --alias ${network} --rpc https://fullnode.${network}.sui.io:443`));
    });
  }
  // An environment is only an alias for a URL: "testnet" can point at mainnet.
  const wrong = [["mainnet", "echo 'Hex: 35834a8a'"], ["unreadable", "exit 1"], ["empty", ":"]];
  wrong.push(network === "testnet" ? ["another chain", "echo 'Hex: 0badc0de'"] : ["testnet", "echo 'Hex: 4c78adac'"]);
  for (const [what, chain] of wrong) {
    test(`${name}: the ${network} alias answers with chain "${what}": publishes nothing`, () => {
      const r = run(command, onEnv(network, chain), "");
      assert.equal(r.code, 1, r.out);
      assert.deepEqual(r.calls, ["client active-address", "client active-env", "client chain-identifier"]);
      assert.match(r.out, /Nothing was published/);
    });
  }
}

test("check-standard.sh and check-strict.sh run from a package directory", () => {
  for (const n of ["check-standard.sh", "check-strict.sh"]) {
    const r = run(`/bin/bash '${path.join(REPO, "skills", "sui-developer", "scripts", n)}'`, CONFIGURED, "");
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(r.calls.slice(0, 3), ["client active-address", "move build", "move lint"], n);
  }
});

test("check-fast.sh, check-standard.sh and check-strict.sh fail when the package does not compile", () => {
  const stub = CONFIGURED + '[ "$1 $2" = "move build" ] && { echo "error[E01]: bad"; exit 1; }\nexit 0\n';
  for (const n of ["check-fast.sh", "check-standard.sh", "check-strict.sh"]) {
    const r = run(`/bin/bash '${path.join(REPO, "skills", "sui-developer", "scripts", n)}'`, stub, "");
    assert.equal(r.code, 1, `${n}: ${r.out}`);
    assert.match(r.out, /Compilation failed/, n);
    assert.doesNotMatch(r.out, /checks passed/, n);
  }
});

test("check-sui-env.sh: a failing gas or envs query is reported, not shown as data", () => {
  for (const [sub, message] of [
    ["gas", /Could not fetch gas balance/],
    ["envs", /Could not list environments/],
  ]) {
    const stub = CONFIGURED.replace(`  ${sub}) `, `  ${sub}) echo junk 999; exit 1 ;;\n  unused) `);
    assert.notEqual(stub, CONFIGURED);
    const r = run(SCRIPT, stub, "");
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, message);
    assert.doesNotMatch(r.out, /junk|999/);
    assert.match(r.out, /Environment Check Complete/);
  }
});

test("check-sui-env.sh: an unreadable config shows sui's error, not the wallet hint", () => {
  const stub = `#!/bin/bash
echo 'Cannot open wallet config file at "/x/client.yaml". Err: EOF'
echo "other output"
exit 1
`;
  const r = run(SCRIPT, stub, "");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /❌ Cannot open wallet config file at "\/x\/client\.yaml"/);
  assert.doesNotMatch(r.out, /No active environment|other output/);
});

test("check-sui-env.sh with a config still reports env, address, gas and envs", () => {
  const r = run(SCRIPT, CONFIGURED, "");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Environment: testnet/);
  assert.match(r.out, /Address: 0xabc/);
  assert.match(r.out, /Gas objects: 1/);
  assert.match(r.out, /example\.invalid/);
  assert.doesNotMatch(r.out, /top border|no active environment/i);
});

test("SessionStart hook with a config prints only the environment", () => {
  const r = run(HOOK, CONFIGURED, "{}");
  assert.equal(r.code, 0, r.out);
  assert.equal(r.out, "testnet\n");
});

test("SessionStart hook without sui says so and exits 0", () => {
  const r = run(HOOK, null, "{}");
  assert.equal(r.code, 0, r.out);
  assert.equal(r.out, "sui CLI not found\n");
});

test("every shipped script that runs sui is covered by the tests above", () => {
  // These two run check-fast.sh first and stop when it fails.
  const viaCheckFast = ["check-standard.sh", "check-strict.sh"];
  // protocol-version-check.sh has its own test file.
  const covered = ["check-sui-env.sh", "protocol-version-check.sh", ...viaCheckFast, ...STOPPERS.map(([n]) => n)];
  const found = [];
  for (const root of ["scripts", "skills", "commands", "agents"]) {
    for (const f of fs.readdirSync(path.join(REPO, root), { recursive: true })) {
      if (!/\.(sh|py)$/.test(f) || (root === "scripts" && /^(ci|hooks)\//.test(f)) || f.includes("node_modules")) continue;
      const src = fs.readFileSync(path.join(REPO, root, f), "utf8");
      // a shell command line, or an argument list in Python
      const runsSui = f.endsWith(".sh")
        ? /^[^#]*\bsui (client|move|keytool|start)\b/m
        : /\[\s*['"]sui['"]/;
      if (runsSui.test(src)) {
        found.push(path.basename(f));
      }
    }
  }
  assert.deepEqual(found.sort(), covered.sort());
  for (const n of viaCheckFast) {
    const src = fs.readFileSync(path.join(REPO, "skills", "sui-developer", "scripts", n), "utf8");
    assert.match(src.split("sui move")[0], /\/check-(fast|standard)\.sh" \|\| exit 1/);
  }
});

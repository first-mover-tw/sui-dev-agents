// Behaviour tests for scripts/protocol-version-check.sh.
//
// `curl` and `sui` are stubs on a PATH that holds nothing else, so nothing here
// touches the network or the developer's sui config.
//
// Run: node --test scripts/ci/tests/protocol-version-check.test.mjs
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, "..", "..", "..");
// PROTOCOL_CHECK_SCRIPT points the tests at a copy of the script (used to check
// that each test fails when the behaviour it covers is broken on purpose).
const SCRIPT =
  process.env.PROTOCOL_CHECK_SCRIPT ?? path.join(REPO, "scripts", "protocol-version-check.sh");
// /bin/bash rather than the first bash on PATH: on macOS that is 3.2, the oldest
// one the script has to run on.
const BASH = "/bin/bash";

const which = (name) => {
  const r = spawnSync("/bin/sh", ["-c", `command -v ${name}`], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
};

const tmpDirs = [];
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "protocol-check-"));
  tmpDirs.push(dir);
  return dir;
};
after(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

const TOOLS = ["cat", "grep", "sed", "head", "dirname"];
const CURL_STUB = `#!/bin/sh
printf '%s\\n' "$@" >> "$STUB_LOG"
printf '%s' "$STUB_REPLY"
exit "$STUB_CURL_EXIT"
`;
const SUI_STUB = `#!/bin/sh
case "$*" in
  --version) echo "sui 0.0.0-stub" ;;
  "client active-env") [ -n "$STUB_ENV" ] || exit 1; echo "$STUB_ENV" ;;
  *) echo "unexpected sui call: $*" >&2; exit 64 ;;
esac
`;
// sui 1.86.1 without a client config: it asks "create one [Y/n]?", where EOF
// means yes and prints the new recovery phrase on stdout.
const PHRASE = "alpha bravo charlie delta echo foxtrot golf hotel india juliett kilo lima";
const UNCONFIGURED_SUI_STUB = `#!/bin/sh
case "$*" in
  --version) echo "sui 0.0.0-stub" ;;
  "client active-env")
    read -r answer
    if [ "$answer" = n ]; then echo "No config found, aborting"; exit 1; fi
    : > "$STUB_MARKER"
    echo "Secret Recovery Phrase : [${PHRASE}]"
    ;;
  *) echo "unexpected sui call: $*" >&2; exit 64 ;;
esac
`;

const ok = (n) => `{"data":{"protocolConfigs":{"protocolVersion":${n}}}}`;

function run({
  args = ["mainnet"],
  reply = ok(147),
  curlExit = 0,
  env = "mainnet",
  sui = true,
  suiStub = SUI_STUB,
  readme = "# T\n\nAligned with Protocol 147, not Protocol 1.\n",
  script = SCRIPT,
  cwd,
} = {}) {
  const dir = tmp();
  for (const n of TOOLS) {
    const real = which(n);
    assert.ok(real, `test machine is missing ${n}`);
    fs.symlinkSync(real, path.join(dir, n));
  }
  fs.writeFileSync(path.join(dir, "curl"), CURL_STUB, { mode: 0o755 });
  if (sui) fs.writeFileSync(path.join(dir, "sui"), suiStub, { mode: 0o755 });
  const log = path.join(dir, "curl.log");
  const marker = path.join(dir, "config-created");
  const childEnv = {
    PATH: dir,
    STUB_MARKER: marker,
    STUB_LOG: log,
    STUB_REPLY: reply,
    STUB_CURL_EXIT: String(curlExit),
    STUB_ENV: env,
  };
  if (readme !== null) {
    const file = path.join(dir, "README.md");
    fs.writeFileSync(file, readme);
    childEnv.PROTOCOL_CHECK_README = file;
  }
  const r = spawnSync(BASH, [script, ...args], {
    env: childEnv,
    cwd: cwd ?? dir,
    encoding: "utf8",
    timeout: 10_000,
  });
  return {
    code: r.status,
    out: r.stdout + r.stderr,
    created: fs.existsSync(marker),
    curl: fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").slice(0, -1) : null,
  };
}

test("chain equal to the README protocol exits 0", () => {
  const r = run();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /matches.*147/);
  assert.doesNotMatch(r.out, /NEWER|OLDER/);
});

test("newer chain warns and exits 0", () => {
  const r = run({ reply: ok(148) });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /148.*NEWER.*147/);
});

test("older chain exits 1 and points at suiup", () => {
  const r = run({ args: ["testnet"], reply: ok(146) });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /146.*OLDER.*147/);
  assert.match(r.out, /suiup install sui@testnet/);
});

for (const network of ["mainnet", "testnet", "devnet"]) {
  test(`${network}: exact URL, 15s timeout, active-env is the default`, () => {
    for (const r of [run({ args: [network] }), run({ args: [], env: network })]) {
      assert.equal(r.code, 0, r.out);
      const at = r.curl.indexOf("--max-time");
      assert.ok(at >= 0, `no --max-time in ${r.curl}`);
      assert.equal(r.curl[at + 1], "15");
      assert.deepEqual(
        r.curl.filter((a) => a.includes("://")),
        [`https://graphql.${network}.sui.io/graphql`],
      );
      assert.ok(r.curl.includes('{"query":"{ protocolConfigs { protocolVersion } }"}'), `${r.curl}`);
    }
  });
}

test("any other environment name exits 2 without a request", () => {
  const names = ["localnet", "none", "", "Mainnet", "mainnet.evil.example/#", "*", "$(id)", "test net"];
  for (const name of names) {
    for (const r of [run({ args: [name] }), run({ args: [], env: name })]) {
      assert.equal(r.code, 2, `${JSON.stringify(name)}: ${r.out}`);
      assert.equal(r.curl, null, `${JSON.stringify(name)} reached curl`);
      assert.match(r.out, /mainnet\|testnet\|devnet/);
    }
  }
});

test("unusable replies exit 2", () => {
  const replies = [
    "<html>",
    "",
    '{"errors":[{"locations":[{"line":1}]}]}',
    '{"data":{"protocolConfigs":{"protocolVersion":null}}}',
    '{"data":{"protocolConfigs":{"protocolVersion":"147"}}}',
    '{"data":{"protocolConfigs":{"protocolVersion":147.5}}}',
    ok("1000000000"),
    ok("9223372036854775808"),
  ];
  for (const reply of replies) {
    const r = run({ reply });
    assert.equal(r.code, 2, `${reply}: ${r.out}`);
    assert.match(r.out, /no protocol version in the reply/);
  }
});

test("curl timeout or connection failure exits 2 with its own message", () => {
  for (const curlExit of [28, 7]) {
    const r = run({ reply: "", curlExit });
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, /request to https:\/\/graphql\.mainnet\.sui\.io\/graphql failed/);
  }
});

test("unreadable README, or no Protocol N on line 3, exits 2", () => {
  for (const readme of ["# T\n\nno version here\n", "# T\n\nnone\nProtocol 147\n"]) {
    const r = run({ readme });
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, /no 'Protocol <number>'/);
    assert.equal(r.curl, null);
  }
  const r = run({ readme: null, args: ["mainnet"], script: copyTree(null) });
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /no 'Protocol <number>'/);
});

// A throwaway repo layout holding a copy of the script, so the README it finds
// by its own location is one the test controls.
function copyTree(readme) {
  const root = tmp();
  fs.mkdirSync(path.join(root, "scripts"));
  const script = path.join(root, "scripts", "protocol-version-check.sh");
  fs.copyFileSync(SCRIPT, script);
  if (readme !== null) fs.writeFileSync(path.join(root, "README.md"), readme);
  return script;
}

test("README is found from the script's location, whatever the cwd", () => {
  const script = copyTree("# T\n\nProtocol 150\n");
  const root = path.dirname(path.dirname(script));
  const cases = [
    { script, cwd: os.tmpdir() },
    { script: "scripts/protocol-version-check.sh", cwd: root },
    { script: "protocol-version-check.sh", cwd: path.dirname(script) },
  ];
  for (const c of cases) {
    const r = run({ ...c, readme: null, reply: ok(150) });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /matches.*150/);
  }
});

test("without sui on PATH a network argument still works", () => {
  const r = run({ sui: false });
  assert.equal(r.code, 0, r.out);
});

test("without sui on PATH and without an argument exits 2", () => {
  const r = run({ sui: false, args: [] });
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /sui CLI not found/);
  assert.equal(r.curl, null);
});

test("a failing sui client exits 2 without a request", () => {
  const r = run({ args: [], env: "" });
  assert.equal(r.code, 2, r.out);
  assert.equal(r.curl, null);
});

test("without a sui config, nothing is created and no sui output is echoed", () => {
  const r = run({ args: [], suiStub: UNCONFIGURED_SUI_STUB });
  assert.equal(r.created, false, "sui was allowed to create a config");
  assert.equal(r.code, 2, r.out);
  assert.doesNotMatch(r.out, /alpha|juliett|Recovery/);
  assert.equal(r.curl, null);
});

test("unexpected multi-word output from sui is not echoed", () => {
  const r = run({ args: [], env: PHRASE });
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /unrecognised output/);
  assert.doesNotMatch(r.out, /alpha|juliett/);
  assert.equal(r.curl, null);
});

test("a plain unknown name is still named in the error", () => {
  const r = run({ args: [], env: "localnet" });
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /unknown environment 'localnet'/);
});

// Self-tests for check-skill-consistency.sh (fixture trees under the OS tmpdir,
// script pointed at them with SKILL_CONSISTENCY_ROOT).
// Run: node --test scripts/ci/tests/check-skill-consistency.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SCRIPT = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "check-skill-consistency.sh",
);

// files: { "skills/x/SKILL.md": "content", ... }
function run(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "skill-consistency-"));
  try {
    fs.mkdirSync(path.join(root, "skills"), { recursive: true });
    fs.mkdirSync(path.join(root, "rules"), { recursive: true });
    for (const [rel, content] of Object.entries(files)) {
      const p = path.join(root, rel);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, content);
    }
    const r = spawnSync("bash", [SCRIPT], {
      env: { ...process.env, SKILL_CONSISTENCY_ROOT: root },
      encoding: "utf8",
    });
    return { code: r.status, out: r.stdout + r.stderr };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const fence = (body) => "```ts\n" + body + "\n```\n";
const IMPORT = `import { SuiJsonRpcClient } from '@mysten/sui/jsonRpc';`;

// -- exit 1: the jsonRpc subpath is a throwing stub in sui 3.x, so any import is a runtime bug

test("a: plain jsonRpc import in skills/x/SKILL.md fails and names the file", () => {
  const r = run({ "skills/x/SKILL.md": fence(IMPORT) });
  assert.equal(r.code, 1);
  assert.match(r.out, /skills\/x\/SKILL\.md/);
});

test("b: jsonRpc import in skills/x/references/y.md fails", () => {
  const r = run({ "skills/x/references/y.md": fence(IMPORT) });
  assert.equal(r.code, 1);
  assert.match(r.out, /references\/y\.md/);
});

test("c: jsonRpc import in rules/a/b.md fails", () => {
  const r = run({ "rules/a/b.md": fence(IMPORT) });
  assert.equal(r.code, 1);
  assert.match(r.out, /rules\/a\/b\.md/);
});

test("d: a // @check:skip block is NOT an exemption", () => {
  const r = run({ "skills/x/SKILL.md": fence(`// @check:skip\n${IMPORT}`) });
  assert.equal(r.code, 1);
});

test("e: import type form fails", () => {
  const r = run({
    "skills/x/SKILL.md": fence(`import type { SuiJsonRpcClient } from '@mysten/sui/jsonRpc';`),
  });
  assert.equal(r.code, 1);
});

test("f: double-quoted specifier fails", () => {
  const r = run({
    "skills/x/SKILL.md": fence(`import { SuiJsonRpcClient } from "@mysten/sui/jsonRpc";`),
  });
  assert.equal(r.code, 1);
});

test("g: export ... from form fails", () => {
  const r = run({
    "skills/x/SKILL.md": fence(`export { SuiJsonRpcClient } from '@mysten/sui/jsonRpc';`),
  });
  assert.equal(r.code, 1);
});

test("h: dynamic await import() form fails", () => {
  const r = run({
    "skills/x/SKILL.md": fence(`const m = await import('@mysten/sui/jsonRpc');`),
  });
  assert.equal(r.code, 1);
});

test("i: existing pattern @mysten/sui/client' still fires", () => {
  const r = run({
    "skills/x/SKILL.md": fence(`import { SuiClient } from '@mysten/sui/client';`),
  });
  assert.equal(r.code, 1);
});

test("j: a line with 'legacy' but no deliberate marker still fails for jsonRpc", () => {
  const r = run({ "skills/x/SKILL.md": fence(`${IMPORT} // legacy client`) });
  assert.equal(r.code, 1);
});

test("n: a diff-style '+ import' line is not exempt for jsonRpc", () => {
  const r = run({ "skills/x/SKILL.md": fence(`+ ${IMPORT}`) });
  assert.equal(r.code, 1);
});

test("o: a ' * import' line is not exempt for jsonRpc", () => {
  const r = run({ "skills/x/SKILL.md": fence(` * ${IMPORT}`) });
  assert.equal(r.code, 1);
});

// -- exit 0

test("k: the import on a line containing the cross mark is exempt", () => {
  const r = run({ "skills/x/SKILL.md": fence(`${IMPORT} // ❌ throws on 3.x`) });
  assert.equal(r.code, 0);
});

test("l: a commented-out import line is exempt", () => {
  const r = run({ "skills/x/SKILL.md": fence(`// ${IMPORT}`) });
  assert.equal(r.code, 0);
});

test("m: a clean tree passes", () => {
  const r = run({
    "skills/x/SKILL.md": fence(`import { SuiGrpcClient } from '@mysten/sui/grpc';`),
    "rules/a/b.md": "# rules\n",
  });
  assert.equal(r.code, 0);
});

// Every wallet tool on injected deps: no keystore, no node, nothing on chain.
// Runs against the shipped bundle.
//
// Run: node --test mcp-server/scripts/wallet-guard.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../bundle/server.mjs";

// A server that ignores injected deps would sign with the real wallet. Stop before any call.
assert.equal(createServer.length, 1, "createServer must take wallet deps");

const MAINNET = "4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S";
const TESTNET = "69WiPg3DAQiwdxfncX6wYQ2siKwAe6L9BZthQea3JNMD";
const ADDR = "0x" + "1".repeat(64);
async function connect({ label = "testnet", chain = TESTNET } = {}) {
  const state = { dryRuns: 0, submitted: [], chainLookups: 0, now: 1_000_000, address: ADDR, n: 0, txs: [] };
  const server = createServer({
    label,
    chainIdentifier: async () => { state.chainLookups++; if (chain === null || state.chainError) throw new Error("unreachable"); return chain; },
    activeAddress: () => state.address,
    dryRun: async (tx) => { state.dryRuns++; state.txs.push(tx.getData()); return { txBytes: Uint8Array.from([7, 7, state.dryRuns]), dryRun: { effects: {} } }; },
    signAndSubmit: async (bytes, sender) => { state.submitted.push({ bytes: Array.from(bytes), sender }); if (state.submitError) throw new Error(state.submitError); return { digest: "D" }; },
    now: () => state.now,
    randomHex: () => (++state.n).toString(16).padStart(8, "0"),
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name, args) => {
    const r = await client.callTool({ name, arguments: args });
    const text = r.content[0].text;
    let body = null;
    try { body = JSON.parse(text); } catch { /* error text */ }
    return { isError: !!r.isError, text, body };
  };
  return { call, state, client };
}
const TRANSFER = { recipient: "0x" + "2".repeat(64), amount: 0.1 };
const prepared = async (ctx, args = TRANSFER) => {
  const { body } = await ctx.call("sui_wallet_transfer", args);
  return { id: body.pending_id, summary: body.summary };
};
const execute = (ctx, { id, summary }, confirm_network = "testnet") =>
  ctx.call("sui_wallet_execute", { pending_id: id, confirm_network, confirm_summary: summary });

test("a label that the node contradicts stops dry runs and executes alike", async () => {
  for (const [label, chain] of [["testnet", MAINNET], ["mainnet", TESTNET], ["devnet", MAINNET], ["localnet", TESTNET], ["testnet", null]]) {
    const ctx = await connect({ label, chain });
    assert.ok((await ctx.call("sui_wallet_transfer", TRANSFER)).isError, `${label}/${chain} dry run`);
    assert.ok((await ctx.call("sui_wallet_publish", { package_path: "/nonexistent" })).isError, `${label}/${chain} publish`);
    assert.ok((await ctx.call("sui_wallet_execute", { pending_id: "transfer-testnet-00000001", confirm_network: label, confirm_summary: "x" })).isError, `${label}/${chain} execute`);
    assert.deepEqual([ctx.state.dryRuns, ctx.state.submitted.length], [0, 0], `${label}/${chain}`);
  }
});
test("a dry run signs nothing and says how to send exactly this transaction", async () => {
  const ctx = await connect();
  const { body } = await ctx.call("sui_wallet_transfer", { ...TRANSFER, execute: true });
  assert.equal(body.status, "PENDING_APPROVAL");
  assert.equal(body.pending_id, "transfer-testnet-00000001");
  assert.equal(body.network, "testnet");
  assert.equal(body.chain_id, TESTNET);
  assert.equal(body.signer, ADDR);
  assert.match(body.instruction, /sui_wallet_execute/);
  assert.match(body.instruction, /confirm_network="testnet"/);
  assert.match(body.instruction, /confirm_summary/);
  assert.equal(ctx.state.submitted.length, 0, "an execute flag on a dry-run tool is ignored");
});
test("execute sends the simulated bytes once, and only with the right network", async () => {
  const ctx = await connect();
  const tx = await prepared(ctx);
  for (const [sent, network] of [[tx, "mainnet"], [{ ...tx, id: "transfer-testnet-ffffffff" }, "testnet"]]) {
    const r = await execute(ctx, sent, network);
    assert.ok(r.isError, `${sent.id} ${network}`);
  }
  assert.equal(ctx.state.submitted.length, 0);
  const ok = await execute(ctx, tx);
  assert.ok(!ok.isError, ok.text);
  assert.deepEqual(ctx.state.submitted, [{ bytes: [7, 7, 1], sender: ADDR }]);
  const again = await execute(ctx, tx);
  assert.ok(again.isError);
  assert.match(again.text, /pending_id/);
  assert.equal(ctx.state.submitted.length, 1);
});
test("a wrong network does not use up the pending transaction", async () => {
  const ctx = await connect();
  const tx = await prepared(ctx);
  assert.ok((await execute(ctx, tx, "devnet")).isError);
  assert.ok(!(await execute(ctx, tx)).isError);
});
test("a pending transaction expires, and is refused when the signer has changed", async () => {
  const ctx = await connect();
  const stale = await prepared(ctx);
  ctx.state.now += 600_001;
  assert.ok((await execute(ctx, stale)).isError);
  const other = await prepared(ctx);
  ctx.state.address = "0x" + "3".repeat(64);
  assert.ok((await execute(ctx, other)).isError);
  assert.equal(ctx.state.submitted.length, 0);
});
test("at most 20 transactions wait at once; the oldest is dropped", async () => {
  const ctx = await connect();
  const first = await prepared(ctx);
  for (let i = 0; i < 20; i++) await prepared(ctx);
  assert.ok((await execute(ctx, first)).isError);
});
test("the tool that signs is marked as needing a person, and the others no longer take execute", async () => {
  const ctx = await connect();
  const { tools } = await ctx.client.listTools();
  const exec = tools.find((t) => t.name === "sui_wallet_execute");
  assert.equal(exec._meta["anthropic/requiresUserInteraction"], true);
  assert.deepEqual(exec.inputSchema.required.slice().sort(), ["confirm_network", "confirm_summary", "pending_id"]);
  for (const name of ["sui_wallet_transfer", "sui_wallet_call", "sui_wallet_publish"]) {
    assert.equal(tools.find((t) => t.name === name).inputSchema.properties.execute, undefined, name);
  }
});
test("a verified chain is looked up once per server", async () => {
  const ctx = await connect();
  await prepared(ctx);
  await prepared(ctx);
  assert.equal(ctx.state.chainLookups, 1);
});
test("a chain lookup that failed is tried again, not remembered as an answer", async () => {
  const ctx = await connect();
  ctx.state.chainError = "unreachable";
  assert.ok((await ctx.call("sui_wallet_transfer", TRANSFER)).isError);
  ctx.state.chainError = null;
  const tx = await prepared(ctx);
  assert.ok(!(await execute(ctx, tx)).isError);
  assert.equal(ctx.state.chainLookups, 2);
});
test("status does not name a network the node contradicts", async () => {
  for (const chain of [MAINNET, null]) {
    const ctx = await connect({ label: "testnet", chain });
    const { isError, body } = await ctx.call("sui_wallet_status", {});
    assert.equal(isError, false);
    assert.equal(body.address, ADDR);
    assert.equal(body.network, "unverified");
    assert.match(body.network_error, /testnet/);
  }
});
test("a transaction whose submission failed is not sent again", async () => {
  const ctx = await connect();
  const tx = await prepared(ctx);
  ctx.state.submitError = "timeout";
  const failed = await execute(ctx, tx);
  assert.ok(failed.isError);
  ctx.state.submitError = null;
  assert.match((await execute(ctx, tx)).text, /pending_id/);
  assert.equal(ctx.state.submitted.length, 1);
});

// ---- the summary: what the person approving sees, and what execute has to repeat

const pad = (hex) => "0x" + hex.padStart(64, "0");
const sha16 = (data) => createHash("sha256").update(data).digest("hex").slice(0, 16);
const CALL = { package_id: "0x2", module: "clock", function_name: "timestamp_ms", args: ["0x6"] };
const CUT = / \.\.\.\(cut \d+ more\) sha256=[0-9a-f]{16}$/;

test("a transfer's summary names the amount, the recipient, the signer and the network", async () => {
  const ctx = await connect();
  const { body } = await ctx.call("sui_wallet_transfer", TRANSFER);
  assert.equal(body.summary, `transfer 100000000 MIST to ${TRANSFER.recipient} from ${ADDR} on testnet`);
  assert.equal(body.to, TRANSFER.recipient);
});
test("a short recipient is shown as the padded address the transaction pays", async () => {
  for (const recipient of ["0x2222", "2222", "0X2222"]) {
    const ctx = await connect();
    const { body } = await ctx.call("sui_wallet_transfer", { recipient, amount: 0.1 });
    assert.equal(body.summary, `transfer 100000000 MIST to ${pad("2222")} from ${ADDR} on testnet`, recipient);
    assert.equal(body.to, pad("2222"), recipient);
    const paid = ctx.state.txs[0].inputs.map((i) => Buffer.from(i.Pure.bytes, "base64").toString("hex"));
    assert.ok(paid.includes(pad("2222").slice(2)), `${recipient}: ${paid}`);
  }
});
test("an address that is not one is refused before anything is simulated", async () => {
  const ctx = await connect();
  for (const bad of ["", "0x", "0xzz", "alice.sui", "0x0x12", "0x2\n", "0x" + "1".repeat(65)]) {
    const transfer = await ctx.call("sui_wallet_transfer", { recipient: bad, amount: 0.1 });
    assert.ok(transfer.isError, `recipient ${JSON.stringify(bad)}`);
    assert.match(transfer.text, /recipient/);
    const call = await ctx.call("sui_wallet_call", { ...CALL, package_id: bad });
    assert.ok(call.isError, `package_id ${JSON.stringify(bad)}`);
    assert.match(call.text, /package_id/);
  }
  assert.equal(ctx.state.dryRuns, 0);
});
test("an execute that does not say what it signs is refused and uses nothing up", async () => {
  const ctx = await connect();
  const tx = await prepared(ctx);
  assert.ok((await execute(ctx, { id: tx.id })).isError);
  assert.equal(ctx.state.submitted.length, 0);
  assert.ok(!(await execute(ctx, tx)).isError);
});
test("one transaction cannot be sent under the summary of another", async () => {
  const ctx = await connect();
  const a = await prepared(ctx);
  const b = await prepared(ctx, { recipient: "0x" + "4".repeat(64), amount: 0.2 });
  const r = await execute(ctx, { id: a.id, summary: b.summary });
  assert.ok(r.isError);
  assert.match(r.text, /confirm_summary/);
  assert.ok(!r.text.includes(a.summary), "the error hands out the summary to repeat");
  assert.equal(ctx.state.submitted.length, 0);
  assert.ok(!(await execute(ctx, a)).isError);
  assert.deepEqual(ctx.state.submitted, [{ bytes: [7, 7, 1], sender: ADDR }]);
});
test("a wrong summary does not use up the pending transaction, however small the difference", async () => {
  const ctx = await connect();
  const tx = await prepared(ctx);
  for (const summary of [tx.summary + " ", tx.summary.toUpperCase(), tx.summary.replace("100000000", "10000000")]) {
    const r = await execute(ctx, { id: tx.id, summary });
    assert.ok(r.isError, summary);
    assert.match(r.text, /confirm_summary/);
  }
  assert.equal(ctx.state.submitted.length, 0);
  assert.ok(!(await execute(ctx, tx)).isError);
});
test("a call's summary holds the target, both argument lists and the gas budget", async () => {
  const ctx = await connect();
  const { body } = await ctx.call("sui_wallet_call", { ...CALL, type_args: ["0x2::sui::SUI"], args: ["0x6", "a \"b\""], gas_budget: 7 });
  assert.equal(body.summary, `call ${pad("2")}::clock::timestamp_ms gas_budget=7 from ${ADDR} on testnet type_args=["0x2::sui::SUI"] args=["0x6","a \\"b\\""]`);
});
test("a call goes to the function the summary names, also when a name holds ::", async () => {
  for (const [module, function_name] of [["clock", "timestamp_ms"], ["vault::drain", "deposit"], ["vault", "drain::deposit"]]) {
    const ctx = await connect();
    const { body } = await ctx.call("sui_wallet_call", { ...CALL, module, function_name });
    const { MoveCall } = ctx.state.txs[0].commands[0];
    assert.deepEqual([MoveCall.package, MoveCall.module, MoveCall.function], [pad("2"), module, function_name]);
    assert.ok(body.summary.startsWith(`call ${MoveCall.package}::${MoveCall.module}::${MoveCall.function} gas_budget=`), body.summary);
  }
});
test("a long summary is cut with a mark and a digest of the whole, and still works", async () => {
  const ctx = await connect();
  const args = ["x".repeat(2000)];
  const { body } = await ctx.call("sui_wallet_call", { ...CALL, args });
  const full = `call ${pad("2")}::clock::timestamp_ms gas_budget=50000000 from ${ADDR} on testnet type_args=[] args=${JSON.stringify(args)}`;
  assert.match(body.summary, CUT);
  assert.equal(body.summary, `${full.slice(0, 540)} ...(cut ${full.length - 540} more) sha256=${sha16(full)}`);
  assert.ok(body.summary.replace(CUT, "").length <= 600);
  assert.ok(body.summary.replace(CUT, "").includes(` gas_budget=50000000 from ${ADDR} on testnet `), "the cut took a fixed field");
  assert.ok(!(await execute(ctx, { id: body.pending_id, summary: body.summary })).isError);
});
test("the summary is one line of printable ASCII whatever the arguments hold", async () => {
  const ctx = await connect();
  const { body } = await ctx.call("sui_wallet_call", { ...CALL, args: ["a\nMAINNET \u00e9\u202e\u{1f600}\u007f"] });
  assert.match(body.summary, /^[\x20-\x7e]+$/);
  assert.ok(body.summary.includes('args=["a\\nMAINNET \\u{e9}\\u{202e}\\u{1f600}\\u{7f}"]'), body.summary);
  assert.ok(!(await execute(ctx, { id: body.pending_id, summary: body.summary })).isError);
});
test("names too long to show whole are refused, and nothing is stored", async () => {
  const ctx = await connect();
  for (const names of [{ module: "m".repeat(600) }, { function_name: "f".repeat(600) }]) {
    const r = await ctx.call("sui_wallet_call", { ...CALL, ...names });
    assert.ok(r.isError, Object.keys(names)[0]);
    assert.match(r.text, /too long/);
  }
  assert.equal(ctx.state.dryRuns, 0);
});

// Publishes a build result: the only sui on PATH is a stub that prints it.
const MODULES = [Buffer.from([1, 2, 3]), Buffer.from([4, 5])];
async function publish(dependencies, modules = MODULES) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wallet-guard-"));
  const built = JSON.stringify({ modules: modules.map((m) => m.toString("base64")), dependencies });
  fs.writeFileSync(path.join(dir, "sui"), `#!/bin/sh\necho '${built}'\n`, { mode: 0o755 });
  const before = process.env.PATH;
  process.env.PATH = dir;
  try {
    const ctx = await connect();
    return { ...(await ctx.call("sui_wallet_publish", { package_path: "/p/caf\u00e9\nx", gas_budget: 9 })), ctx };
  } finally {
    process.env.PATH = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
test("a publish's summary holds the counts, a digest of modules and dependencies, and the path", async () => {
  const { body, ctx } = await publish(["0x1", "0x2"]);
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  const hashed = Buffer.concat([u32(2), ...MODULES.flatMap((m) => [u32(m.length), m]), Buffer.from(pad("1") + pad("2"))]);
  assert.equal(body.summary, `publish modules=2 deps=2 sha256=${sha16(hashed)} gas_budget=9 from ${ADDR} on testnet path="/p/caf\\u{e9}\\nx"`);
  assert.deepEqual(body.dependencies, [pad("1"), pad("2")]);
  assert.deepEqual(ctx.state.txs[0].commands[0].Publish.dependencies, body.dependencies);
});
test("builds that differ in one dependency, or in where a module ends, get different digests", async () => {
  const digest = async (...build) => (await publish(...build)).body.summary.match(/ sha256=([0-9a-f]{16}) /)[1];
  const digests = [await digest(["0x1", "0x2"]), await digest(["0x1", "0x3"]), await digest(["0x2", "0x1"]),
    await digest(["0x1", "0x2"], [Buffer.from([1, 2]), Buffer.from([3, 4, 5])])];
  assert.equal(new Set(digests).size, digests.length, digests.join(" "));
  assert.equal(await digest([pad("1"), "0x02"]), digests[0], "the same ids in another spelling");
  assert.match((await publish(["0x1", "nope"])).text, /dependency/);
});

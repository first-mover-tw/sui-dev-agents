// Every wallet tool on injected deps: no keystore, no node, nothing on chain.
// Runs against the shipped bundle.
//
// Run: node --test mcp-server/scripts/wallet-guard.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../bundle/server.mjs";

// A server that ignores injected deps would sign with the real wallet. Stop before any call.
assert.equal(createServer.length, 1, "createServer must take wallet deps");

const MAINNET = "4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S";
const TESTNET = "69WiPg3DAQiwdxfncX6wYQ2siKwAe6L9BZthQea3JNMD";
const ADDR = "0x" + "1".repeat(64);
async function connect({ label = "testnet", chain = TESTNET } = {}) {
  const state = { dryRuns: 0, submitted: [], chainLookups: 0, now: 1_000_000, address: ADDR, n: 0 };
  const server = createServer({
    label,
    chainIdentifier: async () => { state.chainLookups++; if (chain === null || state.chainError) throw new Error("unreachable"); return chain; },
    activeAddress: () => state.address,
    dryRun: async () => { state.dryRuns++; return { txBytes: Uint8Array.from([7, 7, state.dryRuns]), dryRun: { effects: {} } }; },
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
const prepared = async (ctx) => (await ctx.call("sui_wallet_transfer", TRANSFER)).body.pending_id;

test("a label that the node contradicts stops dry runs and executes alike", async () => {
  for (const [label, chain] of [["testnet", MAINNET], ["mainnet", TESTNET], ["devnet", MAINNET], ["localnet", TESTNET], ["testnet", null]]) {
    const ctx = await connect({ label, chain });
    assert.ok((await ctx.call("sui_wallet_transfer", TRANSFER)).isError, `${label}/${chain} dry run`);
    assert.ok((await ctx.call("sui_wallet_publish", { package_path: "/nonexistent" })).isError, `${label}/${chain} publish`);
    assert.ok((await ctx.call("sui_wallet_execute", { pending_id: "transfer-testnet-00000001", confirm_network: label })).isError, `${label}/${chain} execute`);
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
  assert.equal(ctx.state.submitted.length, 0, "an execute flag on a dry-run tool is ignored");
});
test("execute sends the simulated bytes once, and only with the right network", async () => {
  const ctx = await connect();
  const id = await prepared(ctx);
  for (const args of [{ pending_id: id, confirm_network: "mainnet" }, { pending_id: "transfer-testnet-ffffffff", confirm_network: "testnet" }]) {
    const r = await ctx.call("sui_wallet_execute", args);
    assert.ok(r.isError, JSON.stringify(args));
  }
  assert.equal(ctx.state.submitted.length, 0);
  const ok = await ctx.call("sui_wallet_execute", { pending_id: id, confirm_network: "testnet" });
  assert.ok(!ok.isError, ok.text);
  assert.deepEqual(ctx.state.submitted, [{ bytes: [7, 7, 1], sender: ADDR }]);
  const again = await ctx.call("sui_wallet_execute", { pending_id: id, confirm_network: "testnet" });
  assert.ok(again.isError);
  assert.match(again.text, /pending_id/);
  assert.equal(ctx.state.submitted.length, 1);
});
test("a wrong network does not use up the pending transaction", async () => {
  const ctx = await connect();
  const id = await prepared(ctx);
  assert.ok((await ctx.call("sui_wallet_execute", { pending_id: id, confirm_network: "devnet" })).isError);
  assert.ok(!(await ctx.call("sui_wallet_execute", { pending_id: id, confirm_network: "testnet" })).isError);
});
test("a pending transaction expires, and is refused when the signer has changed", async () => {
  const ctx = await connect();
  const stale = await prepared(ctx);
  ctx.state.now += 600_001;
  assert.ok((await ctx.call("sui_wallet_execute", { pending_id: stale, confirm_network: "testnet" })).isError);
  const other = await prepared(ctx);
  ctx.state.address = "0x" + "3".repeat(64);
  assert.ok((await ctx.call("sui_wallet_execute", { pending_id: other, confirm_network: "testnet" })).isError);
  assert.equal(ctx.state.submitted.length, 0);
});
test("at most 20 transactions wait at once; the oldest is dropped", async () => {
  const ctx = await connect();
  const first = await prepared(ctx);
  for (let i = 0; i < 20; i++) await prepared(ctx);
  assert.ok((await ctx.call("sui_wallet_execute", { pending_id: first, confirm_network: "testnet" })).isError);
});
test("the tool that signs is marked as needing a person, and the others no longer take execute", async () => {
  const ctx = await connect();
  const { tools } = await ctx.client.listTools();
  const exec = tools.find((t) => t.name === "sui_wallet_execute");
  assert.equal(exec._meta["anthropic/requiresUserInteraction"], true);
  assert.deepEqual(exec.inputSchema.required.slice().sort(), ["confirm_network", "pending_id"]);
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
  const id = await prepared(ctx);
  assert.ok(!(await ctx.call("sui_wallet_execute", { pending_id: id, confirm_network: "testnet" })).isError);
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
  const id = await prepared(ctx);
  ctx.state.submitError = "timeout";
  const failed = await ctx.call("sui_wallet_execute", { pending_id: id, confirm_network: "testnet" });
  assert.ok(failed.isError);
  ctx.state.submitError = null;
  assert.match((await ctx.call("sui_wallet_execute", { pending_id: id, confirm_network: "testnet" })).text, /pending_id/);
  assert.equal(ctx.state.submitted.length, 1);
});

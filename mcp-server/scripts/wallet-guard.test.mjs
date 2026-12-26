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
import { bcs } from "@mysten/sui/bcs";
import { SuiGrpcClient } from "@mysten/sui/grpc";
import { TransactionDataBuilder } from "@mysten/sui/transactions";
import { createServer } from "../bundle/server.mjs";

// A server that ignores injected deps would sign with the real wallet. Stop before any call.
assert.equal(createServer.length, 1, "createServer must take wallet deps");

const MAINNET = "4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S";
const TESTNET = "69WiPg3DAQiwdxfncX6wYQ2siKwAe6L9BZthQea3JNMD";
const ADDR = "0x" + "1".repeat(64);
// Parameter types as the SDK's getMoveFunction returns them (read from testnet).
const val = (body) => ({ reference: null, body: typeof body === "string" ? { $kind: body } : body });
const ref = (type, reference = "immutable") => ({ reference, body: struct(type).body });
const struct = (type, typeParameters = []) => {
  const [pkg, ...rest] = type.split("::");
  const typeName = ["0x" + pkg.slice(2).padStart(64, "0"), ...rest].join("::");
  return val({ $kind: "datatype", datatype: { typeName, typeParameters } });
};
const CLOCK = ref("0x2::clock::Clock");
const STRING = struct("0x1::string::String");
const CTX = ref("0x2::tx_context::TxContext", "mutable");
const FUNCTIONS = { timestamp_ms: [CLOCK], text: [STRING], noted: [CLOCK, STRING], pay: [val("u64"), CLOCK] };
// What the SDK's executeTransaction returns (types.d.mts: TransactionResult, ExecutionStatus).
const ok = { success: true, error: null };
const SUCCEEDED = { $kind: "Transaction", Transaction: { digest: "D", status: ok, effects: { status: ok } } };
async function connect({ label = "testnet", chain = TESTNET } = {}) {
  const state = { dryRuns: 0, submitted: [], chainLookups: 0, now: 1_000_000, address: ADDR, n: 0, txs: [], functions: { ...FUNCTIONS }, functionReads: [] };
  const server = createServer({
    label,
    chainIdentifier: async () => { state.chainLookups++; if (chain === null || state.chainError) throw new Error("unreachable"); return chain; },
    activeAddress: () => state.address,
    dryRun: async (tx) => { state.dryRuns++; state.txs.push(tx.getData()); return { txBytes: Uint8Array.from([7, 7, state.dryRuns]), dryRun: state.dryRunAnswer ?? { effects: {} } }; },
    moveFunction: async (pkg, module, name) => {
      state.functionReads.push(`${pkg}::${module}::${name}`);
      if (!state.functions[name]) throw new Error("Function not found");
      return state.functions[name];
    },
    sign: async (bytes, sender) => { if (state.signError) throw new Error(state.signError); state.signedFor = sender; return "SIG"; },
    submit: async (bytes, signature) => {
      assert.equal(signature, "SIG");
      state.submitted.push({ bytes: Array.from(bytes), sender: state.signedFor });
      if (state.submitError) throw new Error(state.submitError);
      if (state.submitWith) return state.submitWith();
      return "submitResult" in state ? state.submitResult : SUCCEEDED;
    },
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
  assert.match(failed.text, /may still have reached the network/);
  assert.ok(failed.text.includes(TransactionDataBuilder.getDigestFromBytes(Uint8Array.from([7, 7, 1]))), failed.text);
  ctx.state.submitError = null;
  assert.match((await execute(ctx, tx)).text, /pending_id/);
  assert.equal(ctx.state.submitted.length, 1);
});

test("execute says EXECUTED only for a transaction the chain reports as succeeded", async () => {
  const abort = { success: false, error: { message: "MoveAbort" } };
  // What the SDK makes of an answer without effects (grpc/core.mjs): a failure it has not seen.
  const unseen = { success: false, error: { $kind: "Unknown", message: "Transaction failed", Unknown: null } };
  const digest = TransactionDataBuilder.getDigestFromBytes(Uint8Array.from([7, 7, 1]));
  for (const [result, status, isError] of [
    [SUCCEEDED, "EXECUTED", false],
    [{ $kind: "FailedTransaction", FailedTransaction: { digest: "D", status: abort, effects: { status: abort } } }, "FAILED_ON_CHAIN", true],
    // The effects are what the node said; where they and the rest disagree, a failure in them counts.
    [{ $kind: "Transaction", Transaction: { digest: "D", status: ok, effects: { status: abort } } }, "FAILED_ON_CHAIN", true],
    // No effects: nobody saw it fail, and nobody saw it succeed.
    [{ $kind: "FailedTransaction", FailedTransaction: { digest: "D", status: unseen, effects: null } }, "SUBMITTED", false],
    [{ $kind: "FailedTransaction", FailedTransaction: { digest: "D", status: unseen } }, "SUBMITTED", false],
    [{ $kind: "FailedTransaction", FailedTransaction: { digest: "D" } }, "SUBMITTED", false],
    [{ $kind: "Transaction", Transaction: { digest: "D", status: ok } }, "SUBMITTED", false],
    [{ $kind: "Transaction", Transaction: { digest: "D", status: ok, effects: null } }, "SUBMITTED", false],
    // Effects that say success under a result that says failure: neither is believed.
    [{ $kind: "FailedTransaction", FailedTransaction: { digest: "D", status: unseen, effects: { status: ok } } }, "SUBMITTED", false],
    [{ $kind: "Transaction", Transaction: { digest: "D", status: unseen, effects: { status: ok } } }, "SUBMITTED", false],
    [{ $kind: "Transaction", Transaction: { digest: "D", status: ok, effects: { status: { success: "true" } } } }, "SUBMITTED", false],
    [{ $kind: "Transaction", Transaction: { digest: "D", status: ok, effects: { status: {} } } }, "SUBMITTED", false],
    [{ digest: "D" }, "SUBMITTED", false], [null, "SUBMITTED", false], ["ok", "SUBMITTED", false],
  ]) {
    const ctx = await connect();
    const tx = await prepared(ctx);
    ctx.state.submitResult = result;
    const r = await execute(ctx, tx);
    const label = `${JSON.stringify(result)} -> ${r.text.slice(0, 160)}`;
    assert.equal(r.body?.status, status, label);
    assert.equal(r.isError, isError, label);
    // Computed from the bytes that were signed, so it is there even when the answer holds nothing.
    assert.equal(r.body.digest, digest, label);
    if (status === "FAILED_ON_CHAIN") assert.match(r.body.note, /gas was charged/, label);
    if (status === "SUBMITTED") assert.match(r.body.note, /does not say/, label);
    if (status === "EXECUTED") assert.equal(r.body.note, undefined, label);
    assert.equal(ctx.state.submitted.length, 1, label);
    assert.match((await execute(ctx, tx)).text, /pending_id/, label);
    assert.equal(ctx.state.submitted.length, 1, label);
  }
  const ctx = await connect();
  const tx = await prepared(ctx);
  ctx.state.submitResult = { $kind: "FailedTransaction", FailedTransaction: { digest: "D", status: abort, effects: { status: abort } } };
  assert.match(JSON.stringify((await execute(ctx, tx)).body.error), /MoveAbort/);
});
test("a server given deps under other names, or without both signing deps, does not start", () => {
  // Deps that are not replaced stay real: a test written for other names would reach the keystore.
  const fake = { sign: async () => "SIG", submit: async () => SUCCEEDED };
  assert.throws(() => createServer({ ...fake, signAndSubmit: async () => SUCCEEDED }), /wallet deps/);
  assert.throws(() => createServer({ sign: fake.sign }), /wallet deps/);
  assert.throws(() => createServer({ submit: fake.submit }), /wallet deps/);
  assert.throws(() => createServer({ label: "testnet" }), /wallet deps/);
  // A name every object inherits is not the name of a dep.
  assert.throws(() => createServer({ ...fake, toString: () => "deps" }), /wallet deps/);
  assert.ok(createServer(fake));
  // Only own enumerable properties of a plain object replace anything: what these carry would be
  // dropped, and the server would sign with the keystore.
  class Deps { async sign() { return "SIG"; } async submit() { return SUCCEEDED; } }
  assert.throws(() => createServer(new Deps()), /wallet deps/);
  assert.throws(() => createServer(Object.create(fake)), /wallet deps/);
  assert.throws(() => createServer(Object.assign(Object.create(fake), { label: "testnet" })), /wallet deps/);
  assert.throws(() => createServer([fake.sign, fake.submit]), /wallet deps/);
  const hidden = Object.defineProperty({ submit: fake.submit }, "sign", { value: fake.sign, enumerable: false });
  assert.throws(() => createServer(hidden), /wallet deps/);
  assert.ok(createServer(Object.assign(Object.create(null), fake)));
});
test("an answer the SDK cannot read is reported as a result nobody knows, with the digest", async () => {
  // The SDK's own parser, on answers a node could give: no transaction at all, and one without a
  // sender. It throws on both, so submit throws, and the transaction may well be on chain.
  const answers = [{}, { transaction: { digest: "D", effects: { status: { success: true } } } }];
  for (const answer of answers) {
    const transport = {
      mergeOptions: (options) => options ?? {},
      unary: (method) => Promise.resolve({ response: method.O.create(answer) }),
      serverStreaming() { throw new Error("not used"); },
      clientStreaming() { throw new Error("not used"); },
      duplex() { throw new Error("not used"); },
    };
    const sdk = new SuiGrpcClient({ network: "testnet", baseUrl: "http://127.0.0.1:1", transport });
    const submit = () => sdk.core.executeTransaction({ transaction: Uint8Array.from([1]), signatures: [], include: { effects: true } });
    await assert.rejects(submit, undefined, JSON.stringify(answer));

    const ctx = await connect();
    const tx = await prepared(ctx);
    ctx.state.submitWith = submit;
    const r = await execute(ctx, tx);
    assert.ok(r.isError, r.text);
    assert.match(r.text, /^Result unknown: /);
    assert.doesNotMatch(r.text, /^Execution failed/);
    assert.match(r.text, /may still have reached the network/);
    assert.match(r.text, /This pending_id is used up/);
    assert.ok(r.text.includes(TransactionDataBuilder.getDigestFromBytes(Uint8Array.from([7, 7, 1]))), r.text);
    ctx.state.submitWith = null;
    assert.ok((await execute(ctx, tx)).isError);
    assert.equal(ctx.state.submitted.length, 1);
  }
});
test("bytes in a reply are one base64 string, not a key per byte", async () => {
  const ctx = await connect();
  ctx.state.dryRunAnswer = { effects: { bcs: Uint8Array.from([1, 0, 255]) }, view: new Uint8Array(Uint8Array.from([9, 1, 2, 9]).buffer, 1, 2),
    buffer: Buffer.from("hi"), n: 5n, list: [1, 2] };
  const { body, text } = await ctx.call("sui_wallet_transfer", TRANSFER);
  assert.deepEqual(body.dry_run, { effects: { bcs: "AQD/" }, view: "AQI=", buffer: "aGk=", n: "5", list: [1, 2] }, text);
  // The result of a submit goes the same way.
  ctx.state.submitResult = { ...SUCCEEDED, raw: Uint8Array.from([255, 255]) };
  const sent = await execute(ctx, { id: body.pending_id, summary: body.summary });
  assert.equal(sent.body.result.raw, "//8=", sent.text);
  assert.equal(sent.body.status, "EXECUTED");
});
test("a failure before anything was sent says so", async () => {
  const ctx = await connect();
  const tx = await prepared(ctx);
  ctx.state.signError = "Cannot load keypair";
  const r = await execute(ctx, tx);
  assert.ok(r.isError);
  assert.match(r.text, /nothing was sent/i);
  assert.match(r.text, /Cannot load keypair/);
  assert.doesNotMatch(r.text, /may still have reached/);
  assert.equal(ctx.state.submitted.length, 0);
  ctx.state.signError = null;
  // Whoever approved it approved one attempt.
  assert.match((await execute(ctx, tx)).text, /pending_id/);
  assert.equal(ctx.state.submitted.length, 0);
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
test("a recipient that is not the full 64-digit address is refused", async () => {
  // One digit short would be padded into another address, and a transfer cannot be undone.
  const ctx = await connect();
  for (const recipient of ["0x2222", "2222", "0X" + "2".repeat(64), "2".repeat(64), "0x" + "2".repeat(63)]) {
    const r = await ctx.call("sui_wallet_transfer", { recipient, amount: 0.1 });
    assert.ok(r.isError, recipient);
    assert.match(r.text, /recipient/, recipient);
    assert.match(r.text, /64 hex/, recipient);
    assert.ok(!r.text.includes(recipient), `${recipient}: the error repeats the recipient`);
  }
  assert.equal(ctx.state.dryRuns, 0);
});
test("a full recipient in upper-case hex is paid and shown in lower case", async () => {
  const ctx = await connect();
  const lower = "0x" + "ab".repeat(32);
  const { body } = await ctx.call("sui_wallet_transfer", { recipient: "0x" + "AB".repeat(32), amount: 0.1 });
  assert.equal(body.summary, `transfer 100000000 MIST to ${lower} from ${ADDR} on testnet`);
  assert.equal(body.to, lower);
  const paid = ctx.state.txs[0].inputs.map((i) => Buffer.from(i.Pure.bytes, "base64").toString("hex"));
  assert.ok(paid.includes(lower.slice(2)), `${paid}`);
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
  const { body } = await ctx.call("sui_wallet_call",
    { ...CALL, function_name: "noted", type_args: ["0x2::sui::SUI"], args: ["0x6", "a \"b\""], gas_budget: 7 });
  assert.equal(body.summary, `call ${pad("2")}::clock::noted gas_budget=7 from ${ADDR} on testnet type_args=["${pad("2")}::sui::SUI"] args=[object ${pad("6")}, string "a \\"b\\""]`);
  assert.deepEqual(body.args, [`object ${pad("6")}`, 'string "a \\"b\\""']);
  assert.deepEqual(body.type_args, [`${pad("2")}::sui::SUI`]);
  assert.deepEqual(ctx.state.functionReads, [`${pad("2")}::clock::noted`]);
  const { MoveCall } = ctx.state.txs[0].commands[0];
  assert.deepEqual([MoveCall.package, MoveCall.module, MoveCall.function], [pad("2"), "clock", "noted"]);
});
test("a module or function name that is not a Move identifier is refused", async () => {
  const ctx = await connect();
  for (const bad of ["", "_", "1f", "a b", "a=b", "vault::drain", 'a"b', "f\n", "caf\u00e9",
    `f gas_budget=1 from ${ADDR} on testnet type_args=[] args=[]`]) {
    ctx.state.functions[bad] = [CLOCK];
    for (const field of ["module", "function_name"]) {
      const r = await ctx.call("sui_wallet_call", { ...CALL, [field]: bad });
      assert.ok(r.isError, `${field} ${JSON.stringify(bad)}`);
      assert.match(r.text, new RegExp(field));
    }
  }
  assert.equal(ctx.state.dryRuns, 0);
  ctx.state.functions._f1 = [CLOCK];
  assert.ok(!(await ctx.call("sui_wallet_call", { ...CALL, function_name: "_f1" })).isError);
});

// ---- the arguments: the line says what the bytes carry

// The call as the chain would read it: the built data goes through BCS and back.
function decoded(ctx) {
  const { inputs, commands } = ctx.state.txs.at(-1);
  // Only a node can resolve an object's version; any will do here.
  const resolved = inputs.map((i) => i.UnresolvedObject
    ? { Object: { SharedObject: { objectId: i.UnresolvedObject.objectId, initialSharedVersion: 1, mutable: false } } } : i);
  const kind = bcs.TransactionKind.parse(
    bcs.TransactionKind.serialize({ ProgrammableTransaction: { inputs: resolved, commands } }).toBytes());
  const { inputs: sent, commands: [first] } = kind.ProgrammableTransaction;
  const input = (a) => sent[a.Input];
  return {
    sent, type_args: first.MoveCall?.typeArguments,
    args: first.MoveCall?.arguments.map((a) => input(a).Pure
      ? Buffer.from(input(a).Pure.bytes, "base64") : input(a).Object.SharedObject.objectId),
  };
}
const callOne = async (type, text) => {
  const ctx = await connect();
  ctx.state.functions.one = [type];
  return { ctx, r: await ctx.call("sui_wallet_call", { ...CALL, function_name: "one", args: [text] }) };
};

test("a number reaches a u64 parameter as that number", async () => {
  const ctx = await connect();
  const { body } = await ctx.call("sui_wallet_call", { ...CALL, function_name: "pay", args: ["1000000", "0x6"] });
  assert.ok(body.summary.endsWith(` args=[u64 1000000, object ${pad("6")}]`), body.summary);
  const { args } = decoded(ctx);
  assert.equal(args[0].length, 8);
  assert.equal(bcs.U64.parse(args[0]), "1000000");
  assert.equal(args[1], pad("6"));
  assert.ok(!(await execute(ctx, { id: body.pending_id, summary: body.summary })).isError);
});
test("each parameter type is shown and encoded as itself", async () => {
  const max = (bits) => String(2n ** BigInt(bits) - 1n);
  for (const [type, text, shown, schema, value] of [
    [val("u8"), "255", "u8 255", bcs.U8, 255],
    [val("u16"), max(16), `u16 ${max(16)}`, bcs.U16, 65535],
    [val("u32"), max(32), `u32 ${max(32)}`, bcs.U32, 4294967295],
    [val("u64"), max(64), `u64 ${max(64)}`, bcs.U64, max(64)],
    [val("u64"), "007", "u64 7", bcs.U64, "7"],
    [val("u128"), max(128), `u128 ${max(128)}`, bcs.U128, max(128)],
    [val("u256"), max(256), `u256 ${max(256)}`, bcs.U256, max(256)],
    [val("bool"), "true", "bool true", bcs.Bool, true],
    [val("bool"), "false", "bool false", bcs.Bool, false],
    [val("address"), "0x" + "AB".repeat(32), `address 0x${"ab".repeat(32)}`, bcs.Address, "0x" + "ab".repeat(32)],
    [struct("0x2::object::ID"), "0x7", `id ${pad("7")}`, bcs.Address, pad("7")],
    [STRING, "1000000", 'string "1000000"', bcs.String, "1000000"],
    [STRING, "0x6", 'string "0x6"', bcs.String, "0x6"],
    [STRING, "caf\u00e9", 'string "caf\\u{e9}"', bcs.String, "caf\u00e9"],
    [struct("0x1::ascii::String"), "hi", 'ascii "hi"', bcs.String, "hi"],
  ]) {
    const { ctx, r } = await callOne(type, text);
    assert.ok(!r.isError, `${shown}: ${r.text}`);
    assert.ok(r.body.summary.endsWith(` args=[${shown}]`), `${shown}: ${r.body.summary}`);
    assert.deepEqual(r.body.args, [shown]);
    assert.deepEqual(schema.parse(decoded(ctx).args[0]), value, shown);
    assert.deepEqual(Buffer.from(schema.serialize(value).toBytes()), decoded(ctx).args[0], shown);
  }
  for (const type of [CLOCK, ref("0x2::coin::Coin", "mutable"), struct("0x2::coin::Coin"),
    { reference: "mutable", body: { $kind: "typeParameter", index: 0 } }]) {
    const { ctx, r } = await callOne(type, "0x7");
    assert.deepEqual(r.body.args, [`object ${pad("7")}`]);
    assert.equal(decoded(ctx).args[0], pad("7"));
  }
});
test("an argument that is not a value of its parameter's type is refused, by index and type", async () => {
  const u8s = val({ $kind: "vector", vector: { $kind: "u8" } });
  for (const [type, name, texts] of [
    [val("u64"), "u64", ["abc", "-1", "1.5", "0x6", "", " 1", "1e3", "1_000", "1\n", "18446744073709551616", "9".repeat(100000)]],
    [val("u8"), "u8", ["256"]], [val("u16"), "u16", ["65536"]], [val("u32"), "u32", ["4294967296"]],
    [val("u128"), "u128", [String(2n ** 128n)]], [val("u256"), "u256", [String(2n ** 256n)]],
    [val("bool"), "bool", ["True", "1", ""]],
    [val("address"), "address", ["hello", "0xzz", "100", "", "0x2", "0xAB", "0x" + "1".repeat(63), "0x" + "1".repeat(65),
      "1".repeat(64), "0X" + "1".repeat(64), " 0x" + "1".repeat(64), "0x" + "1".repeat(64) + "\n", "0x" + "g".repeat(64)]],
    [struct("0x2::object::ID"), "::object::ID", ["hello", ""]],
    [CLOCK, "::clock::Clock", ["hello", "0x", "0x" + "1".repeat(65)]],
    [STRING, "::string::String", ["a\ud800"]],
    [struct("0x1::ascii::String"), "::ascii::String", ["caf\u00e9", "a\nb"]],
    [u8s, "vector<u8>", ["abc", "0x6"]],
    [struct("0x1::option::Option", [{ $kind: "u64" }]), "::option::Option<u64>", ["1", "0x6"]],
    [val({ $kind: "typeParameter", index: 0 }), "type parameter", ["0x6"]],
    [val("unknown"), "unknown", ["0x6"]],
  ]) {
    for (const text of texts) {
      const { ctx, r } = await callOne(type, text);
      const label = `${name}: ${JSON.stringify(text).slice(0, 40)}`;
      assert.ok(r.isError, label);
      assert.ok(r.text.includes("args[0]") && r.text.includes(name), `${label}: ${r.text}`);
      // It may be something pasted into the wrong place, a key included.
      if (text.length > 2) assert.ok(!r.text.includes(text), `${label}: the error repeats the argument`);
      assert.equal(ctx.state.dryRuns, 0, label);
    }
  }
  const ctx = await connect();
  const second = await ctx.call("sui_wallet_call", { ...CALL, function_name: "pay", args: ["1", "hello"] });
  assert.match(second.text, /args\[1\]/);
});
test("an address argument has to be the whole address; ids of objects may still be short", async () => {
  // Any 32 bytes are an address: a padded short form would pass the dry run and pay somebody else.
  const short = await callOne(val("address"), "0x" + "2".repeat(63));
  assert.ok(short.r.isError);
  assert.match(short.r.text, /all 64 hex digits/);
  assert.ok(!short.r.text.includes("2".repeat(63)), "the error repeats the argument");
  assert.equal(short.r.body?.pending_id, undefined);
  assert.equal(short.ctx.state.dryRuns, 0);
  const full = await callOne(val("address"), "0x" + "2".repeat(64));
  assert.deepEqual(full.r.body.args, [`address 0x${"2".repeat(64)}`]);
  assert.ok(!(await execute(full.ctx, { id: full.r.body.pending_id, summary: full.r.body.summary })).isError);
  // Short ids stay (0x6 is how the framework's are written). An object that names nothing fails
  // the dry run; an `ID` value is only bytes, and is padded as before.
  for (const type of [CLOCK, struct("0x2::coin::Coin"), struct("0x2::object::ID")]) {
    assert.ok(!(await callOne(type, "0x6")).r.isError);
  }
  const ctx = await connect();
  assert.ok(!(await ctx.call("sui_wallet_call", { ...CALL, type_args: [], package_id: "0x2" })).isError);
});
test("a refused argument names a reference parameter as one", async () => {
  // A function that takes &String wants an object, not text: without the & the refusal reads as a riddle.
  for (const [type, shown] of [
    [CLOCK, `&${pad("2")}::clock::Clock`],
    [ref("0x1::string::String"), `&${pad("1")}::string::String`],
    [ref("0x2::coin::Coin", "mutable"), `&mut ${pad("2")}::coin::Coin`],
    [ref("0x2::coin::Coin", "unknown"), `&${pad("2")}::coin::Coin`],
    [STRING, ` ${pad("1")}::string::String`],
  ]) {
    const { r } = await callOne(type, type === STRING ? "a\ud800" : "hello");
    assert.ok(r.isError && r.text.includes(`as ${shown.trimStart()}:`), `${shown}: ${r.text}`);
  }
});
test("a gas budget that is not a whole positive number of MIST is refused before anything is read", async () => {
  for (const gas_budget of [1.5, -1, 0, 1e21, 2 ** 53]) {
    const ctx = await connect();
    const call = await ctx.call("sui_wallet_call", { ...CALL, gas_budget });
    assert.ok(call.isError, `call ${gas_budget}`);
    assert.match(call.text, /gas_budget/, `call ${gas_budget}`);
    const publish = await ctx.call("sui_wallet_publish", { package_path: "/nonexistent", gas_budget });
    assert.ok(publish.isError, `publish ${gas_budget}`);
    assert.match(publish.text, /gas_budget/, `publish ${gas_budget}`);
    assert.doesNotMatch(publish.text, /Build failed/, `publish ${gas_budget}`);
    // Not the chain id either: the refusal needs nothing from the node.
    assert.deepEqual([ctx.state.chainLookups, ctx.state.functionReads.length, ctx.state.dryRuns], [0, 0, 0], `${gas_budget}`);
  }
  const ctx = await connect();
  assert.ok(!(await ctx.call("sui_wallet_call", { ...CALL, gas_budget: 1 })).isError);
  assert.ok(!(await ctx.call("sui_wallet_call", { ...CALL, gas_budget: Number.MAX_SAFE_INTEGER })).isError);
});
test("a gas budget or an amount past what the type holds is refused as too large, with the limit", async () => {
  const ctx = await connect();
  for (const gas_budget of [2 ** 53, 1e21]) {
    for (const [tool, args] of [["sui_wallet_call", CALL], ["sui_wallet_publish", { package_path: "/nonexistent" }]]) {
      const r = await ctx.call(tool, { ...args, gas_budget });
      assert.match(r.text, /gas_budget is too large: at most 9007199254740991 MIST/, `${tool} ${gas_budget}`);
    }
  }
  for (const gas_budget of [1.5, -1, 0, -(2 ** 60)]) {
    const r = await ctx.call("sui_wallet_call", { ...CALL, gas_budget });
    assert.ok(r.isError && !/too large/.test(r.text), `${gas_budget}: ${r.text}`);
  }
  for (const amount of [18446744073.71, 2e10, 1e20, 1e21, 1e300]) {
    const r = await ctx.call("sui_wallet_transfer", { ...TRANSFER, amount });
    assert.match(r.text, /amount is too large: at most 18446744073\.709551615 SUI/, `${amount}`);
  }
  // Too small, too fine or not sure to be the number typed: not "too large".
  for (const amount of [0, -1, 1e-10, 1.0000000001, 0.1 + 0.2, 1234567890.987654321]) {
    const r = await ctx.call("sui_wallet_transfer", { ...TRANSFER, amount });
    assert.ok(r.isError && !/too large/.test(r.text), `${amount}: ${r.text}`);
  }
  assert.equal(ctx.state.dryRuns, 0);
  // The largest amount with 15 digits that fits.
  assert.ok(!(await ctx.call("sui_wallet_transfer", { ...TRANSFER, amount: 18446744073.7095 })).isError);
});
test("the number of arguments has to match the parameters, TxContext left out", async () => {
  const ctx = await connect();
  Object.assign(ctx.state.functions, { ctxed: [val("u64"), CTX], only: [CTX], none: [],
    own: [struct("0x3::tx_context::TxContext")] });
  const run = (function_name, args) => ctx.call("sui_wallet_call", { ...CALL, function_name, args });
  for (const [name, args] of [["pay", ["1"]], ["pay", []], ["pay", ["1", "0x6", "0x7"]], ["ctxed", ["1", "0x6"]], ["ctxed", []],
    ["only", ["0x6"]], ["none", ["1"]], ["own", []]]) {
    const r = await run(name, args);
    assert.ok(r.isError, `${name} ${args}`);
    assert.match(r.text, /argument/);
  }
  assert.equal(ctx.state.dryRuns, 0);
  for (const [name, args] of [["ctxed", ["1"]], ["only", []], ["none", []]]) assert.ok(!(await run(name, args)).isError, name);
});
test("a function that cannot be read is not called", async () => {
  const ctx = await connect();
  const r = await ctx.call("sui_wallet_call", { ...CALL, function_name: "missing" });
  assert.ok(r.isError);
  assert.match(r.text, /could not read/i);
  assert.equal(ctx.state.dryRuns, 0);
});
test("a type argument is shown with the address the bytes carry", async () => {
  for (const [given, shown] of [
    ["0x2::sui::SUI", `${pad("2")}::sui::SUI`],
    ["2::sui::SUI", `${pad("2")}::sui::SUI`],
    ["u64", "u64"],
    ["vector<0xAB::m::T>", `vector<${pad("ab")}::m::T>`],
    ["0x2::coin::Coin<0x2::sui::SUI,u8>", `${pad("2")}::coin::Coin<${pad("2")}::sui::SUI, u8>`],
    ["0x2::coin::Coin< 0x2::sui::SUI >", `${pad("2")}::coin::Coin<${pad("2")}::sui::SUI>`],
    ["0x2::m::T<vector<u8>, 0x2::m::U<bool,  address>>", `${pad("2")}::m::T<vector<u8>, ${pad("2")}::m::U<bool, address>>`],
  ]) {
    const ctx = await connect();
    const { body, text } = await ctx.call("sui_wallet_call", { ...CALL, type_args: [given] });
    assert.ok(body, `${given}: ${text}`);
    assert.deepEqual(body.type_args, [shown], given);
    assert.ok(body.summary.includes(` type_args=${JSON.stringify([shown])} args=`), body.summary);
    assert.deepEqual(decoded(ctx).type_args, [shown], given);
    assert.deepEqual(ctx.state.txs[0].commands[0].MoveCall.typeArguments, [shown], "nothing left for the SDK to resolve");
  }
});
test("a type argument that is not a type with hex addresses is refused", async () => {
  const ctx = await connect();
  for (const bad of ["@org/app::m::T", "0x2::coin::Coin<@org/app::m::T>", "vector<@org/app::m::T>", "app.sui/x::m::T",
    "0x::m::T", "0xzz::m::T", "0x2::sui", "0x2::a::b::c", "0x2::sui::SUI junk", "0x2::su i::SUI", "", "u7", "vector<>",
    // The SDK's parser stops at what it understands and drops the rest.
    "0x2::sui::SUI<u8", "0x2::sui::SUI<u8> junk", "0x2::coin::Coin<u8>junk", "0x2::coin::Coin<0x2::sui::SUI<u8>",
    "0x2::coin::Coin<u8>>", "0x2::coin::Coin<u8><u16>", "vector<0x2::sui::SUI<u8>", "0x2::sui::SUI>>>", "0x2::coin::Coin<>",
    "0x2::coin::Coin<u8>,u8", "0x2::coin::Coin<\nu8>"]) {
    const r = await ctx.call("sui_wallet_call", { ...CALL, type_args: ["u8", bad] });
    assert.ok(r.isError, bad);
    assert.match(r.text, /type_args\[1\]/, bad);
  }
  assert.equal(ctx.state.dryRuns, 0);
});
test("an amount becomes exactly that many MIST", async () => {
  // 1.001 * 1e9 is 1000999999.9999999 in floating point: the MIST are read from the decimal digits instead.
  for (const [amount, mist] of [[1.001, 1001000000n], [0.1, 100000000n], [1.000000001, 1000000001n], [0.000000001, 1n],
    [0.0000001, 100n], [0.0000015, 1500n], [18446744073.7095, 18446744073709500000n],
    [10000000, 10000000000000000n], [90071992.5474099, 90071992547409900n], [123456789.123456, 123456789123456000n]]) {
    const ctx = await connect();
    const { body, text } = await ctx.call("sui_wallet_transfer", { ...TRANSFER, amount });
    assert.ok(body, `${amount}: ${text}`);
    const sent = decoded(ctx).sent.map((i) => Buffer.from(i.Pure.bytes, "base64")).filter((b) => b.length === 8).map((b) => bcs.U64.parse(b));
    assert.deepEqual(sent, [String(mist)], `${amount}`);
    assert.ok(body.summary.startsWith(`transfer ${mist} MIST to `), `${amount}: ${body.summary}`);
  }
});
test("an amount that cannot be taken exactly is refused", async () => {
  // Past 15 significant digits a JSON number is not sure to be the number that was typed.
  const ctx = await connect();
  for (const amount of [0, -1, 1e-10, 0.0000000001, 1.5e-9, 1.0000000001, 18446744073.8, 0.1 + 0.2, 9007199.254740993, 123456789.123456789,
    1234567890.987654321, 1e20, 1e21, 2e10]) {
    const r = await ctx.call("sui_wallet_transfer", { ...TRANSFER, amount });
    assert.ok(r.isError, `${amount}: ${r.text.slice(0, 120)}`);
    assert.match(r.text, /amount/, `${amount}`);
  }
  assert.equal(ctx.state.dryRuns, 0);
});
test("a long summary is cut with a mark and a digest of the whole, and still works", async () => {
  const ctx = await connect();
  const args = ["x".repeat(2000)];
  const { body } = await ctx.call("sui_wallet_call", { ...CALL, function_name: "text", args });
  const full = `call ${pad("2")}::clock::text gas_budget=50000000 from ${ADDR} on testnet type_args=[] args=[string ${JSON.stringify(args[0])}]`;
  assert.match(body.summary, CUT);
  assert.equal(body.summary, `${full.slice(0, 540)} ...(cut ${full.length - 540} more) sha256=${sha16(full)}`);
  assert.ok(body.summary.replace(CUT, "").length <= 600);
  assert.ok(body.summary.replace(CUT, "").includes(` gas_budget=50000000 from ${ADDR} on testnet `), "the cut took a fixed field");
  assert.ok(!(await execute(ctx, { id: body.pending_id, summary: body.summary })).isError);
});
test("the summary is one line of printable ASCII whatever the arguments hold", async () => {
  const ctx = await connect();
  const { body } = await ctx.call("sui_wallet_call", { ...CALL, function_name: "text", args: ["a\nMAINNET \u00e9\u202e\u{1f600}\u007f"] });
  assert.match(body.summary, /^[\x20-\x7e]+$/);
  assert.ok(body.summary.includes('args=[string "a\\nMAINNET \\u{e9}\\u{202e}\\u{1f600}\\u{7f}"]'), body.summary);
  assert.ok(!(await execute(ctx, { id: body.pending_id, summary: body.summary })).isError);
});
test("names too long to show whole are refused, and nothing is stored", async () => {
  const ctx = await connect();
  for (const names of [{ module: "m".repeat(600) }, { function_name: "f".repeat(600) }]) {
    ctx.state.functions["f".repeat(600)] = [CLOCK];
    const r = await ctx.call("sui_wallet_call", { ...CALL, ...names });
    assert.ok(r.isError, Object.keys(names)[0]);
    assert.match(r.text, /too long/);
  }
  assert.equal(ctx.state.dryRuns, 0);
});

// Publishes a build result: the only sui on PATH is a stub that prints it.
const MODULES = [Buffer.from([1, 2, 3]), Buffer.from([4, 5])];
async function publish(dependencies, modules = MODULES, where = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wallet-guard-"));
  const built = JSON.stringify({ modules: modules.map((m) => m.toString("base64")), dependencies });
  fs.writeFileSync(path.join(dir, "sui"), `#!/bin/sh\necho '${built}'\n`, { mode: 0o755 });
  const before = process.env.PATH;
  process.env.PATH = dir;
  try {
    const ctx = await connect(where);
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

// ---- mainnet in the line itself: Claude Code shows a tool's arguments; what a hook adds, not always

const LEAD = "MAINNET (real funds): ";
const ON_MAINNET = { label: "mainnet", chain: MAINNET };
test("on mainnet every summary starts by saying so, and on no other network", async () => {
  const m = await connect(ON_MAINNET);
  const transfer = await m.call("sui_wallet_transfer", TRANSFER);
  assert.equal(transfer.body.summary, `${LEAD}transfer 100000000 MIST to ${TRANSFER.recipient} from ${ADDR} on mainnet`);
  const call = await m.call("sui_wallet_call", CALL);
  assert.equal(call.body.summary,
    `${LEAD}call ${pad("2")}::clock::timestamp_ms gas_budget=50000000 from ${ADDR} on mainnet type_args=[] args=[object ${pad("6")}]`);
  const published = await publish(["0x1"], MODULES, ON_MAINNET);
  assert.ok(published.body.summary.startsWith(`${LEAD}publish modules=2 deps=1 sha256=`), published.text);
  assert.ok(published.body.summary.includes(` from ${ADDR} on mainnet path=`), published.text);

  for (const [label, chain] of [["testnet", TESTNET], ["devnet", "aDevnetChain"], ["localnet", "aLocalChain"]]) {
    const ctx = await connect({ label, chain });
    const t = await ctx.call("sui_wallet_transfer", TRANSFER);
    assert.equal(t.body.summary, `transfer 100000000 MIST to ${TRANSFER.recipient} from ${ADDR} on ${label}`);
    const c = await ctx.call("sui_wallet_call", CALL);
    assert.ok(c.body.summary.startsWith(`call ${pad("2")}::clock::timestamp_ms `) && !c.body.summary.includes("MAINNET"), c.text);
    const p = await publish(["0x1"], MODULES, { label, chain });
    assert.ok(p.body.summary.startsWith("publish modules=2 ") && !p.body.summary.includes("MAINNET"), p.text);
  }
});
test("on mainnet the line without its first words is not signed", async () => {
  const ctx = await connect(ON_MAINNET);
  const tx = await prepared(ctx);
  const bare = tx.summary.slice(LEAD.length);
  assert.ok(tx.summary.startsWith(LEAD) && bare.startsWith("transfer "), tx.summary);
  assert.ok((await execute(ctx, { id: tx.id, summary: bare }, "mainnet")).isError);
  assert.equal(ctx.state.submitted.length, 0);
  assert.ok(!(await execute(ctx, tx, "mainnet")).isError);
  assert.equal(ctx.state.submitted.length, 1);
});
test("a long line on mainnet is cut at its end, and a name that would push the start out is refused", async () => {
  const ctx = await connect(ON_MAINNET);
  const args = ["x".repeat(2000)];
  const { body } = await ctx.call("sui_wallet_call", { ...CALL, function_name: "text", args });
  const full = `${LEAD}call ${pad("2")}::clock::text gas_budget=50000000 from ${ADDR} on mainnet type_args=[] args=[string ${JSON.stringify(args[0])}]`;
  assert.equal(body.summary, `${full.slice(0, 540)} ...(cut ${full.length - 540} more) sha256=${sha16(full)}`);
  assert.ok(body.summary.includes(` gas_budget=50000000 from ${ADDR} on mainnet `), "the cut took a fixed field");
  assert.ok(!(await execute(ctx, { id: body.pending_id, summary: body.summary }, "mainnet")).isError);

  // 530 characters of fixed text on testnet, 552 with the lead: over the 540 that are always kept.
  const module = "m".repeat(340);
  const elsewhere = await connect();
  assert.ok((await elsewhere.call("sui_wallet_call", { ...CALL, module })).body, "fits on testnet");
  const here = await connect(ON_MAINNET);
  const refused = await here.call("sui_wallet_call", { ...CALL, module });
  assert.ok(refused.isError);
  assert.match(refused.text, /too long/);
  assert.equal(here.state.dryRuns, 0);

  // The line itself: 540 characters before the lists are kept whole, 541 are refused.
  const fixed = (module) => `${LEAD}call ${pad("2")}::${module}::timestamp_ms gas_budget=50000000 from ${ADDR} on mainnet`;
  const atLimit = "m".repeat(540 - fixed("").length);
  assert.equal(fixed(atLimit).length, 540);
  const edge = await connect(ON_MAINNET);
  const kept = await edge.call("sui_wallet_call", { ...CALL, module: atLimit });
  // (With the lists the line is past 600, so it is cut: right after the part that is always kept.)
  assert.ok(kept.body?.summary.startsWith(fixed(atLimit) + " ...(cut "), kept.text);
  const over = await edge.call("sui_wallet_call", { ...CALL, module: atLimit + "m" });
  assert.ok(over.isError && /too long/.test(over.text), over.text);
  assert.equal(edge.state.dryRuns, 1);
});

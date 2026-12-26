---
name: sui-ts-sdk
description: Use when writing TypeScript code interacting with SUI blockchain via @mysten/sui SDK. Covers PTB construction, client setup, transaction execution, and on-chain queries. Triggers on backend scripts, CLI tools, serverless functions, or any non-React TS SDK usage. For frontend-specific setup (dApp Kit, wallet adapters, React hooks), use sui-frontend skill alongside this one.
---

# Sui TypeScript SDK Skill

## SDK Versions

Targets: `@mysten/sui` 3.2.0 (^3.2.0). Tested: 2026-12-25.

**Compatibility notes:** Sui 2.x removed `SuiClient` from `@mysten/sui/client`, `@mysten/sui/cryptography/hash`, and event pub/sub (WebSocket `subscribeEvent` is gone — use the gRPC streams `client.subscriptionService.subscribeEvents`/`subscribeCheckpoints` (≥2.23) or an indexer). If your install is on 1.x, stop and either upgrade or follow the 1.x patterns in your installed package's README — do not mix.

---

You are writing TypeScript code that interacts with the Sui blockchain using the `@mysten/sui` SDK (3.x). Follow these rules precisely. This skill covers PTB (Programmable Transaction Block) construction, client setup, transaction execution, and on-chain queries. These patterns apply equally in backend scripts and frontend apps. If you are building a frontend, use the **sui-frontend** skill first (or alongside this one) for dApp Kit setup, wallet connection, and React integration — then apply the PTB and client patterns from this skill.

---

## 1. Package & Imports

The SDK package is `@mysten/sui`. The old package name `@mysten/sui.js` was renamed at v1.0 and must not be used.

Install with `npm install @mysten/sui` (`@mysten/sui.js` no longer receives updates).

All imports use subpath exports from `@mysten/sui`:

```typescript
// @check:skip — contrasts correct vs deliberately-wrong imports
// correct subpath imports
import { Transaction } from '@mysten/sui/transactions';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import { SuiGrpcClient } from '@mysten/sui/grpc';

import { TransactionBlock } from '@mysten/sui.js'; // wrong: old package name (deprecated, removed at v1.0)
import { Transaction } from '@mysten/sui'; // wrong: no root export — import from a subpath like @mysten/sui/transactions
```

**ESM-only (v2+)**: Set `"type": "module"` in `package.json` and update `tsconfig.json`:

```json
{ "compilerOptions": { "moduleResolution": "NodeNext", "module": "NodeNext" } }
```

---

## 2. Client Setup

The SDK provides two client types: `SuiGrpcClient` (**use this for new code**, best performance) and `SuiGraphQLClient`. JSON-RPC was removed in `@mysten/sui` 3.0: `@mysten/sui/jsonRpc` survives only as a stub whose constructor throws (its types are `any`, so an import type-checks and then fails at runtime), and the JSON-RPC server code is gone from `MystenLabs/sui` as of `mainnet-v1.85.2`; use `SuiGrpcClient` (`@mysten/sui/grpc`) or `SuiGraphQLClient` (`@mysten/sui/graphql`).

```typescript
// Recommended — gRPC client (best performance, type-safe protobuf)
import { SuiGrpcClient } from '@mysten/sui/grpc';

const client = new SuiGrpcClient({
  network: 'testnet',
  baseUrl: 'https://fullnode.testnet.sui.io:443',
});
```

For GraphQL clients and gRPC service clients, see [references/advanced-patterns.md](references/advanced-patterns.md).

gRPC base URLs: `https://fullnode.mainnet.sui.io:443`, `https://fullnode.testnet.sui.io:443`, `https://fullnode.devnet.sui.io:443`.

---

## 3. Transaction Construction

A Programmable Transaction Block (PTB) is built using the `Transaction` class. The class was renamed from `TransactionBlock` at v1.0:

```typescript
// @check:skip — contrasts correct vs deliberately-wrong class name
// correct
import { Transaction } from '@mysten/sui/transactions';
const tx = new Transaction();

import { TransactionBlock } from '@mysten/sui.js/transactions'; // wrong: old class name, deprecated pre-1.0
const txb = new TransactionBlock();
```

Cloning (`Transaction.from(existingTx)`) and serialization (`await tx.toJSON()`; `tx.serialize()` is deprecated): [references/transaction-details.md](references/transaction-details.md).

---

## 4. Pure Value Inputs

Use `tx.pure.<type>()` helpers for non-object inputs. These handle BCS serialization automatically. **Never manually BCS-encode values when a `tx.pure` helper exists.**

```typescript
// @check:skip
// Typed pure helpers
tx.pure.u8(255);
tx.pure.u16(65535);
tx.pure.u32(4294967295);
tx.pure.u64(1000000n);              // accepts bigint or number
tx.pure.u128(1000000n);
tx.pure.u256(1000000n);
tx.pure.bool(true);
tx.pure.string('hello');
tx.pure.address('0xSomeAddress');
tx.pure.id('0xSomeObjectId');       // equivalent to address, for object IDs as values

// Vectors
tx.pure.vector('u64', [100n, 200n, 300n]);
tx.pure.vector('address', [addr1, addr2]);
tx.pure.vector('bool', [true, false]);

// Option
tx.pure.option('u64', 42n);         // Some(42)
tx.pure.option('u64', null);        // None
```

```typescript
// @check:skip
// don't manually construct BCS for types that have helpers
import { bcs } from '@mysten/sui/bcs';
tx.pure(bcs.U64.serialize(100));    // unnecessary — use tx.pure.u64(100)
```

For types without a built-in helper, fall back to `tx.pure(bcsBytes)`, where `bcsBytes` comes from a `bcs.struct(...)` / `bcs.enum(...)` / `bcs.vector(...)` schema's `.serialize(...)`: [references/examples.md](references/examples.md) §4.

---

## 5. Object Inputs

Use `tx.object(id)` for object inputs. The SDK automatically resolves object metadata (version, digest, ownership) at build time — **do not hardcode object versions**.

```typescript
// @check:skip
// Let the SDK resolve object details
tx.object('0xSomeObjectId');

// Well-known system object shortcuts
tx.object.system();    // 0x5 — Sui system state
tx.object.clock();     // 0x6 — Clock
tx.object.random();    // 0x8 — Random
tx.object.denyList();  // 0x403 — DenyList

// Construct an Option<Object> input
tx.object.option({
  type: '0xpkg::mod::MyType',
  value: '0xSomeObjectId',      // Some(obj) — or omit `value` for None
});
```

```typescript
// @check:skip
// don't hardcode object versions
tx.object(Inputs.ObjectRef({
  objectId: '0x...',
  version: '42',     // will break when object is modified
  digest: 'abc...',
}));
// Exception: offline building (see references/advanced-patterns.md § Offline Building)
```

### Receiving objects

When a Move function takes a `Receiving<T>` parameter, the SDK auto-converts `tx.object()` to a receiving reference. No special handling is needed — just pass the object ID normally.

---

## 6. Built-in Commands

### splitCoins

Creates new coins by splitting from a source coin. Returns an array of coin references:

```typescript
// @check:skip
// Split from gas coin — most common pattern for SUI
const [coin] = tx.splitCoins(tx.gas, [1000]);

// Split multiple amounts
const [coin1, coin2] = tx.splitCoins(tx.gas, [1000, 2000]);

// Split from a non-gas coin
const [portion] = tx.splitCoins(tx.object('0xMyCoin'), [500]);
```

### mergeCoins

Merges coins into a destination coin:

```typescript
// @check:skip
tx.mergeCoins(tx.object('0xDestCoin'), [
  tx.object('0xCoinA'),
  tx.object('0xCoinB'),
]);
```

### transferObjects

Transfers one or more objects to a recipient address:

```typescript
// @check:skip
// Transfer a split coin
const [coin] = tx.splitCoins(tx.gas, [1000]);
tx.transferObjects([coin], '0xRecipientAddress');

// Transfer existing objects
tx.transferObjects(
  [tx.object('0xObj1'), tx.object('0xObj2')],
  '0xRecipientAddress',
);

// Transfer the entire gas coin (send all SUI to someone)
tx.transferObjects([tx.gas], '0xRecipientAddress');
```

### moveCall

Calls a Move function:

```typescript
// @check:skip
tx.moveCall({
  target: '0xPackageId::module_name::function_name',
  arguments: [
    tx.object('0xSomeObject'),     // object argument
    tx.pure.u64(1000),             // pure value argument
  ],
  typeArguments: ['0x2::sui::SUI'], // generic type parameters
});
```

**Return values** from `moveCall` are usable in subsequent commands:

```typescript
// @check:skip
const [result] = tx.moveCall({
  target: '0xpkg::amm::swap',
  arguments: [tx.object(poolId), coin],
  typeArguments: [coinTypeA, coinTypeB],
});
// Use the result in the next command
tx.transferObjects([result], myAddress);
```

### makeMoveVec and publish

`tx.makeMoveVec({ type, elements })` builds a `vector<T>` of objects to pass into a Move call — example in [references/transaction-details.md](references/transaction-details.md). Publishing from TS (`tx.publish({ modules, dependencies })`) overlaps the **sui-deployer** skill: see [references/advanced-patterns.md](references/advanced-patterns.md#publishing-a-package).

---

## 7. Command Result Chaining

Every command returns references that can be used as inputs to subsequent commands. This is the core power of PTBs — composing multiple operations atomically:

```typescript
// @check:skip
const tx = new Transaction();

// Step 1: Split a coin
const [coin] = tx.splitCoins(tx.gas, [1_000_000]);

// Step 2: Pass the split coin into a Move call
const [receipt] = tx.moveCall({
  target: '0xpkg::shop::buy_item',
  arguments: [tx.object(shopId), coin, tx.pure.string('sword')],
});

// Step 3: Transfer the receipt to the sender
tx.transferObjects([receipt], myAddress);
```

For commands that return multiple values, destructure the result array:

```typescript
// @check:skip
const [coinOut, receipt] = tx.moveCall({
  target: '0xpkg::amm::swap',
  arguments: [tx.object(poolId), coinIn],
  typeArguments: [typeA, typeB],
});
// coinOut is the first return value, receipt is the second
```

For advanced PTB composability (multi-step swap+stake, flash loan hot potato patterns), see [references/advanced-patterns.md](references/advanced-patterns.md).

---

## 8. Gas Coin

`tx.gas` is a special reference to the gas payment coin:

```typescript
// @check:skip
// Split from gas coin (by-reference)
const [coin] = tx.splitCoins(tx.gas, [100]);

// Merge into gas coin
tx.mergeCoins(tx.gas, [tx.object('0xOtherCoin')]);

// Transfer the entire gas coin (moves all SUI)
tx.transferObjects([tx.gas], recipient);

// Pass gas coin as a Move call argument (by-reference)
tx.moveCall({
  target: '0xpkg::mod::deposit',
  arguments: [tx.object(vaultId), tx.gas],
});
```

### Gas configuration

The SDK sets gas price, budget and payment coins automatically; override only when needed (`tx.setGasPrice`, `tx.setGasBudget`, `tx.setGasPayment`, `tx.setSender`). Gas payment coins must not overlap with transaction input objects. The overrides, the `ValidDuring` expiration that is set automatically on address-balance gas, the `Validity` expiration variant and the `INVALID_TX_CONTEXT` error code: [references/transaction-details.md](references/transaction-details.md).

---

## 9. Transaction Intents — `coinWithBalance`

For non-SUI coin types, manually splitting coins is complex because you must find, select, and merge coins of the correct type. The `coinWithBalance` intent automates this:

```typescript
// @check:skip
import { coinWithBalance, Transaction } from '@mysten/sui/transactions';

const tx = new Transaction();

// REQUIRED: setSender when using coinWithBalance with non-SUI types
tx.setSender(keypair.toSuiAddress());

tx.transferObjects(
  [
    // SUI coin — splits from gas coin automatically
    coinWithBalance({ balance: 1_000_000 }),

    // Non-SUI coin — SDK finds, merges, and splits automatically
    coinWithBalance({ balance: 500_000, type: '0xpkg::token::TOKEN' }),
  ],
  recipient,
);
```

**Why use `coinWithBalance` over manual `splitCoins`?**

For SUI, `tx.splitCoins(tx.gas, [...])` works fine. But for other coin types, you would need to query owned coins, pick enough to cover the amount, merge them, then split. `coinWithBalance` does all of this automatically during the build phase.

**Important**: `setSender()` is required when using `coinWithBalance` with non-SUI types so the SDK can query the sender's coins during the build phase. For SUI-only `coinWithBalance`, it splits from the gas coin and does not require `setSender`.

### Address-balance withdrawals and allowances

`tx.coin(options)` / `tx.balance(options)` take **either** `useGasCoin` **or** `allowance` (mutually exclusive at the type level); `tx.withdrawal({ from: 'sender' | 'sponsor' | 'allowance', … })` adds a raw `FundsWithdrawal` input. Allowances are live on mainnet since P138. The option types, the widened `withdrawFrom` union (`SenderAllowance`, `FrozenAddress` — exhaustive `switch` checks over it stop compiling) and a worked allowance spend: [references/transaction-details.md](references/transaction-details.md).

---

## 10. Execution & Status Checking

### Sign and execute

```typescript
// @check:skip
const result = await client.signAndExecuteTransaction({
  signer: keypair,
  transaction: tx,
});

// ALWAYS check for failure — a finalized tx can still fail (Move abort, gas)
if (result.$kind === 'FailedTransaction') {
  throw new Error(
    `Transaction failed: ${result.FailedTransaction.status.error?.message}`,
  );
}
```

### Execution with include options

```typescript
// @check:skip
const result = await client.core.signAndExecuteTransaction({
  transaction: tx,
  signer: keypair,
  include: { effects: true, events: true, balanceChanges: true, objectTypes: true },
});
```

On `SuiGrpcClient` (sui ≥2.22), transaction methods also accept `include: { protoJson: true }` — the result then carries a `protoJson` field with the raw protobuf-JSON gRPC response (works on `getTransaction`, `waitForTransaction`, `executeTransaction`, `signAndExecuteTransaction`, `simulateTransaction`).

### Waiting for indexing

After execution, wait before follow-up queries:

```typescript
// @check:skip
await client.waitForTransaction({ digest: result.digest });
// Now safe to query updated state
```

### Many transactions from one signer

A backend or bot that sends many transactions from one address should use `SerialTransactionExecutor` (a queue, cached object versions, one reused gas coin) or `ParallelTransactionExecutor` (a pool of gas coins; experimental) from `@mysten/sui/transactions` instead of waiting for indexing between sends: [references/executors.md](references/executors.md).

For separate sign + execute, multi-sig, keypairs, offline building, client extensions, v1→v2 migration, and common mistakes, see [references/advanced-patterns.md](references/advanced-patterns.md); every reference file is listed under **References** below.

For **sponsored transactions** specifically, see [references/ptbs-advanced.md](references/ptbs-advanced.md) (concept) and [references/examples.md](references/examples.md) §3 (complete code).

---

## 11. Common Query Patterns

### Core API (recommended)

```typescript
// @check:skip
// Get object
const obj = await client.core.getObject({
  objectId: '0xObjId',
  include: { content: true, owner: true },
});

// List owned objects
const objects = await client.core.listOwnedObjects({ owner: '0xAddress', include: { content: true } });

// List coins / balances
const coins = await client.core.listCoins({ owner: '0xAddress' });
const balances = await client.core.listBalances({ owner: '0xAddress' });

// Get transaction
const txn = await client.core.getTransaction({ digest: 'Digest', include: { effects: true, events: true } });

// Simulate (dry run)
const simResult = await client.core.simulateTransaction({ transaction: txBytes, include: { effects: true } });

// Dynamic fields
const fields = await client.core.listDynamicFields({ parentId: '0xParentObjId' });

// List transactions / events with filters (sui ≥2.23, verified vs 2.23.2 d.mts)
const txs = await client.core.listTransactions({ /* ListTransactionsOptions */ });
const events = await client.core.listEvents({ /* ListEventsOptions */ });
```

**2.23.x notes** (verified vs 2.23.2 `.d.mts` unless marked changelog-only):
- `core.listTransactions` / `core.listEvents` exist on both client backends (gRPC / GraphQL); gRPC also ships a streaming `SubscriptionService` (`subscribeCheckpoints` / `subscribeTransactions` / `subscribeEvents`).
- `TransactionEffects.gasObject` is typed `ChangedObject | null` (2.23.2) — reader code must handle `null` (e.g. failed sponsor path). The raw gRPC proto layer instead marks it optional (`?:`), not `| null`.
- `simulateTransaction` on a transaction with an explicit empty gas payment performs real backend gas selection (changelog-only; the options type has no `gasPayment` field — gas payment lives on the transaction itself).

All core methods accept an `AbortSignal` via `options.signal`. Note: before sui 2.20.4 `SuiGrpcClient` accepted `signal` but never forwarded it (requests could not be cancelled); 2.20.4 fixes this, including MVR `resolveType`/`resolvePackage` resolution.

### gRPC transport, error codes and service clients

- `RpcError.code` is a **string**, not a number: compare it with `GrpcStatusCode[GrpcStatusCode.DEADLINE_EXCEEDED]`. Both are exported from `@mysten/sui/grpc`.
- sui 3.x: binary is the default wire format, `baseUrl` must be an absolute `http(s)` URL or a path starting with `/`, and a network failure is `UNAVAILABLE`, not `INTERNAL`.
- The details, which `GrpcWebOptions` are forwarded to the transport (`timeout`, `meta`, … from 2.29.0) and examples: [references/grpc-and-verify.md](references/grpc-and-verify.md).
- Lower-level service clients (`ledgerService`, `transactionExecutionService`, `movePackageService`, etc.): [references/advanced-patterns.md](references/advanced-patterns.md#grpc-service-clients).

### Verifying signatures (`@mysten/sui/verify`)

Since sui 3.0 the `options` argument of `verifyTransactionSignature`, `isValidTransactionSignature`, `verifyPersonalMessageSignature` and `isValidPersonalMessageSignature` is **required**: `{ client, address? }` (a node verifies and, when `address` is given, also accepts the account's current address aliases) or `{ offline: true, address? }` (local check; zkLogin signatures throw). For these four, `{ address }` alone no longer type-checks. The local-only `verifySignature` and `isValidSignature` keep the old optional `{ address? }` and take neither `client` nor `offline`. Signatures and examples: [references/grpc-and-verify.md](references/grpc-and-verify.md).

---

## 12. What the Sui TS SDK is NOT

| Mistake | Correct approach |
|---------|-----------------|
| `import ... from '@mysten/sui.js'` | Use `@mysten/sui` — `.js` suffix removed at v1.0 |
| `new TransactionBlock()` | Use `new Transaction()` — renamed at v1.0 |
| `client.signAndExecuteTransactionBlock()` | Use `client.signAndExecuteTransaction()` |
| Hardcoding object versions in `tx.object()` | Let SDK resolve automatically (except offline builds) |
| Manual BCS for basic types | Use `tx.pure.u64()`, `tx.pure.address()`, etc. |
| Not checking `result.$kind` after execution | Always check for `FailedTransaction` |
| Querying state immediately after execution | Use `client.waitForTransaction()` first |
| Using `SuiClient` / `getFullnodeUrl` | Removed in v2 — use `SuiGrpcClient` |
| `tx.serialize()` | Use `await tx.toJSON()` |

---

## Integration

### Called By
- `sui-full-stack` (Phase 2: Development)
- `sui-frontend` (PTB construction patterns)

### Calls
- `sui-docs-query` - Query latest SDK documentation

## References

- [references/advanced-patterns.md](references/advanced-patterns.md) - Execution, keypairs, offline building, sponsored tx, extensions, v1→v2 migration, common mistakes
- [references/reference.md](references/reference.md) - Complete v1-to-v2 API mapping
- [references/examples.md](references/examples.md) - Advanced PTB examples and patterns
- [references/transaction-details.md](references/transaction-details.md) - Cloning, serialization, `makeMoveVec`, gas configuration and expirations, address-balance withdrawals and allowances
- [references/grpc-and-verify.md](references/grpc-and-verify.md) - gRPC transport options and error codes, verifying signatures
- [references/executors.md](references/executors.md) - `SerialTransactionExecutor` / `ParallelTransactionExecutor` for many transactions from one signer

### Related @mysten packages (niche / pre-1.0, not yet covered in depth)

- `@mysten/payment-kit` (`PaymentKitClient`, `paymentKit` client `$extend()` plugin, payment URIs), *experimental* — structured on-chain payment flows. Reach for it instead of hand-rolling coin transfers when you need payment-request semantics.
- `@mysten/pas` (`PASClient`) — Permissioned Assets Standard; regulated/compliance-gated asset transfers. Niche.

## See Also

- [ptbs-advanced.md](references/ptbs-advanced.md) — Read when building a sponsored transaction, reading pruned/archival history, or mapping a use-case to the right client API

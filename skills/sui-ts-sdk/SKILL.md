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

```bash
# correct
npm install @mysten/sui

# deprecated package name — will not receive updates
npm install @mysten/sui.js
```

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

### Network URLs

| Network | gRPC base URL |
|---------|--------------|
| Mainnet | `https://fullnode.mainnet.sui.io:443` |
| Testnet | `https://fullnode.testnet.sui.io:443` |
| Devnet | `https://fullnode.devnet.sui.io:443` |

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

### Cloning a transaction

```typescript
// @check:skip
// v1.0+
const newTx = Transaction.from(existingTx);

// wrong: old constructor-based cloning
const newTx = new TransactionBlock(existingTx);
```

### Serialization

```typescript
// @check:skip
// v1.0+ — async, runs serialization plugins
const json = await tx.toJSON();

// Deserialize
const restored = Transaction.from(json);

// deprecated
const bytes = tx.serialize();
```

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

For advanced types without a built-in helper, fall back to `tx.pure(bcsBytes)` where `bcsBytes` is a `Uint8Array`:

```typescript
// @check:skip
import { bcs } from '@mysten/sui/bcs';

const MyStruct = bcs.struct('MyStruct', {
  id: bcs.Address,
  value: bcs.U64,
});
tx.pure(MyStruct.serialize({ id: '0x...', value: 100n }));
```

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

### makeMoveVec

Constructs a `vector<T>` of objects for passing into a Move function:

```typescript
// @check:skip
const vec = tx.makeMoveVec({
  type: '0xpkg::mod::MyType',
  elements: [tx.object('0xA'), tx.object('0xB')],
});
tx.moveCall({
  target: '0xpkg::mod::process_all',
  arguments: [vec],
});
```

### publish

Publishing a Move package from TS is occasional and overlaps the **sui-deployer**
skill. For the `tx.publish({ modules, dependencies })` pattern and the
`sui move build --dump-bytecode-as-base64` step, see
[references/advanced-patterns.md](references/advanced-patterns.md#publishing-a-package)
or the sui-deployer skill.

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

The SDK automatically sets gas price, budget, and selects gas payment coins. Override only when needed:

```typescript
// @check:skip
// Manual overrides (rarely needed)
tx.setGasPrice(1000);
tx.setGasBudget(10_000_000);
tx.setGasPayment([{
  objectId: '0x...',
  version: '1',
  digest: '...',
}]);
// Gas payment coins must not overlap with transaction input objects

// Set sender explicitly (required for some offline or sponsored flows)
tx.setSender('0xSenderAddress');
```

> **Address-balance gas + expiration (`@mysten/sui` ≥2.22.1):** when a transaction uses address-balance gas (explicit empty gas payment) **and** a preset gas budget — i.e. backend gas selection is skipped (`doGasSelection` is false: `dist/grpc/core.mjs:551`, same in `dist/graphql/core.mjs`) — with no expiration set, gRPC/GraphQL resolution auto-sets a `ValidDuring` expiration from the simulation's effects epoch, or from `client.core.getCurrentSystemState()` when the simulation reports none (`minEpoch` = that epoch, `maxEpoch` = epoch + 1, a random nonce, and the chain identifier from `client.core.getChainIdentifier()`; `dist/client/address-balance-transaction-expiration.mjs:3-18`, called at `dist/grpc/core.mjs:577`). Explicitly set expirations — including `{ None: true }` — are preserved, and kind-only resolution / backend gas selection paths (budget or payment unset) are unaffected. This behavior is active on this skill's tested pin (3.2.0); only ≤2.22.0 synthesizes no expiration. (Clients without their own resolver plugin fall back to `dist/client/core-resolver.mjs`, which is not what `SuiGrpcClient` / `SuiGraphQLClient` use.)

> **`Validity` expiration (new in `@mysten/sui` 2.28.0):** `TransactionExpiration` gains a fourth member next to `None` / `Epoch` / `ValidDuring` — the union is now `"Epoch" | "None" | "ValidDuring" | "Validity"` (`dist/transactions/Transaction.d.mts:113-136`). Shape (`dist/transactions/data/v2.d.mts:20-31`):
>
> ```
> Validity: {
>   allowedProposers: { epoch: string | number; proposers: number[] } | null;
>   minEpoch: string | number | null;
>   maxEpoch: string | number | null;
>   minTimestamp: string | number | null;
>   maxTimestamp: string | number | null;
>   chain: string;
>   nonce: number;
> }
> ```
>
> `setExpiration()` is **unchanged** — `dist/transactions/Transaction.d.mts:103` is still `setExpiration(expiration?: InferInput<typeof TransactionExpiration> | null): void`, so `Validity` goes through the existing entry point; there is no new method.
>
> **Accepted on mainnet from P137:** the `allowed_proposers` protocol flag was devnet-only at P136 and has been on for mainnet and testnet since P137 (`sui-protocol-config/src/lib.rs:4760` @ `mainnet-v1.80.1`); with it off, a `Validity` transaction is rejected at signing (`crates/sui-types/src/transaction.rs:3417-3427`). On mainnet/testnet before P137 it is still rejected (devnet/localnet/self-hosted chains already had it on at P136, `lib.rs:4736-4738`). Only set `allowedProposers` from a simulate result for the current epoch — a proposer set naming another epoch is ignored (`transaction.rs:3431-3432`).
>
> **Behavior change (security fix) — the deprecated v1 JSON format now carries `ValidDuring` / `Validity`.** Through **2.27.1 both directions collapsed them to `{ None: true }`** (`src/transactions/data/v1.ts:270-275` out, `:376-379` back in), so a `Transaction.serialize()` → `Transaction.from()` round-trip **silently dropped the expiration** and you could go on to sign bytes strictly *wider* than the expiration you set. 2.28.0 passes both variants through (`:92-95` out, `:110-111` back in). This matters most alongside the auto-set `ValidDuring` described in the note above — that expiration is exactly what a v1 round-trip used to lose.
>
> Only the **restore** side throws: `expirationFromV1` (`:116-118`) raises `Unknown transaction expiration in v1 transaction data: ...` on a variant it does not recognize. (The matching arm in `expirationToV1` sits behind `satisfies never` and is unreachable in practice.) Anything that rehydrates a transaction from v1 JSON must handle the throw.
>
> Related: the Protocol 136 (live on mainnet since P137) PTB `TxContext` restrictions surface as **`CommandArgumentError_CommandArgumentErrorKind.INVALID_TX_CONTEXT = 20`** (`dist/grpc/proto/sui/rpc/v2/execution_status.d.mts:714-721`). Two things to get right, both of which `tsc` rejects otherwise: it is **not** a member of the `ExecutionStatus` message, and it is **not** a named export of `@mysten/sui/grpc` — reach it through the `GrpcTypes` namespace (snippet below). See the sui-developer skill.

Reading the Protocol 136 `InvalidTxContext` code:

```ts
import { GrpcTypes } from '@mysten/sui/grpc';

const invalidTxContext = GrpcTypes.CommandArgumentError_CommandArgumentErrorKind.INVALID_TX_CONTEXT; // 20
```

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

### Address-balance withdrawals and allowances (verified on sui 3.2.0)

`tx.coin(options)` / `tx.balance(options)` take `BalanceOptions` (`dist/transactions/Transaction.d.mts:408,416`; type in `dist/transactions/intents/BalanceOptions.d.mts:5-24`): `balance: bigint | number | string`, `type?` (the coin type `T`, not `Balance<T>`; defaults to SUI), and **either** `useGasCoin?` **or** `allowance: string | AllowanceReference` (`{ objectId; funder?; app?: { type; permit } }`) — the two are mutually exclusive at the type level. With `allowance`, the spend comes only from the funder's address balance under that allowance and never falls back to sender funds.

`tx.withdrawal(options: WithdrawalOptions)` (`Transaction.d.mts:16-31,511`) adds a raw `FundsWithdrawal` input; `from` is `'sender'` (default), `'sponsor'`, or `'allowance'` (then `allowance` and `funder` are required). `BuildTransactionOptions.assumeSufficientAddressBalances?: boolean` (`dist/transactions/resolve.d.mts:16`, also accepted by `tx.getDigest`, `Transaction.d.mts:551`) is documented upstream (`resolve.d.mts:10`) as "Resolve `CoinWithBalance` intents from address balance without looking up balances or coins". Whether it also covers allowance-backed `tx.coin`/`tx.balance` intents is **unverified**: the flag is read only in `dist/transactions/intents/CoinWithBalance.mjs` and `resolve.mjs`, not in `AllowanceBalance.mjs`. Otherwise: if nothing else needs resolution, no `GasCoin` is used, and a `ValidDuring`/`Validity` expiration is already set, it also sets an unset gas payment to `[]` — execution fails if the balances aren't there.

> **Allowances are live on mainnet since P138.** `sui::allowance` needs the `enable_allowances` protocol flag: devnet/testnet from P137, every chain incl. mainnet from P138 (`crates/sui-protocol-config/src/lib.rs:5016-5018` @ `mainnet-v1.85.2`; the P137 arm at `:4998-5000` is still gated `chain != Mainnet`) — see the sui-developer skill. Creating or spending one on-chain was not exercised here. The `withdrawFrom` variant `SenderAllowance` (present since 2.31.0 per the `@mysten/sui` CHANGELOG) and `FrozenAddress` (`{ seizedFrom, seizeAuth }`, 3.2.0, coin-regulation seizure) widen the `$kind` union to `"Sender" | "Sponsor" | "SenderAllowance" | "FrozenAddress"` (`Transaction.d.mts:188-199`), so exhaustive `switch`/`never` checks over it stop compiling. It is not only a type change: **sui ≤3.1.x throws when decoding a `FrozenAddress` withdrawal** (BCS on 3.1.1: `TypeError: Unknown value 3 for enum WithdrawFrom`; 3.2.0 decodes it), so upgrade anything that reads arbitrary transactions. `tx.withdrawal()` has no frozen-address `from` option (`Transaction.d.mts:16-31`).

```typescript
import { Transaction } from '@mysten/sui/transactions';

const USDC = '0xUsdcPackage::usdc::USDC';
const ALLOWANCE_ID = '0xAllowanceId';
const FUNDER = '0xFunderAddress';

const tx = new Transaction();

// Two ALTERNATIVES for the same spend: use EITHER the high-level `tx.coin` below OR the low-level block after it, not both in one tx.

// High level: SDK adds the allowance, withdrawal and clock inputs plus the spend call.
// Passing `funder` skips the allowance lookup (wrong values then fail on-chain).
const coin = tx.coin({
  balance: 10_000_000n,
  type: USDC,
  allowance: { objectId: ALLOWANCE_ID, funder: FUNDER },
});
tx.transferObjects([coin], '0xRecipientAddress');

// Low level (alternative, do not combine with the high-level spend above): the same spend by hand (what the intent expands to).
const w = tx.withdrawal({ amount: 5_000_000n, type: USDC, from: 'allowance', allowance: ALLOWANCE_ID, funder: FUNDER });
const bal = tx.moveCall({
  target: '0x2::allowance::balance_spend',
  typeArguments: [USDC],
  arguments: [tx.object(ALLOWANCE_ID), w, tx.object.clock()],
});
tx.moveCall({ target: '0x2::balance::send_funds', typeArguments: [USDC], arguments: [bal, tx.pure.address('0xRecipientAddress')] }); // to recipient's address balance
```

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

For separate sign + execute, multi-sig, keypairs, offline building, client extensions, v1→v2 migration, and common mistakes, see:
- [references/advanced-patterns.md](references/advanced-patterns.md)
- [references/reference.md](references/reference.md) - Complete v1-to-v2 API mapping
- [references/examples.md](references/examples.md) - Advanced PTB examples and patterns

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

### gRPC transport, options and error codes (sui ≥2.29)

`@mysten/sui/grpc`'s `GrpcWebFetchTransport` is a **subclass** of the identically named transport from `@protobuf-ts/grpcweb-transport` (`dist/grpc/transport.d.mts`); through 2.28.0 it was a plain re-export of the upstream one. `SuiGrpcClient` builds one by default, so the fixes apply automatically; a transport you construct yourself by importing from `@protobuf-ts/grpcweb-transport` keeps the upstream behaviour.

Three things changed at 2.29.0:

- **Status messages are decoded.** Before, they arrived percent-encoded (`Object%20not%20found:%200x1`).
- **An aborted call takes its status from the reason** — `DEADLINE_EXCEEDED` for `AbortSignal.timeout`, the carried status for a reason that has one, `CANCELLED` for anything else. Upstream reports everything except a standard `AbortError` as `INTERNAL`.
- **`SuiGrpcClient` now forwards the rest of `GrpcWebOptions`** to the transport: `fetch`, `format`, `meta`, `timeout`, `interceptors`, `jsonOptions`, `binaryOptions`. ≤2.28.0 typed them (the options type already extended `GrpcWebOptions`) but the constructor only ever passed `baseUrl` and `fetchInit` — everything else was **accepted and silently ignored** (2.28.0 `dist/grpc/client.mjs:30-33` vs 2.29.0 `:30-31`). If you set `timeout` or `meta` on an older pin and wondered why nothing happened, this is why.

`@mysten/sui/grpc` also re-exports `RpcError` and the `GrpcStatusCode` enum, so calls can be narrowed without depending on `@protobuf-ts/*` directly. **`RpcError.code` is a `string`, not a number** — compare against the enum's *name*:

```typescript
import { GrpcStatusCode, RpcError, SuiGrpcClient } from '@mysten/sui/grpc';

const client = new SuiGrpcClient({
  network: 'testnet',
  baseUrl: 'https://fullnode.testnet.sui.io:443',
  timeout: 10_000, // forwarded to the transport from 2.29.0; ignored on ≤2.28.0
  meta: { 'x-request-id': 'req-1' },
});

try {
  await client.getChainIdentifier();
} catch (err) {
  if (err instanceof RpcError && err.code === GrpcStatusCode[GrpcStatusCode.DEADLINE_EXCEEDED]) {
    // AbortSignal.timeout now lands here instead of INTERNAL
  }
}
```

**sui 3.x transport changes** (`sui@3.2.0`):

- **Binary is the default wire format.** The SDK's `GrpcWebFetchTransport` now does `format: options.format ?? "binary"` (`dist/grpc/transport.mjs:98`; it was text before 3.0). Pass `format: 'text'` only if a proxy in front of the node cannot carry binary gRPC-web.
- **`baseUrl` is validated.** It must be an absolute `http(s)` URL or a path starting with `/`, otherwise the constructor throws (`dist/grpc/transport.mjs:95`, `dist/client/utils.mjs:500-504`). `SuiGraphQLClient` applies the same check to `url` and `subscriptionUrl` (`dist/graphql/client.mjs:46-47`).
- **Network failures are `UNAVAILABLE`**, not `INTERNAL`: a fetch `TypeError` is mapped by `toNetworkRpcError` (`dist/grpc/network-error.mjs:7-11`). Retry logic keyed on `INTERNAL` must also handle `UNAVAILABLE`.

```typescript
import { SuiGrpcClient } from '@mysten/sui/grpc';

const client = new SuiGrpcClient({
  network: 'testnet',
  baseUrl: 'https://fullnode.testnet.sui.io:443', // absolute http(s) or "/path"
  format: 'text', // opt out of the binary default (only for text-only proxies)
});
```

### gRPC service clients (lower-level)

For the lower-level service clients (`ledgerService`, `transactionExecutionService`,
`movePackageService`, etc.), see
[references/advanced-patterns.md](references/advanced-patterns.md#grpc-service-clients).

### Verifying signatures (`@mysten/sui/verify`, sui 3.x options)

Since sui 3.0 the `options` argument of `verifyTransactionSignature`, `isValidTransactionSignature`, `verifyPersonalMessageSignature` and `isValidPersonalMessageSignature` is **required** and is a `VerifyOptions` union: `{ client, address?, checkAddressAliases? }` (a node verifies and, when `address` is given, also accepts the account's current address aliases) or `{ offline: true, address? }` (local check; signer must be `address` itself, zkLogin signatures throw). `{ address }` alone no longer type-checks (`sui@3.2.0` `dist/verify/verify.d.mts:22-30,47,53,70,77`; without either option the helpers fall back to offline and log a warning, `:20`). Use `address`, not `publicKey.toSuiAddress()`, as the account identity: the returned key may belong to an alias.

```typescript
import { SuiGrpcClient } from '@mysten/sui/grpc';
import {
  isValidPersonalMessageSignature,
  isValidSignature,
  verifyTransactionSignature,
} from '@mysten/sui/verify';

// placeholders: take these from your app (signed bytes, base64 signature, claimed sender)
const txBytes = new Uint8Array();
const signature = '<base64 signature>';
const senderAddress = '0x...';

const client = new SuiGrpcClient({
  network: 'testnet',
  baseUrl: 'https://fullnode.testnet.sui.io:443',
});

// Node-backed (also checks address aliases): throws on invalid, returns the PublicKey
const pubkey = await verifyTransactionSignature(txBytes, signature, {
  client,
  address: senderAddress,
});

// Offline: no network, no alias check, no zkLogin
const publicKey = await verifyTransactionSignature(txBytes, signature, {
  offline: true,
  address: senderAddress,
});

// Boolean form: false for invalid / not authorized for `address`; network errors still throw
const ok = await isValidPersonalMessageSignature('hello', signature, {
  client,
  address: senderAddress,
});

// Local-only sibling keeps the old shape (no client option)
const okLocal = await isValidSignature(txBytes, signature, { address: senderAddress });
```

`client.verifySignature({ signature, address, personalMessage | transaction })` returns `{ valid, reason? }` without throwing on a bad signature (`dist/client/types.d.mts:958-969`, `dist/client/core.d.mts:58`).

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

### Related @mysten packages (niche / pre-1.0, not yet covered in depth)

- `@mysten/payment-kit` (`PaymentKitClient`, `paymentKit` client `$extend()` plugin, payment URIs), *experimental* — structured on-chain payment flows. Reach for it instead of hand-rolling coin transfers when you need payment-request semantics.
- `@mysten/pas` (`PASClient`) — Permissioned Assets Standard; regulated/compliance-gated asset transfers. Niche.

## See Also

- [ptbs-advanced.md](references/ptbs-advanced.md) — Read when building a sponsored transaction, reading pruned/archival history, or mapping a use-case to the right client API

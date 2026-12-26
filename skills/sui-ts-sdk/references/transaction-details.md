# Transaction details — cloning, serialization, `makeMoveVec`, gas configuration, address-balance withdrawals

Less common parts of transaction construction, moved out of [../SKILL.md](../SKILL.md). Targets `@mysten/sui` 3.2.0, like the skill.

## Cloning a transaction

```typescript
// @check:skip
// v1.0+
const newTx = Transaction.from(existingTx);

// wrong: old constructor-based cloning
const newTx = new TransactionBlock(existingTx);
```

## Serialization

```typescript
// @check:skip
// v1.0+ — async, runs serialization plugins
const json = await tx.toJSON();

// Deserialize
const restored = Transaction.from(json);

// deprecated
const bytes = tx.serialize();
```

## makeMoveVec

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

## Gas configuration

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

## Address-balance withdrawals and allowances (verified on sui 3.2.0)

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

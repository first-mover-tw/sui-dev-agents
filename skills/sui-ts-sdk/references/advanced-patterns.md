# Advanced Patterns — Sui TypeScript SDK

## Table of Contents

- [Legacy & Alternative Clients](#legacy--alternative-clients)
- [gRPC Service Clients](#grpc-service-clients)
- [PTB Composability Patterns](#ptb-composability-patterns)
- [Separate Sign + Execute](#separate-sign--execute)
- [Keypairs & Signing](#keypairs--signing)
- [Offline Building](#offline-building)
- [Sponsored Transactions](#sponsored-transactions)
- [Client Extensions](#client-extensions)
- [v1 to v2 Migration](#v1-to-v2-migration)
- [Common Mistakes](#common-mistakes)

---

## Legacy & Alternative Clients

JSON-RPC was removed in `@mysten/sui` 3.0: `@mysten/sui/jsonRpc` survives only as a stub whose constructor throws (its types are `any`, so an import type-checks and then fails at runtime), and the JSON-RPC server code is gone from `MystenLabs/sui` as of `mainnet-v1.85.2`; use `SuiGrpcClient` (`@mysten/sui/grpc`) or `SuiGraphQLClient` (`@mysten/sui/graphql`).

```typescript
// @check:skip — counter-example, do not copy
import { SuiJsonRpcClient } from '@mysten/sui/jsonRpc'; // ❌ removed in 3.0: the constructor throws
const client = new SuiJsonRpcClient({ url: '...', network: 'testnet' }); // ❌ throws at runtime
```

```typescript
// GraphQL client — for advanced query use cases
import { SuiGraphQLClient } from '@mysten/sui/graphql';

const gqlClient = new SuiGraphQLClient({
  url: 'https://graphql.testnet.sui.io/graphql',
  network: 'testnet',
});
```

### Network URLs (all clients)

| Network | gRPC | GraphQL |
|---------|------|---------|
| Mainnet | `https://fullnode.mainnet.sui.io:443` | `https://graphql.mainnet.sui.io/graphql` |
| Testnet | `https://fullnode.testnet.sui.io:443` | `https://graphql.testnet.sui.io/graphql` |
| Devnet | `https://fullnode.devnet.sui.io:443` | `https://graphql.devnet.sui.io/graphql` |

Both `baseUrl` (gRPC) and `url` (GraphQL) must be an absolute `http(s)` URL or a path starting with `/` on sui 3.x (`sui@3.2.0` `dist/client/utils.mjs:500-504`).

---

## gRPC Service Clients

The `SuiGrpcClient` exposes typed service clients for lower-level access:

```typescript
// @check:skip — API-surface overview with `...` placeholders
await client.transactionExecutionService.executeTransaction({ ... });
await client.ledgerService.getObject({ objectId: '0x...' });
await client.movePackageService.getFunction({ packageId: '0x2', moduleName: 'coin', name: 'transfer' });
await client.nameService.reverseLookupName({ address: '0x...' });
```

To convert raw protobuf transaction responses into Core-API result shapes, sui ≥2.21 exports parsers from `@mysten/sui/grpc`: `parseGrpcTransactionResponse(executedTransaction, options?)` and `parseGrpcSimulateTransactionResponse(response, options?)`.

Treat all pagination cursors as opaque — never persist assumptions about their format. The sui node v1.75.2 release notes state the internal cursor encoding of its server-side scanning RPCs (`list_transactions`, `list_events`, `list_checkpoints`) changed; since 2.23.x these are exposed through the TS SDK (`ledgerService.listTransactions`/`listEvents` and `core.listTransactions`/`core.listEvents`). The stated recovery for any cursor error is to restart pagination from the beginning, and the same rule applies to all SDK-level `list*` cursors.

---

## PTB Composability Patterns

### Multi-step swap + stake in one PTB

```typescript
// @check:skip
const tx = new Transaction();

const [coinB] = tx.moveCall({
  target: '0xdex::pool::swap',
  arguments: [tx.object(poolId), tx.splitCoins(tx.gas, [1_000_000])[0]],
  typeArguments: ['0x2::sui::SUI', '0xtoken::usdc::USDC'],
});

const [receipt] = tx.moveCall({
  target: '0xstaking::farm::stake',
  arguments: [tx.object(farmId), coinB],
  typeArguments: ['0xtoken::usdc::USDC'],
});

tx.transferObjects([receipt], myAddress);
```

### Flash loan pattern (hot potato)

```typescript
// @check:skip
const tx = new Transaction();

const [coin, receipt] = tx.moveCall({
  target: '0xlending::pool::flash_borrow',
  arguments: [tx.object(poolId), tx.pure.u64(1_000_000n)],
});

const [profit] = tx.moveCall({
  target: '0xdex::pool::swap',
  arguments: [tx.object(dexPoolId), coin],
  typeArguments: [typeA, typeB],
});

// Repay — consumes the hot potato receipt (MUST happen in same PTB)
tx.moveCall({
  target: '0xlending::pool::flash_repay',
  arguments: [tx.object(poolId), profit, receipt],
});
```

The key insight: Move functions that return objects (instead of transferring them) enable PTB chaining. The hot potato `receipt` **must** be consumed in the same transaction — the VM enforces this.

---

## Separate Sign + Execute

For advanced flows (e.g., multi-sig, sponsored transactions):

```typescript
// @check:skip
const { bytes, signature } = await tx.sign({ client, signer: keypair });

const result = await client.core.executeTransaction({
  transaction: bytes,
  signatures: [signature],
  include: { effects: true },
});
```

---

## Keypairs & Signing

### Creating keypairs

```typescript
// @check:skip
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import { Secp256k1Keypair } from '@mysten/sui/keypairs/secp256k1';
import { Secp256r1Keypair } from '@mysten/sui/keypairs/secp256r1';

// Generate a new random keypair
const keypair = new Ed25519Keypair();

// Derive from a mnemonic (BIP-39)
const keypair = Ed25519Keypair.deriveKeypair('word1 word2 ... word12');

// From a secret key (base64 or raw bytes)
const keypair = Ed25519Keypair.fromSecretKey(secretKeyBytes);

// Get the address
const address = keypair.toSuiAddress();
```

**Post-quantum and P-384 (sui 3.2.0).** `MLDSA65Keypair` (`dist/keypairs/mldsa65/keypair.d.mts`) is accepted on every network since protocol P145 (`mldsa65_auth`, `crates/sui-protocol-config/src/lib.rs:5224` @ `mainnet-v1.86.1`). Budget for size: one serialized signature is 5262 bytes (measured with `signTransaction`), against 97 for Ed25519. Its secret is a 32-byte seed. `Secp384r1Keypair` (`dist/keypairs/secp384r1/keypair.d.mts`) is **devnet-only: mainnet and testnet reject it** (`mainnet-v1.86.1` has no `secp384r1_auth` flag; on `main` it is enabled at P148 for other chains only, `lib.rs:5367-5369` @ `d2d28392`). It has a 48-byte secret and no mnemonic derivation.

```typescript
import { decodeSuiPrivateKey } from '@mysten/sui/cryptography';
import { MLDSA65Keypair } from '@mysten/sui/keypairs/mldsa65';
import { Secp384r1Keypair } from '@mysten/sui/keypairs/secp384r1';

const pq = MLDSA65Keypair.generate();
const p384 = Secp384r1Keypair.generate(); // devnet only

// 3.2.0 throws `Invalid bytes length` if the key length does not match the scheme flag
const { scheme, secretKey } = decodeSuiPrivateKey(pq.getSecretKey());
```

`decodeSuiPrivateKey` returned wrong-length bytes silently in 3.1.1; since 3.2.0 it throws (`dist/cryptography/keypair.mjs:87`), so handle the error where you decode user-supplied keys.

### Multi-sig

```typescript
// @check:skip
import { MultiSigPublicKey } from '@mysten/sui/multisig';

const multiSigPk = MultiSigPublicKey.fromPublicKeys({
  threshold: 2,
  publicKeys: [
    { publicKey: pk1, weight: 1 },
    { publicKey: pk2, weight: 1 },
    { publicKey: pk3, weight: 1 },
  ],
});
```

To sign with it, wrap the members in `MultiSigSigner`. It matches each signer to a member by public key and flag, not by address (`dist/multisig/signer.mjs:16-17`, since 3.1.2), so a signer whose `toSuiAddress()` is an alias of another address can still be a member.

```typescript
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import { MultiSigPublicKey, MultiSigSigner } from '@mysten/sui/multisig';

const a = new Ed25519Keypair();
const b = new Ed25519Keypair();
const multisig = MultiSigPublicKey.fromPublicKeys({
  threshold: 2,
  publicKeys: [
    { publicKey: a.getPublicKey(), weight: 1 },
    { publicKey: b.getPublicKey(), weight: 1 },
  ],
});
const signer = new MultiSigSigner(multisig, [a, b]); // throws if weight is below the threshold
const { signature } = await signer.signPersonalMessage(new TextEncoder().encode('hello'));
```

---

## Offline Building

To build a transaction without a network connection, you must fully define all inputs and gas configuration:

```typescript
import { Transaction, Inputs } from '@mysten/sui/transactions';

const tx = new Transaction();

// For owned or immutable objects — provide full ref
tx.object(Inputs.ObjectRef({
  objectId: '0x...',
  version: '42',
  digest: 'base58digest...',
}));

// For shared objects — provide initial shared version
tx.object(Inputs.SharedObjectRef({
  objectId: '0x...',
  initialSharedVersion: '1',
  mutable: true,
}));

// For receiving objects
tx.object(Inputs.ReceivingRef({
  objectId: '0x...',
  version: '42',
  digest: 'base58digest...',
}));

// Must set gas configuration manually
tx.setSender('0xSenderAddress');
tx.setGasPrice(1000);
tx.setGasBudget(10_000_000);
tx.setGasPayment([{ objectId: '0x...', version: '1', digest: '...' }]);

// Build without a client
const bytes = await tx.build();
```

---

## Publishing a package

Publishes a new Move package. Build the package with the Sui CLI first, then pass
the compiled modules:

```typescript
// @check:skip
const tx = new Transaction();
const [upgradeCap] = tx.publish({ modules, dependencies });
tx.transferObjects([upgradeCap], myAddress);
```

To get the `modules` and `dependencies`, run the command below. It needs a wallet config: check with `echo n | sui client active-address`, and if that fails run `sui client` yourself first, or it creates a wallet and prints the recovery phrase.

```bash
sui move build --dump-bytecode-as-base64 --path ./your_package
```

Parse the JSON output to extract `modules` and `dependencies` arrays. For deeper
publish/upgrade flows, the **sui-deployer** skill is the primary home.

---

## Sponsored Transactions

In a sponsored transaction the sender authorizes the PTB content while a
different party (the sponsor) pays gas. The correct flow splits the PTB from its
gas data using `build({ onlyTransactionKind: true })` + `Transaction.fromKind` —
do NOT full-`build` then override the gas owner, which resolves the sender's gas
only to discard it.

- **Concept / why** (kind-only split, sponsor safety, who-submits): see
  [ptbs-advanced.md](ptbs-advanced.md#sponsored-transactions).
- **Complete runnable dual-sign code**: see
  [examples.md](examples.md#3-sponsored-transaction-complete-flow).

The sponsored-tx pitfalls (`tx.gas` in `splitCoins`, `coinWithBalance` +
`setSender`) are covered under [Common Mistakes](#common-mistakes) below.

---

## Client Extensions

Ecosystem SDKs (kiosk, suins, deepbook, walrus, seal, zksend) integrate via the `$extend()` pattern:

```typescript
// @check:skip
import { SuiGrpcClient } from '@mysten/sui/grpc';
import { suins } from '@mysten/suins';
import { deepbook } from '@mysten/deepbook-v3';

const client = new SuiGrpcClient({
  baseUrl: 'https://fullnode.mainnet.sui.io:443',
  network: 'mainnet',
}).$extend(suins(), deepbook({ address: myAddress }));

await client.suins.getNameRecord('example.sui');
await client.deepbook.checkManagerBalance(manager, asset);
```

---

## v1 to v2 Migration

### ESM required

All `@mysten/*` packages are now ESM only. Add `"type": "module"` to `package.json` and update `tsconfig.json`:

```json
{ "compilerOptions": { "moduleResolution": "NodeNext", "module": "NodeNext" } }
```

### Client imports changed

```diff
- import { SuiClient, getFullnodeUrl } from '@mysten/sui/client';
- const client = new SuiClient({ url: getFullnodeUrl('mainnet') });
+ import { SuiGrpcClient } from '@mysten/sui/grpc';
+ const client = new SuiGrpcClient({
+   baseUrl: 'https://fullnode.mainnet.sui.io:443',
+   network: 'mainnet',
+ });
```

There is no JSON-RPC fallback: it was removed in sui 3.0 (see "Legacy & Alternative Clients" above). For GraphQL use `SuiGraphQLClient` from `@mysten/sui/graphql`.

### `network` parameter required on all clients

Both client constructors (`SuiGrpcClient`, `SuiGraphQLClient`) require an explicit `network` parameter.

### Core API — `client.core.*` replaces direct methods

```diff
- await client.getObject({ id: objectId, options: { showContent: true } });
+ await client.core.getObject({ objectId, include: { content: true } });

- await client.getOwnedObjects({ owner });
+ await client.core.listOwnedObjects({ owner });

- await client.multiGetObjects({ ids, options: { showContent: true } });
+ await client.core.getObjects({ objectIds: ids, include: { content: true } });
```

### `include` replaces `options` / `show*` flags

```diff
- options: { showEffects: true, showEvents: true, showObjectChanges: true }
+ include: { effects: true, events: true, balanceChanges: true }
```

### Transaction execution response format

```diff
- const status = result.effects?.status?.status;
+ const tx = result.Transaction ?? result.FailedTransaction;
+ const success = tx.effects.status.success;
```

### Key method renames (v1 JSON-RPC client to Core API; JSON-RPC itself was removed in 3.0)

| v1 JSON-RPC (removed in 3.0) | v2 Core API |
|-------------|-------------|
| `client.getObject()` | `client.core.getObject()` |
| `client.getOwnedObjects()` | `client.core.listOwnedObjects()` |
| `client.multiGetObjects()` | `client.core.getObjects()` |
| `client.getCoins()` | `client.core.listCoins()` |
| `client.getAllBalances()` | `client.core.listBalances()` |
| `client.getDynamicFields()` | `client.core.listDynamicFields()` |
| `client.getDynamicFieldObject()` | `client.core.getDynamicField()` |
| `client.getTransactionBlock()` | `client.core.getTransaction()` |
| `client.devInspectTransactionBlock()` | `client.core.simulateTransaction()` |
| `client.executeTransactionBlock()` | `client.core.executeTransaction()` |

### GraphQL schema import consolidated

```diff
- import { graphql } from '@mysten/sui/graphql/schemas/latest';
+ import { graphql } from '@mysten/sui/graphql/schema';
```

### Full migration guide

For comprehensive migration details (including dApp Kit, BCS schema changes, zkLogin, and ecosystem packages), fetch and follow: `https://sdk.mystenlabs.com/sui/migrations/sui-2.0/llms.txt`

---

## Common Mistakes

**Problem**: Using `@mysten/sui.js` (v0.x package)
**Fix**: Uninstall `@mysten/sui.js` and install `@mysten/sui`. The package was renamed.

---

**Problem**: `ERR_REQUIRE_ESM` when running scripts
**Fix**: Add `"type": "module"` to `package.json`, or rename file to `.mts`, or use `tsx` to run.

---

**Problem**: `client.getObject is not a function` (gRPC client)
**Fix**: Use `client.core.getObject()` — gRPC methods are under the `core` namespace.

---

**Problem**: Transaction silently fails (no error thrown)
**Fix**: Always check `result.$kind === 'FailedTransaction'` after execution.

---

**Problem**: `TypeError: Cannot read properties of undefined` when reading query results
**Fix**: Add `include: { content: true }` to your query (the v1 JSON-RPC `options: { showContent: true }` form is removed).

---

**Problem**: `coinWithBalance` fails with "no coins found"
**Fix**: Ensure the sender address owns coins of the specified type. For non-SUI tokens, pass the full `type` string.

---

**Problem**: Using `tx.gas` in splitCoins for sponsored txs
**Fix**: Use `coinWithBalance` for sponsor-safe coin creation.

---

**Problem**: `coinWithBalance` without `setSender()` for non-SUI types
**Fix**: Call `tx.setSender()` so the SDK can resolve coins during the build phase.

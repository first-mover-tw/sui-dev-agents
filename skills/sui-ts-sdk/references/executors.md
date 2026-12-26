# Transaction executors — many transactions from one signer

`SerialTransactionExecutor` and `ParallelTransactionExecutor` are exported from `@mysten/sui/transactions`. Checked against `@mysten/sui` 3.2.0: `dist/transactions/index.d.mts:12-13,19` (exports), `dist/transactions/executor/serial.d.mts` and `parallel.d.mts` (options and methods), `serial.mjs` / `parallel.mjs` (defaults and error handling), and the package's own `docs/executors.md`. No transaction was sent through an executor here.

## When to use one

One address sends many transactions: a backend job, a bot, an airdrop. Signing and executing them one by one means re-querying gas coins and waiting for the node to index each transaction before the next. An executor caches the versions of the objects its transactions use or create and manages the gas coin itself, so the next transaction can be built from the previous one's effects.

It does not help when the transactions come from different signers, and it is the wrong tool for a browser wallet flow (the wallet signs there).

## `SerialTransactionExecutor`

Runs transactions one after another through an internal queue, so calls do not have to be awaited before the next one is made.

```typescript
import { SuiGrpcClient } from '@mysten/sui/grpc';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import { SerialTransactionExecutor, Transaction } from '@mysten/sui/transactions';

const client = new SuiGrpcClient({
  network: 'testnet',
  baseUrl: 'https://fullnode.testnet.sui.io:443',
});
const keypair = new Ed25519Keypair(); // placeholder: load your own key

const executor = new SerialTransactionExecutor({ client, signer: keypair });

const recipients = ['0xRecipientA', '0xRecipientB'];

const results = await Promise.all(
  recipients.map((recipient) => {
    const tx = new Transaction();
    const [coin] = tx.splitCoins(tx.gas, [1_000_000]);
    tx.transferObjects([coin], recipient);
    return executor.executeTransaction(tx);
  }),
);

for (const result of results) {
  if (result.$kind === 'FailedTransaction') {
    throw new Error(`Transaction failed: ${result.FailedTransaction.status.error?.message}`);
  }
  console.log(result.Transaction.digest);
}
```

- **Options** (`serial.d.mts`): `client` (any client with the core API; `SuiGrpcClient` is the usual one), `signer`, `defaultGasBudget?: bigint` (used when the transaction sets none; default `50_000_000n`, `serial.mjs:17`), `gasMode?: 'coins' | 'addressBalance'` (default `'coins'`), and the object-cache options `cache?` / `onEffects?`.
- **Gas in `'coins'` mode:** the gas coin from the previous transaction's effects is reused as the payment of the next one (`serial.mjs:33-34,50-51`). Upstream documents that the first transaction selects all of the sender's SUI coins, leaving one coin that pays for the rest. In `'addressBalance'` mode the gas payment is left empty and gas comes from the sender's address balance (`serial.mjs:46-47`).
- **`executeTransaction(transaction, include?, additionalSignatures?)`** takes a `Transaction` or already-built bytes (`Uint8Array`) and returns the same `TransactionResult` as the client, with `effects` always included. Check `$kind` as usual.
- **On an execution error the cache is reset and the error rethrown** (`serial.mjs:104-106`). Upstream's advice: a failure caused by a stale cache usually succeeds when the transaction is sent once more.
- Other methods: `buildTransaction(tx)` (bytes built against the cache), `applyEffects(effects)` (updates the cache and the remembered gas coin from a transaction's effects), `resetCache()`, `waitForLastTransaction()`.

## `ParallelTransactionExecutor`

Upstream marks it **experimental**. It keeps a pool of gas coins so several transactions run at once, refills the pool with extra transactions when it runs low, and schedules transactions that use the same object ids so they do not conflict.

```typescript
import { SuiGrpcClient } from '@mysten/sui/grpc';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import { ParallelTransactionExecutor, Transaction } from '@mysten/sui/transactions';

const client = new SuiGrpcClient({
  network: 'testnet',
  baseUrl: 'https://fullnode.testnet.sui.io:443',
});
const keypair = new Ed25519Keypair(); // placeholder: load your own key

const executor = new ParallelTransactionExecutor({
  client,
  signer: keypair,
  maxPoolSize: 10, // at most 10 transactions in flight, and at most 10 gas coins
});

const tx = new Transaction();
tx.moveCall({ target: '0xpkg::counter::increment', arguments: [tx.object('0xCounterId')] });

const result = await executor.executeTransaction(tx);
if (result.$kind === 'FailedTransaction') {
  throw new Error(`Transaction failed: ${result.FailedTransaction.status.error?.message}`);
}
```

- **Options** (`parallel.d.mts`; defaults at `parallel.mjs:10-13,52-53`): `client`, `signer`, `maxPoolSize` (default 50: the most transactions in flight and the most gas coins kept), `defaultGasBudget` (defaults to `minimumCoinBalance`), `gasMode`. Only in `'coins'` mode: `coinBatchSize` (coins created per refill, default 20), `initialCoinBalance` (balance of each new pool coin, default `200_000_000n` MIST), `minimumCoinBalance` (a gas coin below this is not reused, default `50_000_000n`), `sourceCoins` (coin ids that fund the pool; all of the signer's SUI coins by default). With `gasMode: 'addressBalance'` those four are not accepted.
- With the defaults one refill creates up to 20 coins of 0.2 SUI each, so the signer needs that much SUI on top of what the transactions themselves spend. Lower `coinBatchSize`, `initialCoinBalance` or `maxPoolSize` for a small wallet.
- **`executeTransaction` takes a `Transaction` only**, not built bytes.
- **Do not send other transactions from the same signer while it is in use** (another client call, a wallet, a second executor on the same `sourceCoins`): they can consume or merge the pool's gas coins, which makes transactions fail and, per upstream, can leave the coins locked for the rest of the epoch.

## Building transactions for an executor

- Pass object ids, not full references: `tx.object(id)` rather than `tx.objectRef({ objectId, version, digest })`, so the executor can fill in the version and digest from its cache.
- Intents and plugins that resolve their own object references are not covered by the cache. Upstream describes `coinWithBalance` as partially supported: it works when every coin type is SUI or the required balance is available as an address balance rather than coin objects.
- A transaction the signer sends outside the executor can make the executor's next transaction fail on a stale object version. Per upstream the executor then drops the cached versions of the objects that transaction used, so sending it once more usually succeeds; `resetCache()` clears the whole cache.

## See also

- The official `MystenLabs/skills` reference for the same classes: `sui-ts-sdk-backend/executors.md`.
- Sponsored transactions: [ptbs-advanced.md](ptbs-advanced.md).

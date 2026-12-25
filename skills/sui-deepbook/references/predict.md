# DeepBook V3 — Predict (prediction markets)

> Part of the **sui-deepbook** skill. Predict is a *separate* Move package — NOT the CLOB.
> No Pool / BalanceManager / order book. Read this when the task involves prediction
> markets, expiry/strike binaries, the PLP vault, the Propbook oracles, or the Predict read APIs.

> Re-verified 2026-12-25 against the shipped `@mysten/deepbook-v3@3.5.0` `/predict` surface
> (`dist/**/*.d.mts`, `dist/deployments/*.mjs`, `PREDICT.md`), `MystenLabs/deepbookv3` Move source at the
> deployed tags `predict-v6.0.0` / `predict-orders-v3.0.0` / `sessions-v5.0.0`, and read-only GraphQL
> reads of both networks. Lines marked with one of those tags were read there; unmarked
> `packages/<pkg>/sources/…` lines are at `v9.0.0` (`8a46552d`, 2026-10-28), except the sections listed
> below and lines marked `@ 4d752fb8` or `@main`, and the deployed Predict / orders source has moved past them (treat as approximate).
>
> **Staleness warning for older notes.** `4d752fb8` is still the `sourceCommit` the SDK records for
> `deepbook-predict-testnet` (unchanged from 2.6.4 to 3.5.0), but it is a deployment-branch commit
> (not an ancestor of `v9.0.0`; merge-base `5f21dea8`) that predates delayed execution. Sections of
> this file not re-read at `v9.0.0` (Object model, Oracles, Strikes, PLP) still cite lines at
> `4d752fb8`, as do the "Market lifecycle" diagram, the flush section and "Errors" (e.g. at `v9.0.0` `finish_flush` is `plp.move:501`, `rebalance_expiry_cash` `:626`, `start_pool_valuation` `:282`, `cancel_supply_request` / `cancel_withdraw_request` `:880` / `:918`); treat unmarked line numbers there as approximate.
>
> **Version scales.** "v4 / v5" in this file means Predict's compiled `current_version!()` (`packages/predict/sources/constants.move:11` = 6 at `predict-v6.0.0`; the SDK config records `predictCurrentVersion` 6n on both networks): delayed execution arrives at 4, `redeem_settled*` retire at 5. `Published.toml` package versions are a different scale (mainnet 6, testnet 11); testnet's delayed-execution types were defined by testnet package v5, mainnet's by package v4 (shipped `PREDICT.md`, "Networks & deployments"). **The immediate trading flow
> (`load_live_pricer` → `mint_exact_*` → `redeem_live`) is retired from code `current_version` 4**: see "Trading:
> queued orders".
>
> **This replaced an earlier design wholesale.** If you have seen `Predict` (a single shared root),
> `PredictManager`, `OracleSVI`, `vault::supply/withdraw` or `Coin<PLP>` in older notes, those types
> **do not exist** here. Mapping table at the end.

Expiry-based prediction markets. **It is NOT the CLOB** — no `Pool`, no `BalanceManager`, no order
book, no maker/taker. Every trade is priced against a shared LP vault (the protocol is your
counterparty) off a Block Scholes SVI surface. Reaching for `placeLimitOrder` / `TradeProof` means
you are in the wrong mental model.

**Two deployments are recorded** in `@mysten/deepbook-v3@3.5.0`: `deepbook-predict-testnet` and
`deepbook-predict-mainnet` (`dist/deployments/{testnet,mainnet}.mjs:3-8`); `getDeployment` /
`getConfig` / `getUnits` resolve both and throw on any other network
(`dist/deployments/index.mjs:14-18`). Both run the **delayed-execution line** at code version 6, which
adds per-underlying fee schedules. Read on chain 2026-12-25, and each the latest version of its
package: mainnet Predict v6, `predict_orders` v3, Sessions v5; testnet Predict v11, `predict_orders`
v6, Sessions v10. `version_watermark` was 6 (`ProtocolConfig`), 3 (`OrderDesk`) and 5
(`SessionsConfig`) on both, with `trading_paused: false` and `frozen: false`. Mainnet was initially
deployed from a different commit (`7b169bde`, `dist/deployments/mainnet.mjs:7`) than testnet.

**SDK floor: testnet ≥ 3.2.0, mainnet ≥ 3.4.0 (use 3.5.0). 3.1.2 and earlier, including all of 2.x,
are retired on both networks.** `chk_version` aborts `EPackageVersionDisabled` below the watermark
(`packages/predict/sources/config/protocol_config.move:1117-1119` @ `predict-v6.0.0`), and 3.1.2
targets older packages (the ids the assertion below rejects). `read.executionMode()`, run
2026-12-25: 3.1.2 `retired` on both; 3.2.0 and 3.3.0 `delayed` on testnet, `retired` on mainnet;
3.4.0 and 3.5.0 `delayed` on both. This rests on the chain watermark, the source gate and the SDK's
own answer; no transaction was sent to observe the abort.

**The previous testnet deployment (`predict-testnet-8-21`, SDK ≤ 2.1.4) is gone from the SDK.**
2.2.0 moved testnet to a *separate* deployment named `deepbook-predict-testnet`, not an upgrade —
old accounts, positions and markets are not visible to it (CHANGELOG 2.2.0). **Then 2.5.0 redeployed
again under the same name**: 2.4.2 records `deepbook-predict-testnet` @ sourceCommit `a928bd2d`,
`packages.predict 0x25d075d2…`; 2.5.0 records the same name @ `4d752fb8`, `0x59d71119…`
(CHANGELOG 2.5.0: "Both networks were redeployed, so every Predict package and object id moved").
If you pinned SDK 2.2–2.4, your `deepbook-predict-testnet` ids are dead. Do not carry any id over.

## Use the SDK, and assert the deployment

`@mysten/deepbook-v3/predict` ships a `PredictClient` class, but the idiom is to install it as a **client extension** rather than construct it yourself (`predict()` returns a `{ name, register }` registrar whose `register` constructs the client):

```typescript
import { SuiGrpcClient } from '@mysten/sui/grpc';
import { getConfig, predict } from '@mysten/deepbook-v3/predict';

// The Move-call target (`packages.predict`) of each recorded deployment in
// @mysten/deepbook-v3@3.5.0 (dist/deployments/*.mjs). Update this table when you upgrade the SDK.
const EXPECTED_PREDICT_PACKAGE = {
  testnet: '0xa875282fb67b3e120e664328b8eefd35c898b79a41dc0261b1fba869c1081a2e',
  mainnet: '0x28d67af320c2d0a31463518780be98e65e734e280492054286ef9075aef6aebb',
} as const;

function assertPredictDeployment(network: 'testnet' | 'mainnet') {
  const actual = getConfig(network).packages.predict;
  if (actual !== EXPECTED_PREDICT_PACKAGE[network]) {
    throw new Error(`Predict ${network}: SDK targets ${actual}, expected ${EXPECTED_PREDICT_PACKAGE[network]}`);
  }
}
assertPredictDeployment('testnet');

const client = new SuiGrpcClient({
  network: 'testnet',
  baseUrl: 'https://fullnode.testnet.sui.io:443',
}).$extend(predict({ network: 'testnet' }));

const markets = await client.predict.read.markets();
```

Three namespaces: `client.predict.tx` (transaction builders), `.read` (state + pricing + quotes),
`.decode` (execution-result parsers). **Assert the Predict package id at startup, not the deployment
name or `sourceCommit`.** This catches SDK drift in `packages.predict` only: not `predictOrders` or
sessions, and not on-chain retirement (a pinned SDK keeps passing after a watermark bump). For Predict
retirement check `(await client.predict.read.executionMode()) === 'delayed'`. `getDeployment(network)` returns only `{ deployment, network, chainId,
sourceCommit }` labels (`dist/deployments/index.d.mts`); the ids live in `getConfig(network)`.
Name + `sourceCommit` is not enough because **both are identical in 2.6.4, 3.1.2 and 3.5.0**
(`deepbook-predict-testnet` / `4d752fb8`, `deepbook-predict-mainnet` / `7b169bde`) while the
Move-call target moved. Checked 2026-12-25 by installing both tarballs: the id assertion above passes
on 3.5.0 and throws on 3.1.2. The constants are 3.5.0's: testnet ids match from SDK 3.2.0, mainnet
ids from 3.4.0, so checking both networks needs ≥ 3.4.0. (A package *upgrade* keeps `sourceCommit`, since it
records the initial deployment, so the label cannot see upgrades at all.)

### Deployment ids (`@mysten/deepbook-v3@3.5.0`)

Copied from `dist/deployments/{testnet,mainnet}.mjs` (`TESTNET_PREDICT` / `MAINNET_PREDICT`, lines
45-78 of each; the Sessions rows are line 23). Never hand-copy these into an app: read them from `getConfig(network)`. Re-diff on
every SDK bump.

| Field | Testnet | Mainnet |
|---|---|---|
| `packages.predict` (Move-call target) | `0xa875282fb67b3e120e664328b8eefd35c898b79a41dc0261b1fba869c1081a2e` | `0x28d67af320c2d0a31463518780be98e65e734e280492054286ef9075aef6aebb` |
| `packages.predictV1` (original id: types, events, `coinTypes.plp`) | `0x59d71119e990573a738dd3ff9c4c7d28d6893af69c87c1a7f3a2e90e280ce2f4` | `0x89aea622e7bb3bdd598bde87dde40ee31c9eed4971b9546e23ec83de3c48bbba` |
| `packages.predictOrders` (queue call target) | `0xd89945c980a32fd028f5b33d7c602aa494ddb495afe9c1c237621ab052fe813f` | `0x5fffcc1e52ebd237e304250783b3ce03a20ffa909002fcc147ad50ec054bcd15` |
| `packages.predictOrdersV1` (original id: `MarketQueue`, `OrderDesk`, queue events) | `0xd723ddef890bff70bd492cd384c913b5e7daeb6e8900cb3a5606546ac4f3907f` | `0x7cd41de311f8f3efb2c239b38773a4010fce3bef0120cd55f479843077c98903` |
| `packages.predictMath` | `0x2039bac8c1ec51ce3d7cb366ec36b45fdbbafe1aa2aaea0ed9bef52db40e1562` | `0x2919b07ab2b995075cf2d0f9a72aeeb2d45636d3ba2a87dda35ac6b26f124c8e` |
| `packages.propbook` (original id; latest on chain is v3 testnet, v2 mainnet) | `0xa83f9d7651de09672a40cea371c387bf954e0f3092947670d71428d4fbc9edd9` | `0xa6c8f32015b5b41d34ee09995a2e9d7a21cdecf0e1910a50b264fd252cd33831` |
| `packages.account` (original) | `0x1e57d6554b99e4ca68330322c3e5c409ba1b681642726b603bf1be92c1840ca9` | `0x4e1dd01465713c9d832313fed5f45c222a4d5c62a533d6da96764c8b2a245d58` |
| `packages.accountLatest` | `0x4401eae9984271faf178b6a43c0f2f144b6274b6406aab09bf9db0b3c2b441a1` | `0x3dbf966f4d02a3ae4b996f5d2e81603164b598f9ff5db2bd8a2bf03ffebb4316` |
| `objects.registry` | `0x85cfaa857f9dfca75f6ba624eead063c4a1bc9b701201b8f21e1f9c15833ccc4` | `0x94327dbc256a2cfabd164c2bf4b3fe033bfaa4771f7a6f716954e07cb1b4beba` |
| `objects.protocolConfig` | `0x422a45c31128e69d0310ab3bed28bd14f730acf9f5681f70936d20c60d26bfb0` | `0x5fa6efbe7691809565a660adde23f0c184ca1d19cefafa4e1c88d655fe279580` |
| `objects.poolVault` | `0x6fd178a49848387d60ccfd3e53bf06969929970246a3a7983ae5bb2a5ed52ee3` | `0x4d227a1baf8cfcaf6e652a9182d0e63f85f9ce82cd542fdf3356bb3581be3b99` |
| `objects.oracleRegistry` | `0xf4ad65184b2e4e9d8e50d44b02a76c64e9607f63e3dbc362e110c99e20a17161` | `0x5d62c0d9be43efa769a708ade53fbe5bea98c15c865b64ca7c498c87b045a698` |
| `objects.accountRegistry` | `0x511e11f7f5d5c1043d795180657603d59e06e90fbfcafd3f90c67ff0836bbd0c` | `0x8c52c6f5b2374e33f4a726d9c32337b1aee3a71410d41c18faa91d938d66e4bc` |
| `quoteCoinType` | `0xc028557a1ed49e42ed091e115aedefd70a442b184c18fbec5c48d5b6c0b8c184::usdc::USDC` | `0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC` |
| `oracle.pythLazerState` | `0xe2b9096a5ea341a9f1eef126b2203727e29e73fdb0641ade2e1e32942f97e4d8` | `0xd0db9c1e9212a98120384bf78d8b8c985d87b9ee6921dffcf9d1394062911573` |
| `sessionsPackageId` (`/sessions`, Move-call target) | `0x73dabcef829b067b3095b2e91250d42948b67440dfb53eeda9e31ecb9c6a9c9c` | `0x10730ed787e45d64328f2e6db74571315dc4dd5769347ef96965b6badebf298d` |

Recorded in the config layer rather than `dist/deployments/*` (`dist/predict/config/{testnet,mainnet}.mjs`):
`packages.predictDelayedExecution` (testnet `0x0654ecbed7c0f2645d9de7cb6cf08e65c2ee05cdbb39a415f17a6bd1cd92e267`,
mainnet `0x98235c5842831c9b5f51dc637cf34c91db2aca5510802eb6ebfec63f5b71a7bb`: the defining id of the
types Predict v4 added), `packages.predictUnderlyingFees` (defines `UnderlyingFeesUpdated`; today equal to `packages.predict`), `objects.orderDesk` (testnet `0x160fc026c4143f3dec36acfc6556379d54661d37fe28ad837b6a85e42aeddfea`,
mainnet `0x87b0a87262aacf58eaff567eed2fb7cb0f9cbc1f5ce33ef79216cd26d13a1b5b`), `objects.queueRegistry`
(testnet `0xe9d75ed05b089d52a660a94b94963cdc89aeb7f3c75b57f76771454c81faae1f`, mainnet
`0x8d4f0c671862f065ac7f2c2cb24abc47cf75ed8fc8e5e52c1d4bdfa53eee164f`), and
`predictCurrentVersion` / `predictOrdersCurrentVersion` = `6n` / `3n` on both (compiled
`current_version` constants, not on-chain package numbers). Both networks record `BTC`
(`propbookUnderlyingId` 1) and `ETH` (2); mainnet ETH arrived in 3.5.0.

`predict` vs `predictV1`: **Move calls target the latest package id; struct types, event types,
dynamic-field keys and `coinTypes.plp` use the original id.** The same split applies to `predictOrders`
/ `predictOrdersV1` and to `account` / `accountLatest` (a PTB cannot call an older package than another
package in it links, so account calls in a Predict PTB target `accountLatest`). `toGeneratedConfig(cfg)`
maps them to `predictPackageId` / `predictPackageIdV1` (`dist/predict/config/generated.mjs:6-7`);
`predictV1` is optional in `PredictConfig` and falls back to `packages.predict`, which is only
correct for a custom deployment that has never been upgraded.

## Object model

| Type | Kind | Role | Source |
|---|---|---|---|
| `Registry` | shared | Config root: embeds `MarketManager`, the `PauseCap` / `MarketLifecycleCap` / `PoolValuationCap` allowlists, market creation | `registry/registry.move:35` |
| `ProtocolConfig` | shared | Global policy: fees, oracle freshness, `no_trade_window_ms`, `version_watermark`, `trading_paused`, `frozen`, valuation / snapshot flags | `config/protocol_config.move:35` |
| `PoolVault` | shared | The single LP pool: idle USDC, reserves, `LpBook<PLP>` request queues, one `Ledger` holding a row per expiry, and the in-flight `PoolValuation` | `plp/plp.move:87` |
| **`ExpiryMarket`** | **shared, one per expiry** | **The market root.** Embeds `ExpiryCash`, `StrikeExposure`, `EwmaState` (seeded at creation, surcharge retired), `mint_paused`, a fee-incentive balance | `expiry_market.move:54` |
| `ExpiryCash` | embedded (`store`) | That expiry's USDC cash balance + an inventory-impact reserve counter. Arithmetic only, no policy | `expiry_cash.move:18` |
| `StrikeExposure` | embedded | `tick_size` / `admission_tick_size` / `reference_tick` / settlement price / payout tree | `strike_exposure/strike_exposure.move:34` |
| `AccountWrapper` / `Account` | shared / embedded | **Your custody lives here**, in the shared `account` package — not in a Predict-owned object | `account/account.move:39` / `:45` |
| `PredictData` / `Position` | app-data slot on `Account` | Predict's `Table<PositionKey, Position>` hangs off the `Account` under the `PredictApp` witness. **Only positions minted by the retired immediate path live here**; a queued fill is an Open record in the market's `MarketQueue`, not a `Position` | `predict_account.move:46`, `:35` |
| `OrderDesk` / `QueueRegistry` / `MarketQueue` | shared, **in the `deepbook_predict_orders` package** | The order-flow companion: the desk holds the queued-order policy (timing, order fee, capacities), the registry derives each market's `MarketQueue` id (`client.predict.queueIdFor(marketId)`), the queue holds the `QueuedOrder` records and their escrow | `predict_orders/queue.move`, `desk.move` @ `v9.0.0` |
| `Pricer` | `copy, drop`, **no `store`** (so: same-PTB only, but *not* a hot potato — nothing forces you to consume it) | Per-market price snapshot for quotes (`read.pricer`); not the trader's mint entry shape since v4 | `pricing/pricing.move:37` |
| `OracleRegistry` / `PythFeed` / `BlockScholesValueStore` / `BlockScholesSVIStore` | shared, **in the `propbook` package** | Oracle bindings and observations. Predict only reads them | `propbook/registry.move:46` |

`Position` stores only `root_id` + `opened_at_ms` — the strike range and size are **encoded in the
order id itself** (`predict_account.move:35` @ `4d752fb8`). A queued fill's `position.orderId` is the same packed `u256`; its **record id** (`u64`, from `decode.enqueue`) is a different thing — `enqueueSell` takes the record id.

## Market lifecycle

```
create_and_share_expiry_market      MarketLifecycleCap   registry.move:266
        │   market opens with cash = 0 → mint asserts backing and fails
        ▼
rebalance_expiry_cash               permissionless       plp.move:616
        │   ← this is what actually makes the market tradeable
        ▼
LIVE            now < expiry, not settled
        │   queue::enqueue_exact_quantity / _amount / _cost / enqueue_redeem_open
        │   (package deepbook_predict_orders; filled ~800 ms later — see "Trading: queued orders")
        │   [mint_exact_* / redeem_live: retired, always abort EDelayedExecutionRequired]
        │   set_reference_tick    permissionless; re-calling with the same tick is a no-op, a
        │                         different one aborts. Gated only on version (NOT on the
        │                         valuation lock), so it is callable after expiry too
        ▼
NO-TRADE WINDOW  expiry - τ <= no_trade_window_ms → enqueue_* refuses (EPastCutoff);
        │        τ = the order's price time, ~800 ms after placement (launch default).
        │        quotes still succeed. Settlement paths stay open
        ▼
EXPIRED-UNSETTLED   now >= expiry — no Pricer obtainable
        │   rebalance_expiry_cash silently no-ops here (plp.move:924), but a flush's
        │   snapshot_expiry_pricer ABORTS on it (EExpiredMarketNotSettled, plp.move:360) —
        │   settle first or the whole snapshot PTB reverts
        ▼   try_settle    permissionless, idempotent, returns bool (false = data missing, NOT abort)
SETTLED         queue::settle_step pays each Open record to the owner's account wrapper (keeper);
        │       queue::pay_open for a record the walk skipped. [redeem_settled* retired in v5]
        │       price = exact Pyth spot at expiry; Block Scholes fallback only after a 30s grace
        │       (constants.move:149 @ 4d752fb8, not re-read)
        ▼
SWEPT           dropped from the active set, balances returned to the pool
```

Pool valuation (the "flush") is a **cap-gated, multi-stage** keeper flow that spans transactions
(`plp.move:103-123` docstring):

```
registry::generate_pool_valuation_proof(&PoolValuationCap)        registry.move:165
  └─ PTB 1 (atomic "snapshot stage"):
       start_pool_valuation(proof) → SnapshotStage (hot potato)    plp.move:280
       snapshot_expiry_pricer × every active market                plp.move:319
       seal_valuation_snapshot(stage)                              plp.move:391
  └─ PTB 2..n: value_expiry × every snapshotted market             plp.move:431
  └─ finish_flush — must land within max_valuation_window_ms       plp.move:495
```

**`finish_flush` is restricted to a flush-operator allowlist** from Predict v4 (`ENotFlushOperator`,
`plp/plp.move:498-501`, `config/protocol_config.move:50,595,870` @ `v9.0.0`): a `PoolValuationCap`
alone no longer completes a flush.

**Trading is NOT locked out by the flush** in the `4d752fb8` source — this is the biggest behavioural change
from `predict-testnet-8-21`. Live mint / redeem / settled redeem were blocked only while the one-PTB
snapshot stage is open (`assert_snapshot_not_in_progress`, `expiry_market.move:895-914`), which in
practice means a keeper cannot compose a trade into its own snapshot PTB. `rebalance_expiry_cash`,
`try_settle`, `set_reference_tick` and market creation all run mid-flush. What *does* abort with
`EValuationInProgress` (`protocol_config.move:609`) while the valuation flag is set: every
`ProtocolConfig` setter, `sponsor_fee_incentives`, and `cancel_supply_request` /
`cancel_withdraw_request` (`plp.move:639 / :783 / :821`).

## Trading: queued orders (delayed execution, code `current_version` ≥ 4)

From code `current_version` 4 mints and early sells are **queued**, not executed in the trader's transaction
(`packages/predict/docs/concepts/delayed-execution.md`, "The cutover and what retired" @ `v9.0.0`).
An order is placed with its limits and its money; it waits in its market's `MarketQueue` until Pyth
Lazer publishes its signed price for the order's price time τ (800 ms after placement at launch,
upstream-documented launch default, not a live read); anyone can then commit that price and resolve
(fill or refund) the order. A filled mint is **not** a `Position` in your `Account`: it stays in the
market's queue as an **Open record**, which you sell early with `enqueue_redeem_open` or which the
queue's settlement walk pays at expiry.

```
trader                                   anyone / keeper (no special rights)
  │ enqueue_exact_quantity | _amount | _cost | enqueue_redeem_open   → record id (u64)
  │   debits budget + order fee into the record's escrow; status Pending
  ▼
Pending ──commit (Pyth Lazer update for τ)──► Committed ──resolve──► Open     (mint filled; unused budget back)
   │                                              │                  └──────► Closed (sell filled)
   └────────────── refund (reason code) ◄─────────┘   [refunded mint → Refunded; refunded sell → Open again]
Open ──enqueue_redeem_open──► (sell) ... or ──settle_step / pay_open at expiry──► Closed, USDC to the account
```

| Step | Move entry point (`deepbook_predict_orders::queue`, `v9.0.0`) | SDK 3.5.0 (`client.predict.*`) |
|---|---|---|
| Place a mint | `enqueue_exact_quantity` (`queue.move:275`), `enqueue_exact_amount` (`:328`), `enqueue_exact_cost` (`:382`) | `read.planMint` → `tx.enqueuePlan`, or `tx.enqueueMint` / `enqueueMintAmount` / `enqueueMintCost` |
| Early sell of an Open record | `enqueue_redeem_open` (`:444`) | `read.planSell` → `tx.enqueuePlan`, or `tx.enqueueSell` (takes the **record id**, not the position's order id) |
| Record id | `OrderEnqueued` event | `decode.enqueue(result)` — persist it |
| Wait for the result | — | `read.waitForOutcome(m, recordId)` → `{ outcome: 'filled' \| 'refunded' \| 'closed' \| 'gone' \| 'timeout', order: QueuedOrderView \| null }` (`client.d.mts:527-531`) |
| Fill / refund (keeper side) | `commit` (`:566`), `resolve` (`:606`), `refund` (`:674`) | `tx.fill` (open filler: verified Lazer payloads → commit → resolve), `tx.refund` (orders past their deadline) |
| Settlement | `settle_step` (`:776`), `pay_open` (`:832`), `claim_parked` (`:853`) | `tx.payOpen`, `tx.claimParked`; `read.settlement` + `cost.settledPayout` to show a result. **Not** `tx.claimSettled` (aborts, see Pitfall 1) |
| Which path is live | — | `read.executionMode()` → `'immediate' \| 'awaiting-cutover' \| 'delayed' \| 'unsupported' \| 'retired'` |

```typescript
import { SuiGrpcClient } from '@mysten/sui/grpc';
import { predict } from '@mysten/deepbook-v3/predict';

const client = new SuiGrpcClient({
  network: 'testnet',
  baseUrl: 'https://fullnode.testnet.sui.io:443',
}).$extend(predict({ network: 'testnet' }));

const owner = '0x…'; // placeholder: the trader's address
const markets = await client.predict.read.markets();
const m = markets.find((x) => x.underlying === 'BTC' && !x.mintPaused && x.referencePrice != null);
if (!m) throw new Error('no tradeable BTC market');
const desc = { underlying: 'BTC', expiryMs: m.expiryMs, strike: 'reference', side: 'up' } as const;

// Which path is live on this network? Branch on this, not on a date.
if ((await client.predict.read.executionMode()) !== 'delayed') throw new Error('queued trading not live');

// Quote + size the limits (slippage is cents per contract, never a percentage), then queue.
const plan = await client.predict.read.planMint(owner, desc, { amount: 10, slippageCents: 10 });
if (!plan.accepting) throw new Error(`refused: ${String(plan.refusal)}`);
const { transaction, preview } = await client.predict.tx.enqueuePlan(owner, desc, plan);
// sign + execute `transaction` with events included, then:
//   const { recordId } = client.predict.decode.enqueue(result);   // persist it
//   const { outcome } = await client.predict.read.waitForOutcome(desc, recordId);
void transaction;
void preview.totalDebit; // budget + order fee, debited at enqueue
```

What the on-chain entry points enforce at placement (`delayed-execution.md` "Placing an order"; the
`EMintCostCapRequired` line is `queue.move:916` @ `v9.0.0`):

- A finite `max_cost` is required (zero and `u64::MAX` abort `EMintCostCapRequired`); the balance
  must exceed the order fee (`EFeeNotCovered`). Launch policy: order fee 0.02 USDC, 100 queued mints and 100 queued sells per market, 5 waiting orders per account
  (the same values read from both `OrderDesk` objects on 2026-12-25; admin-mutable).
- Predict's gates: the order-flow witness allowlist (`EOrderFlowNotAllowed` until an admin enables
  it), the version gate, and the cutover (`ECutoverNotReached` until `version_watermark >= 4`,
  `chk_cutover`, `config/protocol_config.move:884`). Mints also need the trading and market mint
  pauses off; an early sell is open during both pauses.
- Mints also need market spare cash for the order's cash need (`EInsufficientMarketCash`);
  sells skip that check and are refunded at the fill if the market still cannot cover them (the SDK
  adds `rebalance_expiry_cash` after a sell when needed, `fundMarket`).
- Admission validates oracle inputs like a live pricer and snapshots the Block Scholes spot / forward /
  SVI into the order's receipt (`use_pyth_spot_for_forward` is required).
- **`Pricer` is no longer the trader's entry shape.** `load_live_pricer` still exists on
  `expiry_market` (`expiry_market.move:386`) and `read.pricer` still gives a client-side board pricer for quotes, but a trader no
  longer composes `load_live_pricer` + a mint in one PTB: the queued entry points take the oracle
  objects directly and price at τ.

### Builder codes, fee schedules, subsidy

- **Builder code per order** (Predict code version 5+): `queueTx.enqueue*({ …, builder: { codeId,
  feePerContractRaw } })` calls `queue::enqueue_*_with_builder`
  (`predict_orders/sources/queue.move:355,444,534,636` @ `predict-orders-v3.0.0`). The fee is per filled
  contract, 1e9-scaled of the $1 payout, capped at `builder_fee_cap`; `0n` is attribution only. The
  `tx.enqueue*` facade has no `builder` option, and the account-level `tx.setBuilderCode` no longer
  earns a fee or records the code (shipped `PREDICT.md`, "Naming a builder code on a queued order").
  Session keys need the owner's `approveSessionBuilder` first.
- **Per-underlying fees** (code version 6): `await client.predict.read.underlyingFees('BTC')` returns the
  terms new markets on that underlying snapshot (`source: 'underlying'` or `'template'`); an existing
  market keeps its own, read with `read.feePolicy(market)` (`dist/predict/client.d.mts:836-843`;
  `set_underlying_fees`, `config/protocol_config.move:473` @ `predict-v6.0.0`).
- **Subsidy default:** `cost.feeIncentiveSubsidy` and the `cost` previews assume **no** subsidy when
  `feeIncentiveSubsidyRate` is omitted (before 3.2.0: 20%). The rate alone changes nothing: the
  subsidy is `min(fee × rate, feeIncentiveBalance ?? 0n)`, so pass both (`dist/predict/cost.mjs:206,340`).
  The rate is `(await client.predict.read.queue(m)).protocol.feeIncentiveSubsidyRate` (BTC and ETH
  read 10% on both networks on 2026-12-25); the balance is the market's `fee_incentive_balance`
  (devInspect `expiryMarketMoveCalls.feeIncentiveBalance`).

## Entry points

The whole package set has **zero `entry fun`** — everything is `public fun`, called from a PTB.
Amounts are quote-coin (`usdc::usdc::USDC`) base units (6 decimals); probabilities and rates use FLOAT_SCALING `1e9`.
Source lines are `packages/<pkg>/sources/…` at `v9.0.0` unless marked.

| Function | Status | Notes | Source |
|---|---|---|---|
| `mint_exact_quantity`, `mint_exact_amount`, `mint_exact_cost` | **retired — `abort EDelayedExecutionRequired` (13) from code version 4** | signatures kept; `@deprecated` SDK builders `tx.mint` / `mintAmount` / `mintCost` | `expiry_market.move:697-751`, const `:89` |
| `redeem_live` | **retired — aborts `EDelayedExecutionRequired` from code version 4** | early exit is `enqueue_redeem_open` | `expiry_market.move:756-770` |
| `redeem_settled`, `redeem_settled_permissionless` | **v4 still paid pre-cutover account positions; v5 aborts `EDelayedExecutionRequired`** — so SDK `tx.claimSettled` (which builds `redeem_settled`) aborts too (3.5.0 docstring says otherwise: stale) | a queued fill never enters the account; settlement pays its Open record via `settle_step` / `pay_open` | `expiry_market.move:773-803`; `docs/concepts/delayed-execution.md` "cutover" bullets |
| `enqueue_exact_quantity` | `(queue, market, wrapper, auth, desk, config, propbook_registry, pyth, bs_values, bs_svi, lower_tick, higher_tick, quantity, max_cost, max_probability, root, clock, ctx) → u64` record id | `quantity % 10_000 == 0`; ticks on the admission grid | `predict_orders/queue.move:275` |
| `enqueue_exact_amount` / `enqueue_exact_cost` | same shape, sized at τ under `max_premium` / `max_cost`, with `min_quantity` | `max_cost` must be finite | `queue.move:328` / `:382` |
| `enqueue_redeem_open` | `(…, record_id, close_quantity, min_probability, min_proceeds, …) → u64` | the record must be Open and the caller's (`ERecordNotOpen`, `ENotRecordOwner`); a partial sell must leave ≥ the policy minimum (`EBelowMinSell`) | `queue.move:444` |
| `commit`, `resolve`, `refund`, `settle_step`, `pay_open`, `claim_parked`, `cleanup` | permissionless keeper side | `commit` takes verified Pyth Lazer `Update`s | `queue.move:566, 606, 674, 776, 832, 853` |
| `set_reference_tick` | `(…) → u64` | permissionless; **aborts** if the exact Pyth observation is missing (`EReferenceTickObservationMissing`), or if a *different* tick was already set (`EReferenceTickAlreadySet`, `strike_exposure.move:31,831` @ `v9.0.0`) | `expiry_market.move:812` |
| `try_settle` | `(…) → bool` | permissionless, idempotent; **returns `false`** when data is missing; settlement reads nothing from the queue | `expiry_market.move:868` |

Read-only (devInspect): `quote_mint` / `quote_mint_for_account` (re-bodied on the queued fill's
pricing at the clock from v4), `quote_mint_exact_cost_for_account` (`expiry_market.move:526`), `quote_close` (`:669`),
`queue::quote_redeem_open` (`predict_orders/queue.move:211`), `current_nav` (`:424`),
`live_order_value` (`:435`), `settled_order_payout` (`:444`). Upstream's own
docstring says `quote_mint` mutates no market state, but it takes `&mut TxContext` in its signature.
**The mint quotes do not abort inside the no-trade window:** they check only the pricer binding and
`now < expiry` (`docs/concepts/delayed-execution.md:369`, `expiry_market.move:2653-2668` @
`predict-v6.0.0`), while `enqueue_*` aborts `EPastCutoff` once the order's τ reaches the cutoff
(`predict_orders/queue.move:1296-1297`, `order_queue.move:539-541` @ `predict-v6.0.0`). A successful
quote is not proof the order can still be placed. The EWMA congestion surcharge is retired in v4 (`EEwmaRetired`).

## Oracles (Propbook, not Predict)

- **Block Scholes is primary**: spot, per-expiry forward, per-expiry SVI parameters. Writes are
  **permissionless** — safety comes from a signed batch plus a series-id check, not a capability.
  The old `OracleSVICap` is gone.
- **Pyth is auxiliary**: re-anchors the forward basis when `use_pyth_spot_for_forward` is on,
  supplies the exact spot for `set_reference_tick`, and is the first-choice settlement price.
- **Binding** a feed to an underlying, and creating the Block Scholes store pair, need `RegistryAdminCap` (`propbook/registry.move:257/299/319`). Creating the Propbook **Pyth feed wrapper** is permissionless (`:232`) — a duplicate source aborts before object creation, a junk source id just makes an inert feed at the caller's storage cost.
- Freshness windows **default** to Pyth spot 2s, BS price 2s, BS SVI 60s (`config/config_constants.move:362/382/398`) — these are mutable `ProtocolConfig` fields with admin setters, so read the shared object rather than trusting the compiled default. (Read on chain 2026-12-25: BS SVI 10s on both.)
- **EWMA is retired.** `set_ewma_params` / `set_ewma_enabled` abort `EEwmaRetired` and no congestion surcharge applies on any path (`config/protocol_config.move:52,502-522` @ `v9.0.0`; queued fills charge none). Older notes about an unwarmed-EWMA surcharge describe the pre-v4 packages.

## Strikes, ticks and order ids

- Ranges are half-open **`(lower_tick, higher_tick]`**; `strike = tick * tick_size`; `tick == 0` is
  `-inf` and `pos_inf_tick = 2^30 - 1` is `+inf`. The full `(0, pos_inf)` range is rejected.
- **Two tick sizes.** `tick_size` is the fine grid (quotes, settlement); `admission_tick_size` is the
  coarser grid new mints must land on. The market's `reference_tick`, when set, is the one extra
  admissible boundary.
- **Order id is a packed `u256`**, not an object id: `quantity_lots << 100 | lower_tick << 70 |
  higher_tick << 40 | sequence` (`order.move:23-25`). With the retired immediate path a partial `redeem_live` returned a **new**
  order id (`root_id` and `opened_at_ms` carried over); queued sells are keyed by record id instead.
- Positions are unique per market: identify one by `(expiry_market_id, order_id)`.

## PLP is asynchronous now

The synchronous `supply` / `withdraw` entry points that handed back a `Coin<PLP>` are gone (`PLP`
is still very much a coin type — the shares just live in Account custody now). LPs **queue a
request**; it settles in the keeper's flush:

```
request_supply / request_withdraw   → escrowed into the LpBook queue, returns a queue index
   (assets are pulled from Account custody — you do not pass a Coin in)
        ↓
snapshot stage → value_expiry×N → finish_flush   → mints/burns PLP at the frozen NAV mark
```

- `lp_book` is **not** an order book: two FIFO request queues, the PLP `TreasuryCap`, and
  `locked_lp` — permanent genesis shares with no withdraw path, so total supply never returns to 0.
- Minimums: supply 10 USDC, withdraw 1 PLP (`constants.move:43/46`). Withdraw fee **defaults to**
  0.2% and supply fee to 0 (`config/config_constants.move:81/76`; both admin-mutable — read
  `ProtocolConfig`); `min_plp_out` / `min_usdc_out` are measured **after** fees.
- `lp_request_limit_flush_attempts` defaults to **1** (`config/config_constants.move:116`) — a
  request that misses its limit at the mark is refunded on the spot, not carried to the next flush.
- The pool must be bootstrapped once (`lock_capital`) before any request: `request_supply` /
  `request_withdraw` abort `ENotBootstrapped` on an empty pool (`plp/plp.move:700 / :744`).
- `read.pool()`'s `supplyRequestsPending` / `withdrawRequestsPending` are **request counts**, not
  amounts.
- The protocol reserve and fee-incentive reserve are **not** part of PLP NAV — do not treat the
  vault's total balance as redeemable.

## Reading data

1. **SDK** (`client.predict.read.*`) for live on-chain state and quotes — `markets`, `market`,
   `price`, `pricer`, `positions`, `balance`, `hasPosition`, `plpBalance`, `pool`, and for queued
   trading `executionMode`, `queue`, `planMint`, `planSell`, `order`, `orders`, `waitForOutcome`,
   `quoteSell`, `quoteMint`, `quoteMintCost`, `pendingFunds`, `settlement`, `feePolicy`
   (`dist/predict/client.d.mts:713-847`; also `underlyingFees`). With delayed execution recorded in the config,
   `quoteMint` / `quoteMintCost` read Predict's own `quote_mint_for_account` /
   `quote_mint_exact_cost_for_account` and preview a *queued* fill (`queued: true`, no congestion
   penalty, order fee in `orderFee`); only on a pre-v4 config do they dry-run the immediate mint
   (`client.d.mts:196-208, 723-743`). `read.quoteRedeem` is `@deprecated` (immediate `redeem_live`
   aborts on v4+): quote an Open record with `read.quoteSell`. For a no-chain preview there is the
   `cost` namespace (`cost.mintCost`, `cost.mintCostForBudget`, `cost.settledPayout`, …;
   `dist/predict/cost.d.mts`), an integer port of the fee path; pass it `read.feePolicy(market)` and
   both `feeIncentiveSubsidyRate` and `feeIncentiveBalance` (either omitted means no subsidy),
   because neither recorded deployment's fee template matches `cost.SHIPPED_FEE_POLICY` any more
   (`client.d.mts` `feePolicy` docstring).
2. **Public read APIs** (indexed views) for history and discovery: **unverified — none published.**
   The previous reference named `predict-server-v4.testnet.mystenlabs.com`; a re-probe on
   2026-12-25 still got "Could not resolve host", and no Predict read-API host appears in the
   `@mysten/deepbook-v3@3.5.0` tarball (`dist`, `README.md`, `PREDICT.md`), in
   `MystenLabs/deepbookv3` at `predict-v6.0.0` or at `main` (`93700b22`, 2026-12-15), whose Predict
   deployment README says it "does not deploy keepers or indexers" (`packages/predict/deployment/README.md:3`
   @ `predict-v6.0.0`) and from which the in-repo Predict indexer crates were removed. The SDK itself has no
   indexer: "the app supplies record IDs from its enqueue receipts or its indexer"
   (`read.orders` docstring). Do not write a host into code; build history from `decode.*` receipts
   and events. (The *core* DeepBook indexer is a different service: `references/indexer.md`.)
3. **Generated move-call bindings for everything the facade does not wrap.** Since 2.4.0 `/predict`
   exports every Predict module with a callable function as a namespace of transaction thunks
   (export list, `dist/predict/index.d.mts:50`): `adminMoveCalls`, `builderCodeMoveCalls`,
   `delayedExecutionConfigMoveCalls`, `deskMoveCalls`, `expiryMarketMoveCalls`, `lazerPriceMoveCalls`,
   `marketLifecycleCapMoveCalls`, `marketManagerMoveCalls`, `orderQueueMoveCalls`, `pauseCapMoveCalls`,
   `plpMoveCalls`, `poolValuationCapMoveCalls`, `predictAccountMoveCalls`, `predictMathMoveCalls`,
   `pricingMoveCalls`, `protocolConfigMoveCalls`, `queueMoveCalls`, `rangeCodecMoveCalls`,
   `registryMoveCalls` — plus event layouts `builderCodeEvents`, `configEvents`, `orderEvents`,
   `queueEvents`, `vaultEvents`. For Predict-package calls pass `config: toGeneratedConfig(cfg)`; for the
   queued-order calls pass `config: toOrdersConfig(cfg)` (it throws `PredictInputError` when the
   config lacks the delayed-execution package, the order-flow package, the desk or the queue
   registry, `dist/predict/config/generated.d.mts`). Shared objects fill themselves in;
   owner-authorized calls take an `Auth` from `generateAuth(cfg)` and priced calls a `Pricer` from
   `loadLivePricer`.
   The bindings also inject `0x6` (Clock), `0xacc` (`AccumulatorRoot`) and `0x403` (`DenyList`) themselves
   (`dist/contracts/utils/index.mjs:42,54-55`). This is how you reach:
   - **queued-order calls the facade does not wrap** — everything on `queueMoveCalls` (the
     `deepbook_predict_orders::queue` module: `enqueue_exact_quantity`, `enqueue_exact_amount`,
     `enqueue_exact_cost`, `enqueue_redeem_open`, `commit`, `resolve`, `refund`, `settle_step`,
     `pay_open`, `claim_parked`, …) — the facade covers placement, `refund`, `claimParked`, `payOpen`
     and the open filler `fill`;
   - **admin / cap-gated** — the pool-valuation flow, every `ProtocolConfig` setter,
     `set_mint_paused`, `create_and_share_expiry_market`;
   - **permissionless keeper calls** — `rebalance_expiry_cash`, `try_settle`,
     `sponsor_fee_incentives`, `set_reference_tick`, and the queue's `commit` / `resolve` / `refund` /
     `settle_step` (`redeem_settled_permissionless` is retired, see "Entry points");
   - **read-only** — `quote_mint`, `live_order_value`, `settled_order_payout` (devInspect).

   Also exported and worth knowing before you re-implement them: `PredictClient` / `predict`,
   `getConfig` / `getDeployment` / `getUnits`, `TESTNET_CONFIG` / `TESTNET_DEPLOYMENT` /
   `TESTNET_UNITS` and the `MAINNET_*` trio, `decodeMoveAbort` / `PredictMoveError` /
   `PredictInputError` (importable, so `instanceof` works), `deriveAccountWrapperId`, the `pricing`
   namespace (client-side board pricer — distinct from `pricingMoveCalls`), the `cost` namespace,
   the tick helpers `POS_INF_TICK` / `binaryRangeTicks`, the constants `POSITION_LOT_SIZE` /
   `U64_MAX`, the unit converters (`usdcToRaw`, `probabilityToRaw`, …) — and
   **`toGeneratedConfig(cfg)`**, which returns `{predictPackageId, predictPackageIdV1,
   accountPackageId, accountPackageIdLatest, protocolConfig, poolVault, registry, oracleRegistry, accountRegistry}`
   (`dist/predict/config/generated.mjs:4-15`), and its queued-order sibling `toOrdersConfig(cfg)`
   (adds `predictOrdersPackageId`, `predictOrdersPackageIdV1`, `predictMathPackageId`, `orderDesk`, `queueRegistry`). Do not
   hand-roll those mappings — getting `predictPackageIdV1` wrong is exactly pitfall 11.

   A raw `tx.moveCall` you write yourself gets none of that: pass the shared
   `0x2::accumulator::AccumulatorRoot` (`0xacc`) explicitly, and `0x2::deny_list::DenyList` (`0x403`) for the queue calls that send USDC (`resolve`, `refund`, `settle_step`, `pay_open`, `claim_parked`; the bindings inject it, `dist/contracts/utils/index.mjs:50-52`).

Account API paths take the shared **Account wrapper id**, not the owner address —
`client.predict.wrapperIdFor(owner)` derives it deterministically, no chain read.

Data conventions from the old upstream integration guide (written for the `predict-testnet-8-21`
servers; **unverified** against whatever serves the current deployment): Postgres `NUMERIC` serializes as **strings** (parse with
decimal/bigint tooling, not `parseFloat`); raw event windows use `from_ms` / `to_ms` in
milliseconds with an exclusive upper bound, while named history windows use `start_time` /
`end_time` in **seconds** — do not mix the two families.

## Errors

`decodeMoveAbort(err)` → `PredictMoveError | null` (null when the failure was not a `MoveAbort`,
e.g. insufficient gas). Match on **`.abortName`** — but note it is `string | null`, null whenever
the transport surfaced no name (a non-clever abort, or a JSON-RPC failure carrying only a line
number), so always handle that branch instead of assuming a name is present. Do **not** match on
`.code`: it is the clever-error encoding, which packs module, line and constant index into the high
bits of a u64 (hence `bigint`, not `number`) and therefore shifts whenever the package is
recompiled. Separately, the underlying Move constants restart at 0 in every module —
`EMissingExpiryValuation` (plp, `plp/plp.move:46`) and `ERequestNotFound` (lp_book,
`plp/lp_book.move:16`) are both `0` — so a raw source
constant is ambiguous too. `PredictInputError` is thrown client-side before submission (lot size,
tick alignment). `PredictPreflightError` is a queued-order builder's refusal, also raised before any
transaction is built: branch on its `.code` (`'past-cutoff'`, `'queue-full'`, `'fee'`, `'min-premium'`,
`'entry-band'`, …; full list in `dist/predict/errors.d.mts:60-91`).

`EValuationInProgress` means *retry later*, not permanent failure.

## Pitfalls

1. **Queued orders carry mandatory limits; PLP requests still default to "no guard".**
   - **`tx.enqueueMint`** — `maxCost` **and** `maxProbability` are required
     (`EnqueueMintOptions`, `dist/predict/client.d.mts:236-242`). **`tx.enqueueMintAmount`** —
     `spend`, `minQuantity`, `maxCost` required (`:244-251`). **`tx.enqueueMintCost`** — `spend` is
     the all-in budget and `minQuantity` the payout floor; `minQuantity: 0` disables the floor
     (`:253-258`). **`tx.enqueueSell`** — `minProbability` and `minProceeds` are required; pass `0`
     only on purpose (`:260-275`). Prefer `read.planMint` / `read.planSell` + `tx.enqueuePlan`: the
     plan sizes the limits from a slippage in **cents per contract**, never a percentage
     (`SlippageOptions` `:315`, `MintPlan` `:350`, `SellPlan` `:453`).
   - On-chain, a queued mint with `max_cost == 0` or `max_cost == u64::MAX` aborts
     `EMintCostCapRequired` (`packages/predict_orders/sources/queue.move:916` @ `v9.0.0`): unlike the
     retired immediate mint, "uncapped" is no longer expressible.
   - **`tx.supplyPlp` / `tx.withdrawPlp` — fixable since 2.3.0.** Optional third argument
     `{ minPlpOut?: bigint }` (raw PLP shares) / `{ minUsdcOut?: number | string }` (USD decimals)
     (`client.d.mts:75-99`). Omit it and the builders send `0` — no floor. Both are floors on the
     **mark**, not fill sizes: a flush quoting less cancels and refunds (at the default one attempt)
     rather than filling smaller.
   - The immediate builders `tx.mint`, `tx.mintAmount`, `tx.mintCost`, `tx.redeem` are
     `@deprecated` in 3.5.0 and abort `EDelayedExecutionRequired` against code `current_version` ≥ 4
     (`dist/predict/client.d.mts:602-629`). **`tx.claimSettled` (and `decode.claim`) is also dead against v5+**: it builds `redeem_settled` (`dist/predict/client.mjs:137-143`), which is an unconditional `abort EDelayedExecutionRequired` (`expiry_market.move:889-901` @ `predict-v6.0.0`); the deployed code version is 6. The 3.5.0 docstrings that call it "unchanged by delayed execution" (`client.d.mts:630-634`, `:626`, shipped `PREDICT.md:318`) are stale on this point. Settled queued fills are paid by the queue (`settle_step`, then `tx.payOpen` / `tx.claimParked` for skipped or parked records), not by `claimSettled`.
2. **A submitted PLP request is not a fill.** You get a queue index; the flush decides.
3. **Refresh oracles and trade in separate transactions.** Writing an observation and then pricing
   off it in the same tx aborts with `EOracleWrittenInThisTransaction` — it compares the
   observation's writer digest against `tx_context::digest()`.
4. **A newly created market cannot be minted against** until someone calls the permissionless
   `rebalance_expiry_cash`.
5. **`max_premium` ≠ `max_cost`.** For `enqueue_exact_amount`, `max_premium` only sizes the position
   at τ; fees are added on top and `max_cost` is the only true ceiling. (The EWMA surcharge that used
   to be part of this is retired.)
6. **A queued order is not a fill.** `enqueue*` debits `budget + order fee` and returns a record id;
   the fill happens ~800 ms later at Pyth's price for τ, or the order is refunded with a reason code
   (the order fee is kept for some reasons — upstream `delayed-execution.md`). There is no cancel.
   Persist the record id (`decode.enqueue`) and follow it with `read.waitForOutcome`; a `'gone'`
   outcome after expiry means the market paid it out and cleaned it up, not that it was lost.
7. **Align to `admission_tick_size`, not `tick_size`** — and pass ticks, not strikes.
8. `try_settle` returning `false` is a normal "not yet" (keep polling); `set_reference_tick` aborts
   instead.
9. `live_order_value` / `settled_order_payout` **do not check ownership** — never use them as an
   authorization check.
10. **Three different registries** exist and are easy to confuse: `deepbook_predict::registry::Registry`,
    `propbook::registry::OracleRegistry`, `account::account_registry::AccountRegistry`. At most two
    meet in one signature (`create_and_share_expiry_market` takes the first two); within the predict
    package `AccountRegistry` appeared (at `4d752fb8`) in exactly one public fun, `redeem_settled_permissionless`
    — itself retired from v5 (the `account` package of course takes it all over).
11. **Do not derive `coinTypes.plp` — or any Predict struct/event type — from `packages.predict`.**
    On both recorded deployments they already differ: testnet `coinTypes.plp` is
    `0x59d71119…::plp::PLP` (`predictV1`) while `packages.predict` is `0xa875282f…`
    (`@mysten/deepbook-v3@3.5.0` `dist/deployments/testnet.mjs:48-49,66`; the same split holds for
    `predictOrders` / `predictOrdersV1`). A type tag pins the *original* package id; the
    Move-call target moves on every upgrade. Read `coinTypes.plp` from the config, build other type
    tags from `packages.predictV1`, and when hand-building a config for an upgraded deployment
    supply `predictV1` — it is optional and silently falls back to `packages.predict`
    (`dist/predict/config/generated.mjs:7`).
12. `getUnits()` returns four fields but the SDK only actually consumes `positionLotSize`; the other
    three are still hardcoded internally.
13. **The no-trade window is a runtime value, not the compiled default.** Placement aborts
    `EPastCutoff` once τ reaches `expiry - max(no_trade_window_ms, stall_timeout_ms + 5_000)`
    (`predict_orders/order_queue.move:539-541` @ `predict-v6.0.0`); quotes do not. The compiled default is 2_000 ms (min 0; `config/config_constants.move:495-508` @
    `v9.0.0`), but both live `ProtocolConfig`s read `15000` (15s) on 2026-12-25 — a time-bound read of an
    admin-mutable value. Read the object; do not hardcode. A queued order's deadline must also
    sit at least 5 s before expiry (`EInvalidOrderTiming`).

## Superseded design → current

| `predict-testnet-4-16` | `predict-testnet-8-21` / `deepbook-predict-testnet` |
|---|---|
| `Predict` (single shared root) | `Registry` + `ProtocolConfig` + `PoolVault` (three shared objects) |
| `PredictManager` (per-user object) | **nothing** — custody is the shared `account` package's `Account`, with a `PredictData` app slot |
| `OracleSVI` + `OracleSVICap` | `propbook`'s `BlockScholesSVIStore` / `BlockScholesValueStore` / `PythFeed`, bound via `OracleRegistry` |
| `vault` | `PoolVault` + embedded `Ledger`, plus per-market `ExpiryCash` (funds sit in two layers) |
| `supply` / `withdraw` → `Coin<PLP>` | `request_supply` / `request_withdraw` → queue index → keeper flush |
| `RangeKey` / `strike_matrix` | tick pairs + `range_codec`; order id packs the range |
| — | `ExpiryMarket` per expiry, cadence-scheduled deployment, `BuilderCode` (named per order since v5), fee-incentive sponsorship (the EWMA congestion surcharge this row used to list is retired: `set_ewma_params` / `set_ewma_enabled` abort `EEwmaRetired`, `config/protocol_config.move:52,502-511` @ `v9.0.0`) |

`predict-testnet-8-21` → `deepbook-predict-testnet` kept that object model but is a separate
deployment (fresh ids, no carried-over state) — and `deepbook-predict-testnet` itself was redeployed
in 2.5.0 (`a928bd2d` → `4d752fb8`, every id moved, same name) and its packages were upgraded again since (ids below). Differences that matter to a caller: the collateral
module is `usdc::usdc::USDC` (was `dusdc::dusdc::DUSDC`; the testnet coin still *displays* as
DUSDC) and the PLP floor argument is `min_usdc_out` (was `min_dusdc_out`) — CHANGELOG 2.2.0; the
flush no longer locks trading and is gated by a `PoolValuationCap`; a pre-expiry no-trade window
exists; and the package has since been upgraded to the delayed-execution line (package versions mainnet 6 / testnet 11, code `current_version` 6 on both, read on chain 2026-12-25) — in that line mints and early sells are **queued**, not immediate (see "Trading: queued orders").

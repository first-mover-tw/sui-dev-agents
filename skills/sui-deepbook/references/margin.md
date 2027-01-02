# DeepBook V3 — Margin Trading

> Part of the **sui-deepbook** skill. Leverage layer on top of any CLOB pool.
> Read this when the task involves leverage (leveraged spot / CLOB margin — not
> perpetual futures), MarginManager, Pyth health checks, or take-profit /
> stop-loss.

DeepBook Margin adds leverage on top of any CLOB pool via separate objects. The SDK exposes a full surface but the high-level moving parts are:

- **`MarginPool`** — per-asset lending pool. LPs deposit base/quote, borrowers pay interest.
- **`MarginManager`** — a leveraged position: a shared object that wraps a `BalanceManager` and tracks its debt. Bound to one pool.
- **`MarginRegistry`** — global registry of supported margin pools.
- **`PoolProxy`** — wraps a regular DeepBook `Pool` so margin orders route through it without bypassing CLOB matching.
- **Pyth oracles** — health checks use Pyth price feeds; the SDK exposes `SuiPythClient` + `mainnetPythConfigs` (typed `PythConfig { pythStateId; wormholeStateId; hermesEndpoint?; accessToken? }` since 2.0). **2.0+ needs a Pyth access token** — see "Margin 2.0 breaking changes" below.
- **`MarginTPSL`** — conditional take-profit / stop-loss orders that auto-fire when oracle price crosses a trigger.

## Skeleton: open a leveraged long

Three transactions: **(A)** create, fund and share the margin manager, once; **(B)** refresh prices, borrow and place the order; **(C)** add the stop-loss after the fill. Before borrowing, read the pool's limits and its free liquidity instead of finding out through an abort.

```typescript
import { SuiGrpcClient } from '@mysten/sui/grpc';
import { Transaction } from '@mysten/sui/transactions';
import { DeepBookClient } from '@mysten/deepbook-v3';

const poolKey = 'SUI_USDC';
const dbClient = new DeepBookClient({
  client: new SuiGrpcClient({ network: 'mainnet', baseUrl: 'https://fullnode.mainnet.sui.io:443' }),
  address: '0xYOUR_ADDRESS',
  network: 'mainnet',
  pythAccessToken: 'YOUR_PYTH_ACCESS_TOKEN', // read from env at runtime
  marginManagers: { MY_MM: { address: '0xYOUR_MARGIN_MANAGER_ID', poolKey } },
});

// === Transaction A: once per owner and pool ===
// Look for an existing manager first: a new one per run scatters your collateral.
// This lists the managers of every pool, so filter by pool. Skip transaction A if one matches.
const existing = await dbClient.getMarginManagerIdsForOwner('0xYOUR_ADDRESS');

const txA = new Transaction();
await dbClient.getPriceInfoObjects(txA, ['SUI', 'USDC']); // the deposit reads the oracle too
const { manager, initializer } = dbClient.marginManager.newMarginManagerWithInitializer(poolKey)(txA);
txA.add(dbClient.marginManager.depositDuringInitialization({ manager, poolKey, coinType: 'USDC', amount: 1000 }));
txA.add(dbClient.marginManager.shareMarginManager(poolKey, manager, initializer));
// → store the shared object's ID and register it as `MY_MM` above

// === Before borrowing: read the limits, do not hardcode them ===
const collateral = 1000;
const borrow = 2000; // 3000 USDC of assets on 1000 of equity = 3x
const [minBorrowRatio, liquidationRatio, supply, borrowed, maxUtilization] = await Promise.all([
  dbClient.getMinBorrowRiskRatio(poolKey),
  dbClient.getLiquidationRiskRatio(poolKey),
  dbClient.getMarginPoolTotalSupply('USDC'),
  dbClient.getMarginPoolTotalBorrow('USDC'),
  dbClient.getMarginPoolMaxUtilizationRate('USDC'),
]);
const ratioAfterBorrow = (collateral + borrow) / borrow; // 1.5
if (ratioAfterBorrow < minBorrowRatio) throw new Error(`Ratio ${ratioAfterBorrow} is under ${minBorrowRatio}`);
const borrowable = Number(supply) * maxUtilization - Number(borrowed);
if (borrow > borrowable) throw new Error(`Only ${borrowable} USDC can be borrowed now`);

// === Transaction B: refresh prices, borrow, place the order ===
const tx = new Transaction();
await dbClient.getPriceInfoObjects(tx, ['SUI', 'USDC']); // adds the Pyth update when the feed is stale
tx.add(dbClient.poolProxy.updateCurrentPrice(poolKey)); // margin orders are checked against this stored price
tx.add(dbClient.marginManager.borrowQuote('MY_MM', borrow));
tx.add(
  dbClient.poolProxy.placeLimitOrder({
    poolKey,
    marginManagerKey: 'MY_MM',
    clientOrderId: '1001', // a u64 as a string; a label such as 'm-1' throws in BigInt()
    price: 2.15,
    quantity: 1390, // under 3000 / 2.15, so there is room for the fee
    isBid: true,
    payWithDeep: false, // true needs DEEP in the margin manager
  }),
);

// === Transaction C: stop-loss, once the order has filled ===
const txC = new Transaction();
await dbClient.getPriceInfoObjects(txC, ['SUI', 'USDC']);
txC.add(
  dbClient.marginTPSL.addConditionalOrder({
    marginManagerKey: 'MY_MM',
    conditionalOrderId: '1',
    triggerBelowPrice: true, // stop-loss on a long; false = take-profit
    triggerPrice: 1.9, // has to be at or below the current oracle price when added
    // No `price` = market order. Sell less than you hold: with payWithDeep false the fee is
    // taken from the SUI being sold, and an order the manager cannot cover never executes.
    pendingOrder: { clientOrderId: '1002', quantity: 1380, isBid: false, payWithDeep: false },
  }),
);

// === Monitor ===
const { riskRatio } = await dbClient.getMarginManagerState('MY_MM');
console.log(existing, riskRatio, 'liquidatable:', riskRatio < liquidationRatio);
```

**The price band.** Every margin order, with or without debt, is checked against a current price stored in the registry. The order aborts when that price was never set (`EPriceNotInitialized`) or is too old (`EPriceUpdateRequired`; 5 minutes by default), or when a buy is priced too far above it or a sell too far below it (`EPriceDeviationTooHigh`; 5% by default). Call `poolProxy.updateCurrentPrice(poolKey)` in the same transaction, after the Pyth refresh.

**To close**, use `poolProxy.placeReduceOnlyMarketOrderAndRepayLoan` (or the limit variant), which repays from the proceeds before it checks the risk ratio. The plain `placeReduceOnly*Order` checks that the ratio did not get worse *before* any repayment, and a taker fill pays the spread, so it aborts on nearly every one (`pool_proxy_upgraded.move:198-203`). Then `repayQuote('MY_MM')` with no amount repays what is left, **up to the balance in the manager**: after a loss, read the debt again and deposit more if some remains. Then withdraw.

## Risk ratio, leverage, liquidation

`risk ratio = total assets / total debt`, valued at the Pyth price. It falls when the price moves against you **and** as interest accrues, even in a flat market.

Each DeepBook pool has its own thresholds in `MarginRegistry`. The margin admin can change them, so **read them on chain and never hardcode them**. On 2027-01-02 all six mainnet pools enabled for margin (SUI, DEEP, WAL, XBTC and SUIUSDE against USDC, and SUI against SUIUSDE) read the same:

| Threshold | SDK getter | Value read | What it gates |
|---|---|---|---|
| Withdraw | `getMinWithdrawRiskRatio` | 2.0 | Withdrawing collateral while in debt |
| Borrow | `getMinBorrowRiskRatio` | 1.2499 | Taking a loan; sets the maximum leverage |
| Target | `getTargetLiquidationRiskRatio` | 1.25 | Where a partial liquidation brings the position back to |
| Open | `getMinOpenRiskRatio` | 1.17495 | The ratio after a risk-increasing order |
| Liquidation | `getLiquidationRiskRatio` | **1.1** | Below this, anyone can liquidate |

- **Liquidation is permissionless and has no grace period.** It starts under the pool's threshold, 1.1 here, while the position still has equity. It does not wait for 1.0. The liquidator's reward (`getUserLiquidationReward`, read 2%) and the pool's (`getPoolLiquidationReward`, read 0) come out of your collateral.
- **Maximum leverage ≈ `1 / (1 − 1 / borrow ratio)`**: 1.25 gives about 5x, 1.5 gives 3x, 2.0 gives 2x.
- **Leverage multiplies the loss on equity**: a 10% adverse move costs about 20% of equity at 2x, 30% at 3x, 50% at 5x.
- **The distance is short.** 100 USDC of equity at 5x is 500 of assets against 400 of debt, ratio 1.25. A 12% fall in the asset takes it to 440 / 400 = 1.1. A position just above the threshold can be liquidated by the next small move.

Interest follows a kinked curve (`protocol_config.move:155-171`), set per margin pool:

```
below optimal utilization:  rate = base + utilization × base_slope
above it:                   rate = base + optimal × base_slope + (utilization − optimal) × excess_slope
```

| Mainnet pool, read 2027-01-02 | Base | Base slope | Optimal | Excess slope | Rate at 50% / 80% / 90% |
|---|---|---|---|---|---|
| USDC | 0% | 15% | 80% | 500% | 7.5% / 12% / 62% |
| SUI | 3% | 20% | 80% | 500% | 13% / 19% / 69% |
| DEEP, WAL | 5% | 25% | 80% | 500% | 17.5% / 25% / 75% |

Ten points of utilization past the kink add 50 points of yearly interest, on loans already open too. `getMarginPoolInterestRate(coinKey)` returns the current borrow rate.

Lenders earn less than borrowers pay: **`supply rate = borrow rate × utilization × (1 − protocol spread)`** (`margin_pool.move:584-598`; the spread read 20%). For USDC at 80% that is 12% × 0.8 × 0.8 = 7.68%. No loan is possible past `getMarginPoolMaxUtilizationRate` (0.9 on every mainnet pool on 2027-01-02).

To lower the risk: stay well under the maximum leverage, alert on `riskRatio` against the threshold you read, keep collateral ready to deposit, set a stop-loss well above the liquidation price, and plan for a stale oracle: depositing base or quote collateral, borrowing and placing orders then abort, while `repayBase` / `repayQuote` read no oracle and still work with funds already in the manager.

## Spot and margin compared

| | Spot | Margin |
|---|---|---|
| Account | `BalanceManager`, which you own | `MarginManager`, a shared object that **wraps a `BalanceManager`** and holds its deposit, withdraw and trade capabilities (`margin_manager.move:78-91`) |
| Pools | One account for all pools | One manager is bound to one pool (isolated margin) |
| Orders | `deepBook.placeLimitOrder` → `pool` | `poolProxy.placeLimitOrder` → `pool_proxy_upgraded`, with risk checks |
| Borrowing | None | From one margin pool at a time: base or quote, not both |
| Oracle | Not used | Fresh Pyth price for base/quote deposits, borrowing and conditional orders; for withdrawing or ordering while in debt; every order also needs the stored current price. Repaying needs none |
| Withdrawing | Any time | Only above the withdraw threshold while in debt |
| Cost | Trading fee | Trading fee plus interest |
| Liquidation | Impossible | Permissionless below the threshold |

## Margin 2.0 breaking changes (@mysten/deepbook-v3 2.0.1, verified vs 2.0.1 d.mts / src; ids re-checked against 3.5.0 and on chain, Move-side lines against `v9.0.0`, on 2026-12-25)

Pyth shipped its upgraded Core as a *new* Sui package, so its `PriceInfoObject` is a different Move type that the frozen legacy margin entrypoints cannot accept. `deepbook_margin` added parallel modules (`margin_manager_upgraded`, `pool_proxy_upgraded`; `margin_liquidation::liquidate_{base,quote}_upgraded`) and **SDK 2.0 only calls the upgraded surface** — no legacy toggle.

- **TS signatures unchanged** — every `marginManager.*` / `poolProxy.*` / `marginTPSL.*` / `marginPool.*` method keeps its 1.6 shape; what changed is the Move target and the price object passed underneath. Code compiles, semantics differ.
- **`pythAccessToken` is effectively required.** New `DeepBookClientOptions.pythAccessToken?: string` (sent as `Authorization: Bearer`); `pyth?: PythConfig` gains `hermesEndpoint?` / `accessToken?` (`pythAccessToken` overrides `pyth.accessToken`; empty string = unset). Endpoint resolution: explicit `pyth.hermesEndpoint` → else token ⇒ `PYTH_UPGRADED_HERMES` (`https://pyth.dourolabs.app/hermes`) → else `DEEPBOOK_HERMES_PROXY` (currently `undefined`, proxy not deployed) → else **throws `ConfigurationError`**. Every margin call that refreshes a price hits this; oracle-free entrypoints (manager creation, repay, referral, cancel, staking, governance, getters) do not.
- **Hermes v2 only.** `SuiPriceServiceConnection` now fetches `/v2/updates/price/latest` and takes a second arg `config?: PriceServiceConnectionConfig { timeout?; httpRetries?; accessToken? }`. `new SuiPriceServiceConnection('https://hermes.pyth.network')` (v1 `/api/latest_vaas`) is no longer a supported path.
- **Package ids rotate; current ones are in `@mysten/deepbook-v3@3.5.0` `dist/utils/constants.mjs` (`mainnetPackageIds` lines 11-19, `testnetPackageIds` lines 2-10).** Never hardcode — read `dist/utils/constants.mjs` of the pinned version. The six package ids below were each the latest version of their package on chain on 2026-12-25 (read-only GraphQL), with the version shown.

  | Constant (3.5.0) | Mainnet | Testnet |
  |---|---|---|
  | `DEEPBOOK_PACKAGE_ID` (core) | `0xbca0cefe720330e7bb4f2283438b68de6a0e656688db4ac90d61e71fe6151fe8` (core v9) | `0x4b1c2a827983d8fa73f6dc366cfab23636ae52e81e499d8724b71408fe6a00a4` (v21) |
  | `MARGIN_PACKAGE_ID` | `0x40fa183b5602cd0f6c4d7b16c08766ad8d7d581608fbe3b2570fe72ab4f5625f` (deepbook_margin v8) | `0x0ad965f35189c7eca57d4718c8f5bf1b7f9f7eb4ced6d5b7aa6496a16d71e8d2` (v17) |
  | `MARGIN_V1` (original id) | `0x97d9473771b01f77b0940c589484184b49f6444627ec121314fae6a6d36fb86b` | `0xb8620c24c9ea1a4a41e79613d2b3d1d93648d1bb6f6b789a7c8f261c94110e4b` |
  | `MARGIN_REGISTRY_ID` | `0x0e40998b359a9ccbab22a98ed21bd4346abf19158bc7980c8291908086b3a742` | `0x48d7640dfae2c6e9ceeada197a7a1643984b5a24c55a0c6c023dac77e0339f75` |
  | `LIQUIDATION_PACKAGE_ID` | `0xd61f264aaf707285a712347fccfb8e905e99d7dc72a6bd1053829ddebf420c2b` (margin_liquidation v6) | `0x4f4916fc38892fe335a8aab45e3f42700060eb2d20f854607489ad88a88393a9` (v5) |

  `liquidateBase` / `liquidateQuote` have a mainnet target only from **2.0.1** (2.0.0 had none). The mainnet ids this section used to cite (`0x55ee8099…` margin v7, `0xba2b39c0…` liquidation v5) are the 2.0.x–2.6.4 values and are superseded. Core `deepbook` v9 is an in-place **upgrade** (same original id `0x2c8d603b…4809`, new published-at; `packages/deepbook/Published.toml:7-9` @ `v9.0.0`), so type tags keep the original id while Move-call targets use `DEEPBOOK_PACKAGE_ID`; an admin had to `enable_version(9)` (`CURRENT_VERSION` 8 → 9); the core `Registry`'s `allowed_versions` read on 2026-12-25 includes 9 (mainnet {2, 8, 9}; testnet {1-6, 8, 9}).
- **New exports**: `PYTH_UPGRADED_HERMES`, `DEEPBOOK_HERMES_PROXY`, `type PythConfig`, `type PriceServiceConnectionConfig`, `ConfigurationError`; `DeepBookConfig.getFeedId(coinKey)` / `getPriceInfoObjectId(coinKey)`.
- **Legacy-Pyth entrypoints abort; the `_upgraded` modules are the live surface.** In `MystenLabs/deepbookv3` at `v9.0.0`, the legacy-oracle `margin_manager` entrypoints (`add_conditional_order`, `execute_conditional_orders_v2`, …) and `pool_proxy::update_current_price` are now bodies of `abort EDeprecatedUseUpgradedPyth` (`margin_manager.move:71` const = 22, aborts at `:190, :252, :270, :399, …`; `pool_proxy.move:42` const = 10, `:50-57`). The older `pool_proxy::place_{limit,market,reduce_only_*}_order` abort `EDeprecatedUseV2` (`pool_proxy.move:86-154`) — use `pool_proxy_upgraded::place_*_order_v2`. The live oracle surface is `margin_manager_upgraded` (`add_conditional_order`, `execute_conditional_orders_v2` / `_v3`, `deposit`, `withdraw`, `borrow_base` / `_quote`, `liquidate`, `risk_ratio*`, `manager_state(s)`) and `pool_proxy_upgraded` (`update_current_price`, `place_*_order_v2`, `place_*_and_repay_loan`). The SDK (≥ 2.0) only calls the upgraded surface; **raw Move / hand-built `moveCall` code on the legacy signatures breaks** once the margin version carrying them is disabled. Source `MARGIN_VERSION` is 8 at `main` (`helper/margin_constants.move:14` @ `main`), 5 → 8 across v8.0.0 → v9.0.0 (the `v9.0.0` tag's own `Published.toml` still records mainnet margin v7 — the tag lags the deployment record).
- **Runtime precondition**: the target network's `deepbook_margin` must have the upgraded modules published *and* `MARGIN_VERSION` enabled in `MarginRegistry`, else every entrypoint aborts `EPackageVersionDisabled`. Read on 2026-12-25, the registry's `allowed_versions` was {5, 8} on mainnet and {6, 7, 8} on testnet; admin-mutable.
- **Behaviour changes in the v9 source line** (read from the `v9.0.0` diff, not exercised on chain): pool utilization is capped at 100% and `borrow` also asserts `total_borrow <= total_supply`; `true_interest_rate` is rescaled by borrow/supply when borrow ≥ supply; the liquidation bad-debt write-off uses `saturating_sub` (no abort at zero); `register_deepbook_pool` asserts `default_price_tolerance + 1 <= liquidation_risk_ratio` (`EPriceToleranceExceedsLiquidationBuffer` = 24); triggered-but-unfillable conditional orders stay queued rather than cancel (`packages/deepbook_margin/README.md:51-57`). APR readers and liquidation bots will see different numbers than on 2.x-era packages.
- Peer: `@mysten/sui ^3.2.0` at `@mysten/deepbook-v3@3.5.0` (2.0.1 declared `^2.26.2`).

## Margin v6 additions (@mysten/deepbook-v3 ≥ 1.6.0, verified vs 1.6.3 d.mts; signatures unchanged in 2.0.1; method names still present in 3.5.0)

- **Order + repay in one call** (`poolProxy`): `placeMarketOrderAndRepayLoan(params)`, `placeReduceOnlyLimitOrderAndRepayLoan(...)`, `placeReduceOnlyMarketOrderAndRepayLoan(...)` — close/reduce a position and repay the loan in a single PTB leg instead of composing order + `repayBase`/`repayQuote` manually.
- **TPSL batch execution v3** (`marginTPSL`): `executeConditionalOrdersV3(managerAddress, poolKey, maxOrdersToExecute)`.
- **Admin risk knob** (`marginAdmin`): `setMinOpenRiskRatio(poolKey, minOpenRiskRatio)`; readable via `marginRegistry.minOpenRiskRatio`.
- Repay is split by initiator: `marginManager.repayBase/repayQuote` (manager-initiated) vs `marginLiquidations.liquidateBase/liquidateQuote` (liquidator-initiated) — don't conflate the two families.
- **Package IDs rotate across versions** (testnet: 1.5.9→1.6.3 changed `DEEPBOOK_PACKAGE_ID`, the `MARGIN_*` group, `MARGIN_REGISTRY_ID`; **mainnet**: 2.0.x and again 2.6.4 → 3.1.2 changed `DEEPBOOK_PACKAGE_ID`, `MARGIN_PACKAGE_ID` and `LIQUIDATION_PACKAGE_ID`; `constants.mjs` is byte-identical from 3.1.2 to 3.5.0): don't hardcode — read `dist/utils/constants.mjs` of the pinned version.

## Margin pitfalls

- Pyth price feeds have a max age (`PRICE_INFO_OBJECT_MAX_AGE_MS`). Stale feeds → reverted orders. Always refresh in the same PTB.
- (2.0+) Refreshing needs `pythAccessToken` on the `DeepBookClient`; without it the SDK throws `ConfigurationError` before any transaction is built.
- Interest accrues continuously; `borrow()` returns shares, not a fixed amount.
- TPSL triggers are *permissionless* — any keeper can fire them once the condition is met. Don't rely on yourself being the executor.

## Margin-specific mistakes

❌ **Importing Pyth from `@pythnetwork/pyth-sui-js`**
- **Problem:** Mismatched types vs. what `MarginManagerContract` expects; extra dependency.
- **Fix:** `import { SuiPythClient, SuiPriceServiceConnection } from '@mysten/deepbook-v3'` — the DeepBook SDK re-exports the Pyth pieces wired to its own config (`mainnetPythConfigs`, `testnetPythConfigs`). On 2.0+ construct it as `new SuiPriceServiceConnection(PYTH_UPGRADED_HERMES, { accessToken })` — not against `hermes.pyth.network`, whose v1 path the SDK no longer calls.

❌ **Building margin without refreshing Pyth in the same PTB**
- **Problem:** Health check uses a stale price object; transaction reverts on `EPriceTooOld`.
- **Fix:** Include `pythClient.updatePriceFeeds(...)` (or SDK equivalent) in the same Transaction as the margin op. The update data comes from the keyed Hermes, so this needs `pythAccessToken` on 2.0+.

❌ **Passing `amount = 0` to `repayBase`/`repayQuote` (≤1.5.8)**
- **Problem:** a truthy guard treats `0` like "amount omitted" (`Option::None`), which the contract interprets as **repay the full debt** — the opposite of a no-op.
- **Fix:** never pass `0` to mean "nothing to repay" — skip the call instead. Omit the amount (or pass `undefined`) when you *want* full repayment. Fixed in `@mysten/deepbook-v3` 1.5.9 (guard is now `amount !== undefined`, so `0` repays zero).

❌ **Assuming TPSL is your private executor**
- **Problem:** Trigger fires when *anyone* sees the condition met; treating it like a private cron leads to surprises.
- **Fix:** Design with permissionless execution in mind — pre-fund the TPSL leg's collateral, expect external keepers to fire.

## Margin best practice

- **Pyth freshness for margin.** Refresh price-info objects in the same PTB that opens/modifies a margin position.

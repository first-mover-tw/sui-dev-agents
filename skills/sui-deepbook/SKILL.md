---
name: sui-deepbook
description: Use when integrating DeepBook V3 — SUI's native CLOB DEX, margin trading, prediction markets, or DEEP-token fee mechanics. Triggers on "DeepBook", "DBv3", "BalanceManager", "DEEP token", "order book", "CLOB", "limit order", "market order", "Pool", "margin trading", "perpetuals on Sui", "leverage", "TPSL", "take-profit / stop-loss", "flash loan on Sui", "prediction market", "predict", "DeepBook indexer", "Pyth price feed", "permissionless pool", or any on-chain trading / DEX / market-making integration on SUI. Use even when the user only says "I need an orderbook on Sui" or mentions building a DEX without naming DeepBook — DeepBook V3 is the canonical answer.
---

# SUI DeepBook V3 Integration

**Canonical CLOB DEX, margin engine, and prediction-market substrate on SUI.**

## SDK Versions

Targets: `@mysten/deepbook-v3` 3.5.0 (^3.5.0), `@mysten/sui` 3.2.0 (^3.2.0). Tested: 2026-12-25.

**Compatibility notes:** Use `@mysten/deepbook-v3` (V3 — current). The legacy `@mysten/deepbook` / `clob_v2` packages are deprecated and **not** what you want. **`@mysten/deepbook-v3` 2.0 is a breaking major for margin only** — spot CLOB, `BalanceManager`, flash loans and governance are unchanged. Margin now targets Pyth's upgraded Core (new `deepbook_margin` modules `margin_manager_upgraded` / `pool_proxy_upgraded`, `margin_liquidation` `liquidate_*_upgraded`; no legacy switch), whose Hermes endpoint (`PYTH_UPGRADED_HERMES = https://pyth.dourolabs.app/hermes`, Hermes v2 `/v2/updates/price/latest`) answers 401 without a bearer token. Pass `pythAccessToken` to `DeepBookClient` (or `pyth: { ...mainnetPythConfigs, accessToken }` / a self-credentialed `pyth.hermesEndpoint`) — any margin call that pushes a price update otherwise throws `ConfigurationError`. TS method signatures are unchanged; mainnet `MARGIN_PACKAGE_ID` / `LIQUIDATION_PACKAGE_ID` changed (2.0.0 has no mainnet target for `liquidateBase`/`liquidateQuote`, so **2.0.1 is the floor**; this skill pins 3.5.0). See [references/margin.md](references/margin.md).

## V3 vs V2 — what changed

V3 is a clean break from V2. If you've used V2 (`deepbook::clob_v2`, `AccountCap`, custodian), forget the mental model:

| Concern | V2 (legacy) | V3 (current) |
|---|---|---|
| Account model | `AccountCap` per pool, custodian-owned funds | **`BalanceManager`** — one shared object holds all your funds, scoped via `TradeCap` / `DepositCap` / `WithdrawCap` |
| Fees | Paid in base/quote | Paid in **DEEP**, or in the input token at 1.25x the fee rate (no staker discount) with `payWithDeep: false` (any pool) |
| Pool creation | Permissioned | **Permissionless** (`createPermissionlessPool`) — burn DEEP as creation fee |
| Margin / leverage | n/a | First-class: `MarginManager`, `MarginPool`, liquidations, Pyth oracles |
| Order primitives | `place_limit_order` only | Limit + Market + IOC + FOK + Post-Only + Self-matching policies + TPSL conditional orders |
| Move modules | `deepbook::clob_v2` | `deepbook::pool`, `deepbook::balance_manager`, `margin::*` |

**Do not** mix V2 and V3 examples in the same codebase. The Move modules, object types, and SDK packages are entirely separate.

## Core architecture

```
┌─────────────────┐         ┌──────────────┐
│ BalanceManager  │◄────────┤  TradeCap    │  (delegate trading without giving up funds)
│  (shared obj)   │         └──────────────┘
│  • Base coins   │
│  • Quote coins  │         ┌──────────────┐
│  • DEEP         │◄────────┤  TradeProof  │  (per-tx capability, generated from cap)
└────────┬────────┘         └──────────────┘
         │
         │  attached to every order via TradeProof
         ▼
┌─────────────────┐
│      Pool       │  baseCoin / quoteCoin, tick_size, lot_size, min_size
│  (shared obj)   │  CLOB matching engine, DEEP fee escrow
└─────────────────┘
```

**Mental model:** `BalanceManager` is your wallet; `Pool` is the order book. Every order references a `BalanceManager` via a `TradeProof`. You can grant `TradeCap` to a market-making bot (up to ~1,000 authorized traders per BM) without exposing withdrawal rights.

**Fee economics:** Paying with DEEP gives a fee discount (canonically ~20% — verify current rate); DEEP stakers earn maker rebates, and can propose per-pool fee parameters and vote on them.

**Pool internals:** A `Pool` is split into `Book` (matching), `State` (governance/fee params), and `Vault` (settlement). `PoolRegistry` enforces a single pool per `(Base, Quote)` pair — no fragmented liquidity.

## Quick start (TypeScript SDK)

### 1. Initialize the client

**Client choice (read this — do not skip):** `@mysten/sui` v2 **removed** `SuiClient` and `getFullnodeUrl`. Use `SuiGrpcClient` from `@mysten/sui/grpc`. JSON-RPC is shut off on public fullnodes (permanent deactivation landed 2026-07-31). Any code you write using `new SuiClient(...)` or `getFullnodeUrl(...)` is wrong on the current SDK and will not type-check.

```typescript
import { SuiGrpcClient } from '@mysten/sui/grpc';
import { DeepBookClient } from '@mysten/deepbook-v3';
import { Transaction } from '@mysten/sui/transactions';

const suiClient = new SuiGrpcClient({
  network: 'mainnet',
  baseUrl: 'https://fullnode.mainnet.sui.io:443',
});

const dbClient = new DeepBookClient({
  client: suiClient,
  address: '0xYOUR_ADDRESS',
  network: 'mainnet',
  // Required for margin flows on 2.0+ (Pyth upgraded-Core Hermes needs a bearer
  // token). Spot-only clients can omit it. Supply at runtime — never commit it.
  pythAccessToken: 'YOUR_PYTH_ACCESS_TOKEN', // read from env at runtime
  // Optional: register your own BalanceManager so SDK helpers resolve by key
  balanceManagers: {
    MY_BM: { address: '0xYOUR_BALANCE_MANAGER_ID' },
  },
});
```

The SDK ships mainnet/testnet pool maps (`SUI_USDC`, `DEEP_USDC`, `DEEP_SUI`, …) and package IDs — you don't hard-code them.

### 2. Create a BalanceManager (one-time)

```typescript
// @check:skip — fragment, continues from Quick Start §1
const tx = new Transaction();
tx.add(dbClient.balanceManager.createAndShareBalanceManager());
// Sign + execute, then grab the new shared object ID from object changes
// and feed it back into DeepBookClient as `balanceManagers.MY_BM.address`.
```

If you want to delegate trading: use `createBalanceManagerWithOwner(owner)` and mint a `TradeCap` separately (`balanceManager.mintTradeCap`).

### 3. Deposit funds

```typescript
// @check:skip — fragment, continues from Quick Start §1
const tx = new Transaction();
tx.add(dbClient.balanceManager.depositIntoManager('MY_BM', 'SUI', 1.5));
tx.add(dbClient.balanceManager.depositIntoManager('MY_BM', 'DEEP', 10)); // fee fuel
```

Quantities are **human-readable** (1.5 SUI, not 1_500_000_000 MIST). The SDK applies coin `scalar` from its `CoinMap`.

### 4. Place a limit order

```typescript
// @check:skip — fragment, continues from Quick Start §1
import { OrderType, SelfMatchingOptions } from '@mysten/deepbook-v3';

const tx = new Transaction();
tx.add(
  dbClient.deepBook.placeLimitOrder({
    poolKey: 'SUI_USDC',
    balanceManagerKey: 'MY_BM',
    clientOrderId: '1001',         // your tracking ID: a u64 as a string, not a label
    price: 2.15,                    // quote per base, human units
    quantity: 10,                   // base units, human
    isBid: true,                    // true = buy SUI
    orderType: OrderType.POST_ONLY, // maker-only; ABORTS (EPOSTOrderCrossesOrderbook) if it would cross
    selfMatchingOption: SelfMatchingOptions.CANCEL_TAKER,
    payWithDeep: true,              // pay the fee in DEEP (cheaper than the input-token path)
  }),
);
```

`PlaceLimitOrderParams` (from `@mysten/deepbook-v3`):
- `poolKey`, `balanceManagerKey` — string keys into your configured maps
- `clientOrderId` — a **numeric** string: the SDK calls `BigInt(clientOrderId)`, so a label such as `'order-1'` throws. Surfaces in events for your reconciliation
- `price`, `quantity` — `number | bigint`, human units (SDK rescales). `price` must be a multiple of the pool's tick size and `quantity` a multiple of its lot size and at least its minimum size, or the order aborts; read them with `dbClient.poolBookParams(poolKey)`
- `isBid` — `true` buy base / `false` sell base
- `expiration?` — epoch ms; defaults to `MAX_TIMESTAMP`
- `orderType?` — `NO_RESTRICTION | IMMEDIATE_OR_CANCEL | FILL_OR_KILL | POST_ONLY` (`POST_ONLY` **aborts the transaction** with `EPOSTOrderCrossesOrderbook` when the order would cross — nothing is placed, nothing is cancelled; `packages/deepbook/sources/book/order_info.move:435` @ `v9.0.0`)
- `selfMatchingOption?` — `SELF_MATCHING_ALLOWED | CANCEL_TAKER | CANCEL_MAKER`
- `payWithDeep?` — `true` (default) uses DEEP fee path

**Fee path.** `payWithDeep: false` works on any pool: the fee is taken from the input token (quote for a bid, base for an ask) at 1.25x the fee rate (`FEE_PENALTY_MULTIPLIER`), so fund the `BalanceManager` for quantity plus fee (`packages/deepbook/sources/vault/deep_price.move:90-119`, `helper/constants.move:18` @ `v9.0.0`). Whitelisted pools charge no fee either way. You also lose the staker taker-fee discount: the half rate needs your volume, valued in DEEP at the order's DEEP price, to reach `stake_required`, and that price is 0 on this path, so a discounted staker goes from 0.5x to 1.25x (`state/trade_params.move:29-42`, `state/state.move:133-145` @ `v9.0.0`). Swaps differ: `swapExactBaseForQuote` / `swapExactQuoteForBase` / `swapExactQuantity` take the input-token path when the DEEP coin is zero (`deepAmount: 0`; `pool.move:425` @ `v9.0.0`), while the `…WithManager` swaps always pay in DEEP (`pool.move:520` @ `v9.0.0`). SDK 3.5.0 adds no pool restriction of its own.

### 5. Place a market order

```typescript
// @check:skip — fragment, continues from §4
tx.add(
  dbClient.deepBook.placeMarketOrder({
    poolKey: 'SUI_USDC',
    balanceManagerKey: 'MY_BM',
    clientOrderId: '2001',
    quantity: 5,
    isBid: true,
    payWithDeep: true,
  }),
);
```

### 6. Cancel / modify

```typescript
// @check:skip — fragment, continues from §4
tx.add(dbClient.deepBook.cancelOrder('SUI_USDC', 'MY_BM', orderId));
tx.add(dbClient.deepBook.cancelAllOrders('SUI_USDC', 'MY_BM'));
tx.add(dbClient.deepBook.modifyOrder('SUI_USDC', 'MY_BM', orderId, newQuantity));
```

### 7. Read state (off-chain queries)

```typescript
// @check:skip — fragment, continues from Quick Start §1
// Top-of-book + depth
const mid = await dbClient.midPrice('SUI_USDC');
const { bids, asks } = await dbClient.getLevel2Range('SUI_USDC', 2.0, 2.30, true);

// Account view
const balances = await dbClient.checkManagerBalance('MY_BM', 'SUI');
const openOrders = await dbClient.accountOpenOrders('SUI_USDC', 'MY_BM');

// Quote a hypothetical fill
const out = await dbClient.getQuoteQuantityOut('SUI_USDC', 10);
```

All read methods are on the `DeepBookClient` instance and are async (`Promise<...>`). They route through devInspect / RPC — no signing needed.

## Move side (writing your own integration module)

DeepBook is **not** an implicit dependency. Declare it explicitly:

```toml
[dependencies]
deepbook = { r.mvr = "@deepbook/core" }
```

Use the MVR name, not a `git`/`rev = "main"` dependency (a floating `main` pulls whatever upstream merged, not the deployed package). `@deepbook/core` resolves on the MVR registry (`GET https://mainnet.mvr.mystenlabs.com/v1/names/@deepbook/core` → HTTP 200 on 2026-12-25), and the official `MystenLabs/skills` `deepbook-move` skill uses the same MVR name, but spells it `{ mvr = "@deepbook/core" }`, which does not parse on `sui` 1.86.1 (`Invalid dependency; dependencies must have exactly one of the following fields: system, git, r.<resolver>, local, or on-chain`); the `r.mvr` form above builds there (`sui move build -e mainnet` printed `INCLUDING DEPENDENCY deepbook`). Do **not** also list `Sui` / `Token` framework git dependencies: the Sui framework is an implicit dependency of the toolchain, and DeepBook's own `Move.toml` pulls its `token` package (`packages/deepbook/Move.toml` @ `v9.0.0`).

Minimal Move call (most teams should use the SDK instead — direct Move integration is for protocol composability):

```move
use deepbook::pool::Pool;
use deepbook::balance_manager::{BalanceManager, TradeProof};
use token::deep::DEEP;
use sui::clock::Clock;

public fun place_bid<Base, Quote>(
    pool: &mut Pool<Base, Quote>,
    manager: &mut BalanceManager,
    proof: &TradeProof,
    client_order_id: u64,
    price: u64,            // scaled, see FLOAT_SCALAR
    quantity: u64,         // scaled to base coin decimals
    expire_timestamp: u64,
    clock: &Clock,
    ctx: &mut TxContext,
) {
    deepbook::pool::place_limit_order<Base, Quote>(
        pool,
        manager,
        proof,
        client_order_id,
        0,                  // NO_RESTRICTION
        0,                  // SELF_MATCHING_ALLOWED
        price,
        quantity,
        true,               // is_bid
        true,               // pay_with_deep
        expire_timestamp,
        clock,
        ctx,
    );
}
```

For the full signature, the order-type constants, swaps without a `BalanceManager`, **flash loans**, `TradeCap` delegation and the common integration mistakes, see **[references/move.md](references/move.md)**. The type arguments must match the pool's own base/quote order.

## SDK subpaths — `/account`, `/sessions`, `/predict` (subpaths exist from deepbook-v3 2.1.3; this skill's Predict content targets 3.5.0 — 3.1.2 and earlier address retired Predict packages)

The 2.1.x line consolidated the separate DeepBook SDKs into subpaths of `@mysten/deepbook-v3`. (The changesets are labelled 2.1.0–2.1.2, but npm went straight from 2.0.1 to **2.1.3** — `npm i @mysten/deepbook-v3@2.1.0` fails with `ETARGET` / "No matching version found". Pin 2.1.3 or later.) **The package root is unchanged** between 2.0.1 and 2.6.4. Verified 2026-09-30 by packing 2.0.1 and 2.6.4 and diffing `dist/`: `dist/utils/constants.mjs` (every hardcoded package id, coin/pool map) is byte-identical, and so are the root barrel `dist/index.d.mts` (same export list) and `dist/client.d.mts` (`DeepBookClient`, incl. `getAccountOrderDetails`) — but a barrel proves nothing alone, so the files it re-exports were diffed too: every root-reachable `.d.mts` is identical except alias renumbering (`_mysten_sui_bcs47` → `_mysten_sui_bcs477`, …), plus `contracts/utils/index.d.mts`, which is purely additive (`MoveTuple`, `ConfigValue`, `RawTransactionArgument`). The only runtime (`.mjs`) diff is a dropped side-effect-free `import "./types/bcs.mjs"` in `dist/index.mjs` and the three `dist/queries/*Queries.mjs` (its target is `export {}`; 2.0.1's `exports` map has only `.`, so consumers cannot import it). No non-additive type change on the root surface was found between 2.0.1 and 2.6.4. New in 2.6.4: `@mysten/sui` peer range `^2.33.1` (2.0.1: `^2.26.2`). Subpaths are separate module graphs, so importing one loads no spot or margin code (the package is also `sideEffects: false` now). **That 2.x-era diff does not carry over to 3.x**: 3.1.2's `dist/utils/constants.mjs` differs from 2.6.4's — core, margin and liquidation package ids rotated on both networks (e.g. mainnet `DEEPBOOK_PACKAGE_ID` `0x0e735f8c…` → `0xbca0cefe…`, `MARGIN_PACKAGE_ID` `0x55ee8099…` → `0x40fa183b…`; diffed 2026-12-05) — and the root barrel was not re-diffed between 2.6.4 and 3.1.2. From 3.1.2 to 3.5.0 the root surface is unchanged (diffed 2026-12-25: `dist/utils/constants.mjs` byte-identical, other root-reachable files differ only in import-alias numbering).

| Subpath | What it is | Status |
|---|---|---|
| `@mysten/deepbook-v3/account` | The shared on-chain **account primitive** (`AccountContract`, generated `account` bindings, `Account` / `AccountWrapper` BCS structs). DeepBook's core account wrapper and DeepBook Predict both build on it. | testnet + mainnet ids (2.3.0+) |
| `@mysten/deepbook-v3/sessions` | Time-limited trading **sessions** over a canonical Account (`SessionsContract`). | testnet + mainnet ids (2.3.0+) |
| `@mysten/deepbook-v3/predict` | **DeepBook Predict** — a `PredictClient`, normally installed as a client extension (`$extend(predict({network}))`, then `client.predict.{tx,read,decode}`), covering quotes, queued mints / early sells (`enqueue*`, `plan*`, `waitForOutcome`), `payOpen` / `claimParked` for queue payouts, PLP requests and a client-side board pricer. | testnet + mainnet ids (2.3.0+) |

Two standalone packages are **superseded** and formally `npm deprecate`d, so installing either now emits a warning: `@mysten/deepbook-account` (final release 0.1.0, *"Deprecated: use @mysten/deepbook-v3/account instead."*) and `@mysten/deepbook-predict` (0.3.0, *"…use @mysten/deepbook-v3/predict instead."*). Both keep working but will not be updated.

**Name collision worth knowing:** `Account` exported from the package root is `@deepbook/core::account::Account`. The account primitive's `Account` is a *different type*, reachable only from `/account`.

Deployed ids come from a generated deploy manifest shared by all three subpaths, so they cannot drift apart across a redeploy: `getAccountConfig(network)` / `getSessionsConfig(network)` / `getConfig(network)`, with `getDeployment(network)` reporting which deployment and source commit the ids came from. **They throw on an unrecorded network rather than returning placeholder ids** — testnet and mainnet are recorded as of 2.3.0 (`dist/account.mjs:22-24`, `dist/deployments/index.mjs:14-18`, 2.6.4); anything else throws. For your own deployment, pass ids to the contract class directly.

### Sessions — the authorization surface

An Account owner authorizes an **ephemeral address** to act for the Account until a fixed expiry. The session key **never holds a reusable `Auth`** (each wrapper mints app authorization internally and consumes it in the same call), it cannot withdraw to an address, cannot grant or revoke sessions, and cannot outlive its expiry.

**But treat a session key as authority over everything the Account holds.** The spot wrappers take a caller-chosen `Pool` from an admin allowlist in `SessionsConfig` (`place_limit_order` / `place_market_order` abort `session_config::EPoolNotAllowed` otherwise; `packages/sessions/sources/sessions.move:239-309`, `session_config.move:127-134` @ `sessions-v5.0.0`) and pull the account's **entire** Base, Quote and DEEP balance — stored *plus* unsettled — into the embedded manager for the duration of the call, with the price also supplied by the caller. Nothing caps notional or bounds loss to adverse pricing. The SDK 3.5.0 class doc predates the allowlist and is stale on pool reach (`dist/sessions.d.mts:134-137`). Read the list with `sessionConfigMoveCalls.allowedPools` (25 pools on mainnet, 7 on testnet, read on chain 2026-12-25); cancels and settled withdrawals work on any pool. **The allowlist covers spot orders only:** the Predict `enqueue*` wrappers never check it and can spend the account's USDC on any market (`assert_pool_allowed` appears only at `sessions.move:258,297`; `enqueue_*` at `:523-927`). Fund an ephemeral-session Account accordingly; do not hand a session key to something you would not hand the whole Account to.

Operationally: an admin must have authorized `SessionsApp` on the account registry, or the **trading** wrappers abort with `EAppNotAuthorized` (`authorizeSession` / `revokeSession` / `sessionExpirationMs` use owner or no auth and keep working). And `deauthorize_app` **does not clear `SessionsData`** — re-authorizing revives every still-unexpired grant at once. It is a pause, not a kill switch; revoke the grants themselves.

Hard limits, straight from the declarations (`dist/sessions.d.mts:112-114`; the `720 * 60 * 60 * 1000` literal is in `dist/sessions.mjs:42`):

- `MAX_SESSION_DURATION_MS` = 30 days (`720 * 60 * 60 * 1000`); `durationMs` must be `> 0` and `<=` this.
- `MAX_SESSIONS_PER_ACCOUNT` = **20** distinct addresses. **Expired grants keep occupying slots** — revoke or overwrite, or you hit the cap with dead sessions.
- A grant is dead **at** its `expiresAtMs` (strict `<`).
- There is **no bulk on-chain read** of an Account's grants: derive the field id (`deriveSessionsFieldId`), fetch the object, then decode client-side with the *static* methods `SessionsContract.decodeSessions(contents)`, `.activeSessions(grants, nowMs)` and `.expiredSessions(grants, nowMs)` (`dist/sessions.d.mts:383-396`) — statics on the class, not free functions.
- To reclaim slots, use **`expiredSessions`**, not a hand-rolled filter. `nowMs > expiresAtMs` looks equivalent but leaves the grant expiring exactly *at* `nowMs` occupying a slot forever (the SDK's own warning); `expiredSessions` uses `>=` to match the strict-`<` liveness rule.

`SessionsContract` covers `authorizeSession` / `revokeSession` / `sessionExpirationMs` plus the Predict wrappers. For trading use the queued wrappers `enqueueExactQuantity`, `enqueueExactAmount`, `enqueueExactCost`, `enqueueRedeemOpen` (`dist/sessions.d.mts:330-367`, target type `SessionsQueuedOrderTarget`). The immediate wrappers `mintExactQuantity`, `mintExactAmount`, `mintExactCost`, `redeemLive` are `@deprecated` — they always abort (`EDelayedExecutionRequired`) through Predict v4 (`dist/sessions.d.mts:240-303`); `redeemSettled` (`:318`) pays only positions the immediate path left in the account, and Predict v5 retires it as well (upstream `delayed-execution.md` @ `predict-v6.0.0`). The recorded Sessions package ids are in `dist/deployments/{testnet,mainnet}.mjs:23` (3.5.0: testnet `0x73dabcef…`, package v10; mainnet `0x10730ed7…`, v5; originals as `sessionsPackageIdV1`; full ids in references/predict.md). `SessionsConfig.version_watermark` read 5 on both on 2026-12-25, so on older Sessions packages authorizing, approving a builder and trading abort; `revoke_session` and `session_expiration_ms` are not version-gated, so revoking still works from an old SDK. End-to-end session use is unverified (no transaction was sent). The **spot** session wrappers are generated and reachable through `sessionsMoveCalls`, but are **not** wrapped on `SessionsContract` — the spot-over-Account workflow is not modelled yet.

**Builder codes on session orders:** the queued wrappers take `builder: { codeId, feePerContract }`, but only for a code the Account owner approved with `approveSessionBuilder({ wrapperId, session, codeId, maxFeePerContract })` after `authorizeSession`; otherwise `EBuilderNotApproved` / `EBuilderFeeAboveApproved`. `sessionBuilder({ wrapperId, session })` reads the approval (`dist/sessions.d.mts:92-109,190-216`; `sessions.move:41-42,186` @ `sessions-v5.0.0`). Both fees are 1e9-scaled shares of the $1 payout (`50_000_000` = 5 cents). Re-authorizing a session keeps its approval; only `revokeSession` clears it (`sessions.move:143-147`), so revoke to withdraw one.

### Predict deployment ids moved under an unchanged name — assert the package id

`@mysten/deepbook-v3/predict` 3.5.0 addresses deployment **`deepbook-predict-testnet`** (`dist/deployments/testnet.mjs:3-8`, source commit `4d752fb8`) and **`deepbook-predict-mainnet`** (`dist/deployments/mainnet.mjs:3-8`, `7b169bde`). Those two labels are **identical in 2.6.4, 3.1.2 and 3.5.0**, yet the Move-call target moved at each step (testnet `packages.predict` `0x30a03c…` → 3.5.0's `0xa875282f…`, mainnet `0x1cacb9…` → `0x28d67af3…`), so neither the name nor `sourceCommit` detects drift — and an upgrade never changes `sourceCommit` at all. SDK 2.2.0 moved testnet off `predict-testnet-8-21` to a separate deployment, and 2.5.0 redeployed it again under the same name (CHANGELOG 2.2.0, 2.5.0): ids from SDK 2.2–2.4 are dead. **SDK floor for Predict trading: testnet ≥ 3.2.0, mainnet ≥ 3.4.0** (use 3.5.0); 3.1.2 is retired on both (`read.executionMode()` returns `retired`). Assert the **package id** at startup (`getDeployment` returns labels only; the ids come from `getConfig`). The assertion catches SDK drift in `packages.predict` only, not `predictOrders` or sessions, and not on-chain retirement; for that require `await client.predict.read.executionMode() === 'delayed'`:

```typescript
import { getConfig } from '@mysten/deepbook-v3/predict';

// packages.predict of @mysten/deepbook-v3@3.5.0 (dist/deployments/*.mjs). Update on every SDK bump.
const EXPECTED = {
  testnet: '0xa875282fb67b3e120e664328b8eefd35c898b79a41dc0261b1fba869c1081a2e',
  mainnet: '0x28d67af320c2d0a31463518780be98e65e734e280492054286ef9075aef6aebb',
} as const;

for (const network of ['testnet', 'mainnet'] as const) {
  const actual = getConfig(network).packages.predict;
  if (actual !== EXPECTED[network]) throw new Error(`${network}: ${actual}`);
}
```

Predict **trading is queued (delayed execution) from code `current_version` 4** (code version 6 on both networks; package versions are a different scale: mainnet v6, testnet v11 — `packages/predict/Published.toml` @ `predict-v6.0.0`, matching the latest package on chain 2026-12-25), and the immediate `mint` / `mintAmount` / `mintCost` / `redeem` builders abort with `EDelayedExecutionRequired`, and so does **`tx.claimSettled`** (it builds `redeem_settled`, unconditionally aborting at `predict-v6.0.0`; the 3.5.0 docstring calling it "unchanged by delayed execution" is stale). Use `read.planMint` → `tx.enqueuePlan` → `read.waitForOutcome` (see references/predict.md).

This design is a **restructure** of the older `predict-testnet-4-16` design, not a version bump: the market root is a per-expiry shared `ExpiryMarket`, USDC custody is the shared `account` package's `Account`, while a filled queued order is an **Open record in the market's `MarketQueue`** (not a `PredictData` position; `read.positions(owner)` does not list it — only positions from the retired immediate path live in the account), and the SVI oracle moved out into the separate **`propbook`** package — so `PredictManager` and `OracleSVI` no longer exist as `deepbook_predict` types. You still wire the oracle in: `PredictPackages.propbook`, `PredictConfig.objects.oracleRegistry`, and per underlying (`PredictConfig.underlyings` is a `Record` keyed by symbol, not an array) `blockScholesSviStore` / `blockScholesValueStore` / `pythFeed`. Mints and early sells are queued orders (`deepbook_predict_orders::queue::enqueue_*`) priced at Pyth's signed price for the order's τ — not a same-PTB `load_live_pricer` + `mint_exact_*`. Collateral is `quoteCoinType` — `…::usdc::USDC` on both networks (Circle native USDC on mainnet; a mintable test coin that *displays* as DUSDC on testnet) — so read the type from the config, never assume a symbol. Full model, entry points and pitfalls: **[references/predict.md](references/predict.md)**.

### Predict config change (2.1.x → 2.6)

`PredictConfig` gains two **required** fields — `coinTypes` (`plp`, `deep`) and `units` (`positionLotSize`, `fixedPointScale`, `quoteCoinDecimals`, `positionQuantityDecimals`). Consumers using the shipped `getConfig(network)` / `TESTNET_CONFIG` are unaffected; anyone hand-building a config for their own deployment must add both. Since 2.6.0 there is also an optional `packages.predictV1` (`dist/predict/config/types.d.mts:17`) and `SessionsConfig.sessionsPackageIdV1` (`dist/sessions.d.mts:20`): the original package ids that struct/event types and dynamic-field keys keep after an upgrade, while `packages.predict` / `sessionsPackageId` are the latest call targets. Supply them for any upgraded deployment — omitted, they fall back to the latest id, which is only correct for a never-upgraded package. Since the delayed-execution upgrade the config also records `packages.predictDelayedExecution`, `predictOrders` / `predictOrdersV1`, `predictMath`, `predictUnderlyingFees`, `predictCurrentVersion` / `predictOrdersCurrentVersion`, and `objects.orderDesk` / `objects.queueRegistry` (`dist/predict/config/types.d.mts`, `dist/predict/config/{testnet,mainnet}.mjs`). The queued-order builders throw `PredictInputError` on a custom config that omits them.

## Margin trading

DeepBook Margin adds leverage on top of any CLOB pool via separate objects
(`MarginManager`, `MarginPool`, `PoolProxy`, Pyth oracles, `MarginTPSL`). For the
full setup → borrow → place-margin-order → TPSL flow, risk thresholds and liquidation,
leverage and interest math, spot vs margin, and pitfalls, see **[references/margin.md](references/margin.md)**.

## DeepBook Indexer

Off-chain REST service for historical / aggregate data (OHLCV, volume, trade
history, orderbook snapshots) that you can't cheaply derive from live RPC. Live
state (current depth, your open orders) → SDK; historical / aggregates → indexer.
For endpoints and the full indexer-vs-SDK guidance, see
**[references/indexer.md](references/indexer.md)**.

## DeepBook Predict

Expiry-based prediction markets — a **separate** Move package, NOT the CLOB (no Pool /
BalanceManager / order book; trades price against an LP vault). Testnet and mainnet deployments are
both recorded in `@mysten/deepbook-v3` 3.5.0 and both run the **queued (delayed-execution)** trading
line: mints and early sells are placed with `enqueue*`, filled at Pyth's signed price about 800 ms later
(the launch default), and followed with `waitForOutcome`; the immediate `mint*` / `redeem` builders abort with
`EDelayedExecutionRequired`. On 2026-12-25 both `ProtocolConfig`s read `version_watermark` 6, `trading_paused: false`, `frozen: false`.
Three additions since 3.1.2: a builder code per queued order (`builder` on `queueTx.enqueue*` and the
session wrappers); per-underlying fee terms (`read.underlyingFees('BTC')` for new markets,
`read.feePolicy(market)` for an existing one); and `cost` previews assume **no** fee-incentive subsidy
unless you pass both `feeIncentiveSubsidyRate` and `feeIncentiveBalance` (the omitted-rate default was 20%).
The TypeScript client ships in-tree at `@mysten/deepbook-v3/predict` (superseding the standalone
`@mysten/deepbook-predict`). For the id table, the queued-order flow, the object model, oracle
wiring, the asynchronous PLP queue and pitfalls, see **[references/predict.md](references/predict.md)** —
verified against the 3.5.0 tarball and `MystenLabs/deepbookv3` tags `predict-v6.0.0` / `predict-orders-v3.0.0` (older sections still cite `v9.0.0`). There is no published
Predict indexer host (unverified — none published).

Official counterparts (`MystenLabs/skills@e0b80b8d`): `deepbook-overview/` (contract info, pool and coin tables) and `deepbook-move/` (calling DeepBook from Move; MVR dependency; upstream spells it `{ mvr = "@deepbook/core" }`, which `sui` 1.86.1 rejects, use `{ r.mvr = "@deepbook/core" }`).

## Best practices

- **Fund DEEP, or opt out per order.** Orders default to DEEP fees. With `payWithDeep: true` a BalanceManager with zero DEEP can't place orders on non-whitelisted pools — surface this in your UX before order submission, or set `payWithDeep: false` (1.25x, paid in the input token, no staker discount).
- **Use `clientOrderId` as your reconciliation key.** It echoes back in events and order objects; the on-chain `orderId` is generated and not predictable.
- **Quote first, place second.** For market orders, call `getQuoteQuantityOut` / `getBaseQuantityOut` to compute expected slippage; show the user the worst-case fill.
- **POST_ONLY for makers.** Use `OrderType.POST_ONLY` for market-making strategies to avoid accidentally crossing the spread and paying taker fees — but it **aborts** the whole transaction on a cross, so a bot that batches several orders in one PTB loses them all. Core `deepbook` v9 (mainnet package `0xbca0cefe…`, `DEEPBOOK_PACKAGE_ID` in 3.5.0 `dist/utils/constants.mjs:12`; upstream repo record `packages/deepbook/Published.toml` version 9) adds a Move-level alternative, `pool::place_post_only_limit_order(self, balance_manager, trade_proof, client_order_id, price, quantity, is_bid, pay_with_deep, expire_timestamp, clock, ctx) -> Option<OrderInfo>`: it returns `none` instead of aborting when the order would cross (or when nothing rests), so `some` always means the order is resting (`packages/deepbook/sources/pool.move:230`, doc `:213-229` @ `v9.0.0`). It has no `order_type` / `self_matching_option` parameters. **`@mysten/deepbook-v3@3.5.0` does not expose it**: `deepBook.placeLimitOrder` (also with `POST_ONLY`) wraps the generated `placeLimitOrder` (`dist/transactions/deepbook.mjs:18-28`); a `placePostOnlyLimitOrder` binding exists only in the tarball's `src/contracts/deepbook/pool.ts:266` and is not in the compiled `dist/contracts/deepbook/pool.mjs` export list (and `package.json` `exports` publishes only `.`, `./account`, `./sessions`, `./predict`). Use it from your own Move module or a hand-built `tx.moveCall`. v9 also adds public top-of-book reads `pool::best_ask_price` / `best_bid_price(pool, clock) -> Option<u64>` (`pool.move:1407`, `:1417`), usable in devInspect without `get_level2_*`.
- **Batch in a PTB.** Cancel-and-replace, multi-leg market making, deposit + place — group into one Transaction; the SDK's `tx.add(...)` composition pattern is built for this.
- **Self-matching policy matters.** If a single BalanceManager runs both sides of a strategy, set `CANCEL_TAKER` (default-allowed self-matches waste fees).

## Common mistakes

❌ **Using `SuiClient` / `getFullnodeUrl` (v1 SDK)**
- **Problem:** Both were removed in `@mysten/sui` v2 (current); imports fail at type-check, RPC client is wrong shape.
- **Fix:** `import { SuiGrpcClient } from '@mysten/sui/grpc'`; construct with `{ network, baseUrl }`. The DeepBook SDK is built against the gRPC client, not the legacy JSON-RPC one.

❌ **Mixing V2 (`clob_v2`) examples with V3 imports**
- **Problem:** `clob_v2::place_limit_order` doesn't exist on the V3 deployment; LLMs hallucinate this constantly.
- **Fix:** V3 = `deepbook::pool::place_limit_order` + `BalanceManager` + `TradeProof`. No `AccountCap`, no `custodian_v2`.

❌ **Forgetting DEEP for fees**
- **Problem:** Order submission reverts with insufficient-DEEP error; UX shows opaque failure.
- **Fix:** Check `checkManagerBalance(bm, 'DEEP')` before placing; or set `payWithDeep: false` to pay in the input token at 1.25x (any pool; forfeits the staker discount).

❌ **Hard-coding pool / package IDs**
- **Problem:** Mainnet/testnet IDs change with upgrades; you end up calling a stale package.
- **Fix:** Use `mainnetPools` / `testnetPools` / `mainnetPackageIds` from the SDK; if you must override, do it via `DeepBookClient` constructor options.

❌ **Confusing human vs. scaled units**
- **Problem:** Passing `1_500_000_000` to the SDK when it expects `1.5`.
- **Fix:** SDK methods take **human units** and apply `coin.scalar` internally. Move modules take **scaled units**. Know which layer you're at.

❌ **Treating BalanceManager like a per-pool AccountCap**
- **Problem:** Creating a new BalanceManager per pool (or on every run of a script) replicates V2 thinking; wastes objects and fragments DEEP.
- **Fix:** One BalanceManager per user (or per strategy) holds funds across all pools. That's the whole point of V3.

## Discovery

Need current contract addresses, indexer endpoints, or Predict launch status? Use the **sui-docs-query** skill — e.g. "v3 mainnet contract-information balance manager package id".

Reference URLs (canonical, check for updates):
- Protocol: https://docs.sui.io/onchain-finance/deepbookv3/deepbook
- Design: https://docs.sui.io/onchain-finance/deepbookv3/design
- Contracts: https://docs.sui.io/onchain-finance/deepbookv3/contract-information
- SDK: https://docs.sui.io/onchain-finance/deepbookv3-sdk/
- Indexer: https://docs.sui.io/onchain-finance/deepbookv3/deepbookv3-indexer
- Margin: https://docs.sui.io/onchain-finance/deepbook-margin/
- Predict: https://docs.sui.io/onchain-finance/deepbook-predict/
- Repo: https://github.com/MystenLabs/deepbookv3

---

**One BalanceManager, many pools, DEEP fuels the engine.**

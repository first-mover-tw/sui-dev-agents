# DeepBook V3 — Indexer (off-chain data)

> Part of the **sui-deepbook** skill. Off-chain REST service for historical /
> aggregate data. Read this for OHLCV, volume, trade history, orderbook
> snapshots — anything you can't cheaply derive from live RPC.

Off-chain REST service for historical and aggregate data (trades, volume, OHLCV, orderbook snapshots) that you can't cheaply derive from RPC. There is no SDK wrapper — fetch directly.

Mainnet base: `https://deepbook-indexer.mainnet.mystenlabs.com`. **Predict: unverified — none published.** `predict-server-v4.testnet.mystenlabs.com` (the old `predict-testnet-8-21` host) still did not resolve on 2026-12-25, and no Predict read-API host appears in `@mysten/deepbook-v3@3.5.0` or in `MystenLabs/deepbookv3` at `v9.0.0` / `main` (`93700b22`); the Predict indexer crates were removed from that repo. Do not invent one; see `references/predict.md` "Reading data".

Route names below are the constants in `crates/server/src/server.rs:93-153` @ `MystenLabs/deepbookv3` `v9.0.0` (path parameters in `:name` form). Each route in the table was hit with a **read-only GET** against the mainnet host on 2026-12-25; "200" means that exact request returned HTTP 200 — it says nothing about response stability. Anything not in the table is **unverified** (not requested).

| Route (GET) | Request tried | Status | Notes |
|---|---|---|---|
| `/get_pools` | `/get_pools` | 200 | all pools + metadata (`pool_id`, `pool_name`, base/quote asset ids, decimals, …) |
| `/status` | `/status` | 200 | indexer health / lag |
| `/summary` | `/summary` | 200 | per-pool 24h price/volume summary |
| `/ticker` | `/ticker` | 200 | |
| `/assets` | `/assets` | 200 | |
| `/trade_count` | `/trade_count` | 200 | |
| `/all_historical_volume` | `/all_historical_volume` | 200 | |
| `/historical_volume/:pool_names` | `/historical_volume/DEEP_SUI` and `…?start_time=1&end_time=2` | 200 / 200 | pool **names** (`DEEP_SUI`), not ids |
| `/ohclv/:pool_name` | `/ohclv/DEEP_SUI` and `…?interval=1h&limit=2` | 200 / 200 | upstream spells it **`ohclv`** (not `ohlcv`); query params `interval` (default `1m`; one of `1m 5m 15m 30m 1h 4h 1d 1w`), `start_time`, `end_time`, `limit` (`server.rs` `ohclv` handler @ `v9.0.0`); returns `{"candles":[[ts_ms, o, h, l, c, volume], …]}` — the column order seen on 2026-12-05 was open, high, low, close, volume |
| `/orderbook/:pool_name` | `/orderbook/DEEP_SUI` → **500** (`RPC error … InsufficientGas`, not investigated); `/orderbook/DEEP_SUI?level=2&depth=2` → 200 | 500 / 200 | query params `level` and `depth` (`server.rs` `orderbook` handler @ `v9.0.0`); pass them explicitly. Live depth is better read via the SDK |
| `/trades/:pool_name` | `/trades/DEEP_SUI` and `…?limit=1` | 200 / 200 | |
| `/deep_supply` | `/deep_supply` | 200 | |
| `/margin_supply` | `/margin_supply` | 200 | |
| `/fees` | `/fees` | 200 | |
| `/get_points` | `/get_points` | 200 | |

Routes that **do not exist** (all 404 on 2026-12-25): `/pools`, `/book_depth`, `/ohlcv`. Earlier versions of this file listed those names; use `/get_pools`, `/orderbook/:pool_name`, `/ohclv/:pool_name`.

Other routes exist in the `v9.0.0` source but were **not requested here (unverified)**: `/order_updates/:pool_name`, `/orders/:pool_name/:balance_manager_id`, `/historical_volume_by_balance_manager_id[_with_interval]/…`, `/get_net_deposits/:asset_ids/:timestamp`, `/deposited_assets/:balance_manager_ids`, `/portfolio/:wallet_address`, and the margin event routes (`/margin_manager_created`, `/loan_borrowed`, `/loan_repaid`, `/liquidation`, `/margin_managers_info`, `/margin_manager_states`, …). v9 also added Pyth Pro proxy routes (`/pyth/updates/price/latest`, `/pyth/updates/price/:publish_time`, `/pyth/shims/tradingview/history`); `/pyth/updates/price/latest` answered **400** without parameters ("at least one `ids[]` Pyth Pro feed id is required") and **200** with `?ids[]=1` on both networks (2026-12-25); the other two were not requested. `main` also documents an opt-in WebSocket `GET /pyth/ws` restricted to allowlisted browser origins (`crates/server/README.md:213` @ `93700b22`); do not count on it from your app.

```typescript
const BASE = 'https://deepbook-indexer.mainnet.mystenlabs.com';
const summary = await fetch(`${BASE}/summary`).then((r) => r.json());
const { candles } = await fetch(`${BASE}/ohclv/DEEP_SUI?interval=1h&limit=24`).then((r) => r.json());
```

**When to use the indexer vs. SDK queries:**
- ✅ Historical OHLCV / candles / volume → indexer
- ✅ All trades for a balance manager over time → indexer
- ✅ TVL, 24h volume per pool → indexer
- ❌ Current orderbook depth → SDK (`getLevel2Range`) — it's live RPC
- ❌ Your open orders → SDK (`accountOpenOrders`)

> Endpoint surface evolves; canonical reference is https://docs.sui.io/onchain-finance/deepbookv3/deepbookv3-indexer. Use the `sui-docs-query` skill for the current list before hard-coding. Testnet base: `https://deepbook-indexer.testnet.mystenlabs.com` — `/get_pools`, `/status` and `/orderbook/DEEP_SUI?level=2&depth=2` answered 200 on 2026-12-25; other routes there were not requested.

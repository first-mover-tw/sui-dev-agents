---
name: sui-deployer
description: Use when deploying or upgrading Move packages to devnet/testnet/mainnet, managing UpgradeCaps, or planning deployment strategy. Triggers on "deploy", "publish", "upgrade package", "sui client publish", "mainnet release", "staged rollout", or any deployment/release task. Also use when the user asks about package versioning or upgrade compatibility.
---

# SUI Deployer

**Staged deployment orchestration for SUI Move packages.**

## Quick Start

**Wallet check first.** Without a client config, `sui client …` and `sui move …` create a wallet and print its recovery phrase, and an empty stdin counts as consent. If this check fails, stop and have the user run `sui client` in their own terminal:

```bash
echo n | sui client active-address
```

```bash
# Build and publish to current network
sui client publish --gas-budget 2000000000

# Dry-run first (recommended)
sui client publish --dry-run --gas-budget 2000000000

# Build only (no publish): dump the bytecode as base64 and keep all dependencies in it
sui move build --dump-bytecode-as-base64 --no-tree-shaking
```

## SUI Protocol Deployment Updates (now mainnet v1.86.1 / Protocol 147)

**Publish/upgrade charge (Protocol 143, all networks incl. mainnet) — budget at least ~2 SUI, not 0.1-0.5:** since P143 each `Publish` and each `Upgrade` command in a PTB is charged a fixed **1,000,000,000 MIST (1 SUI) + 10,000,000 MIST per module + 10,000,000 MIST per dependency**, up front, before execution and on top of computation and storage (`crates/sui-protocol-config/src/lib.rs:5180-5183`, formula `crates/sui-types/src/gas/pre_execution.rs:18-39`, applied in `sui-execution/latest/sui-adapter/src/execution_engine.rs:630-648` @ `mainnet-v1.86.1`). Upgrades are charged exactly like publishes (same `Publish | Upgrade` match arm). So the old `--gas-budget 100000000`-`500000000` examples (0.1-0.5 SUI) no longer work; a small package fits in `--gas-budget 2000000000`. `dependencies` is the list the build emits for the Publish command, which can be empty (the smoke-test package lists none at 1.85.2). Whether any of the charge is refunded was not traced — unverified.

- **Budget too low is refused up front (1.86.1 node, not protocol-gated):** signing and simulation (dry run included) reject a budget below the minimum budget plus this charge with `GasBudgetTooLow` ("Gas budget: … is lower than min: …"). The transaction is not executed and nothing is charged (`crates/sui-transaction-checks/src/lib.rs:77,374-393`, `crates/sui-types/src/error.rs:214-215`). A budget that passes this check can still fail `InsufficientGas` while executing.
- **Early errors still pay the charge (protocol-gated, P147):** an executed transaction that fails early, before the VM runs (e.g. cancelled for shared-object congestion), still owes the pre-execution charge (`lib.rs:5243`, `execution_engine.rs:630-648`).

**RPC Migration (CRITICAL):**
- **JSON-RPC is shut off on public fullnodes** — permanent deactivation landed 2026-07-31. JSON-RPC was removed in `@mysten/sui` 3.0: `@mysten/sui/jsonRpc` survives only as a stub whose constructor throws (its types are `any`, so an import type-checks and then fails at runtime), and the JSON-RPC server code is gone from `MystenLabs/sui` as of `mainnet-v1.85.2`; use `SuiGrpcClient` (`@mysten/sui/grpc`) or `SuiGraphQLClient` (`@mysten/sui/graphql`). Quorum Driver fully disabled.
- **gRPC is the primary API** — transaction submission exclusively via Transaction Driver.
- `sui client` CLI already uses gRPC internally — no changes needed for CLI workflows.

**gRPC Endpoints:**
| Network | Endpoint |
|---------|----------|
| Mainnet | `https://fullnode.mainnet.sui.io:443` |
| Testnet | `https://fullnode.testnet.sui.io:443` |
| Devnet  | `https://fullnode.devnet.sui.io:443` |

**Protocol 127 Notes (shipped testnet v1.74.0):**
- **Timestamp-based epoch close (P127 mainnet behavior):** Mainnet switches to timestamp-based epoch close at P127 — no operator action required. (Live on both networks since P127/P128; mainnet now v1.86.1 / P147. First shipped testnet v1.74.0.)
- **New Move VM (Testnet):** Active on testnet. Account for gas metering differences in cross-network testing.
- **Offline Bytecode Dump:** `sui move build --dump-bytecode-as-base64 --no-tree-shaking` works offline — enables air-gapped deployment pipelines.
- **Compatibility verification** enabled by default (was opt-in).

**Protocol 135 Notes (mainnet v1.78.1, live since 2026-08-29):**
- **`sui::package::original_package_id(cap: &UpgradeCap): ID`** — new framework function (native-backed): returns the original (first-version) package ID that the cap authorizes upgrades for. Aborts `EUpgradeInProgress` while an `UpgradeTicket` is outstanding and `EInvalidPackageVersion` if `cap.version == 0` or the package at `cap.package` is not at `cap.version`. Lets tooling derive the original ID from the cap instead of trusting a hand-entered value — call it (dev-inspect / PTB) when recording or auditing upgrades. Nothing else in the CLI upgrade flow changed (no flags added/removed in v1.78.x; `sui keytool --keystore-path` regression fixed, #27662).

**Protocol 136 Notes (CLI v1.79.0+; mainnet is now v1.86.1 / P147):**
- **`sui move test --package-size <MB>` (new flag, PR 27826):** raises/lowers the package arena size used by the test VM. The arena limit is now a protocol config (`package_arena_size_in_bytes`, default 10MB — same as the old hardcoded value, so no behavior change at the default). A package that exceeds it fails with `PACKAGE_ARENA_LIMIT_REACHED`; bump `--package-size` only for tests, not as a substitute for splitting an oversized package.
- Available from CLI v1.79.0 onward. Do not assume it exists on a `sui` binary pinned to 1.78.x.

**CLI Breaking Changes (v1.77.2 / P133, verified against installed `sui` 1.77.2 `--help`; no further CLI flag changes through v1.78.1):**
- **`sui client send-funds`:** the `--stateless` flag is **removed**. Use `--from-address-balance` instead — funds a transfer from the sender's address balance; without it, coin objects are used first and the address balance is only tapped if coin objects don't cover the amount. Recipients always receive into their address balance.
- **`sui client verify-source`:** reworked. It now takes an optional `[package_path]` positional (defaults to `.`) instead of a package-id argument, and reads on-chain metadata to rebuild with the toolchain used at publish time. `--verify-deps`, `--skip-source`, and `--address-override` are **removed**. New: downloaded toolchains are cached (default 5, tune with `SUI_BINARY_CACHE_LIMIT`), `--toolchain <path>` to verify against a local binary, `--json` for metadata output.

## Deployment Stages

**Who publishes.** Publishing to devnet, testnet and mainnet runs in the main conversation. A subagent can only dry-run (`--dry-run`): the plugin's hooks refuse its `publish` and `upgrade` commands, so it reports the commands back instead.

**What the approval prompt shows.** The `tx-approval-guard` hook asks before each signing command and shows the network (env alias and chain id, as the node reports it) and the signer, with `MAINNET:` first on mainnet. A network is named only for a plainly written command (`cd <dir>` and literal `sui client` calls that agree on the env); otherwise, or when the lookup fails, the first line is `NETWORK UNKNOWN`.

Name the env on the command with `--client.env <alias>`, directly after `sui client` (the alias must exist in your client config). Without it the CLI uses whatever env is active when it runs, which another terminal can change after you approve.

### Stage 1: Devnet
```bash
sui client --client.env devnet test-publish --build-env testnet --dry-run --gas-budget 2000000000
sui client --client.env devnet test-publish --build-env testnet --gas-budget 2000000000
```
Quick iteration, no verification needed. Devnet is not one of the environments a package has by default (`testnet` and `mainnet` are), so `sui client publish` refuses it and points to `test-publish` (sui 1.86.1). `test-publish` records the result in `Pub.devnet.toml` (do not commit it) and leaves `Published.toml` alone; `--build-env` names the `Move.toml` environment the package is built as; it is required the first time and kept in `Pub.devnet.toml`. Dependency addresses come from that file, not from the dependencies' testnet entries in `Published.toml`: a dependency with no entry in `Pub.devnet.toml` is reported as unpublished, and `--publish-unpublished-deps` publishes it in the same run. The same applies to localnet. A package that lists devnet under `[environments]` in `Move.toml` can use `publish`.

### Stage 2: Testnet
```bash
sui move test --build-env testnet   # test the build that gets published: without --build-env the CLI builds for the active env
sui client --client.env testnet publish --dry-run --gas-budget 2000000000
sui client --client.env testnet publish --gas-budget 2000000000
```
Public testing, 48+ hours soak time before mainnet.

### Stage 3: Mainnet
```bash
sui client --client.env mainnet publish --dry-run --gas-budget 2000000000
sui client --client.env mainnet publish --gas-budget 2000000000
```
Requires: security audit, multisig UpgradeCap transfer, rollback plan.

A person working at their own terminal can instead run `sui client switch --env <alias>` and then publish without `--client.env`. The switch persists for every terminal and session.

> Why 2 SUI in every stage: P143 charges 1 SUI + 0.01 SUI per module + 0.01 SUI per dependency up front per publish/upgrade, on every network (see the top of this file). The bundled `gas-budget-guard` hook asks for confirmation when a `sui client publish` or `upgrade` budget is 10 SUI or more (11+ digits).

## Upgrade Management

```bash
# Step 1: Build upgrade bytecode
sui move build --dump-bytecode-as-base64

# Step 2: Execute upgrade with existing UpgradeCap
sui client upgrade --gas-budget 2000000000 --upgrade-capability <UPGRADE_CAP_ID>
```

**UpgradeCap best practices:**
- Transfer to multisig address immediately after first publish
- Store the cap object ID in your deployment records
- Use `sui client object <CAP_ID>` to verify cap ownership
- Since P135, `sui::package::original_package_id(&cap)` returns the first-version package ID — use it to cross-check your records against the cap

**Signing elsewhere (multisig, offline key):** name the signing address with `--sender`. Without it (or a `--gas` coin it owns) the CLI builds the transaction for the **active** address (`crates/sui-sdk/src/wallet_context.rs:292-295`, `crates/sui/src/client_commands.rs:4204-4205,4289-4290` @ `mainnet-v1.86.1`), and signatures from the multisig or offline key are then rejected. The `--sender` address must hold the gas and, for an upgrade, own the UpgradeCap.

```bash
# 1. Build the unsigned bytes (prints <TX_BYTES>). <COIN_ID>: a SUI coin owned by the sender.
sui client publish --sender <MULTISIG_OR_OFFLINE_ADDRESS> --gas <COIN_ID> \
  --gas-budget 2000000000 --serialize-unsigned-transaction
sui client upgrade --sender <MULTISIG_OR_OFFLINE_ADDRESS> --gas <COIN_ID> \
  --upgrade-capability <UPGRADE_CAP_ID> --gas-budget 2000000000 --serialize-unsigned-transaction

# 2. Sign elsewhere. Offline key: `sui keytool sign --address <ADDRESS> --data <TX_BYTES>`.
#    Multisig: each member signs, then `sui keytool multi-sig-combine-partial-sig` returns one signature.

# 3. Submit
sui client execute-signed-tx --tx-bytes <TX_BYTES> --signatures <SIGNATURE>
```

- **Keep `--gas` if signing takes long.** With an explicit coin the CLI sets no expiration. When the full node selects gas instead, the bytes it returns can expire after the next epoch (`client_commands.rs:3771-3776`, `crates/sui-rpc-api/src/grpc/v2/transaction_execution_service/simulate/mod.rs:569-593`). Do not spend that coin elsewhere before submitting.
- On publish the new UpgradeCap goes to the `--sender` address (`crates/sui-transaction-builder/src/lib.rs:499-500`).
- This path does **not** update `Published.toml`: the CLI writes publication data only inside `publish` / `upgrade` after they execute (`client_commands.rs:4266,4413`; `execute-signed-tx` only submits, `:1796-1821`). Record the package ID, version and UpgradeCap ID yourself, and enter them under `[published.<env>]` (`chain-id`, `published-at`, `original-id`, `version`, `upgrade-capability`) before the next upgrade, which fails without a published ID (`client_commands.rs:4351-4353`); update `published-at` and `version` after each upgrade.

## Post-Deployment Checklist

1. Save published **package ID** and **UpgradeCap ID**
2. Transfer UpgradeCap to multisig/admin address
3. Update frontend `.env` with new package ID
4. Run smoke tests against deployed package
5. Verify on-chain bytecode via explorer (Suivision / Suiscan)

Official counterpart (`MystenLabs/skills@e0b80b8d`): `sui-publish/` (covers `sui client test-publish`, which exists in CLI 1.85.2, and the `Published.toml` publication record).

## Common Mistakes

❌ **Forgetting to transfer UpgradeCap** — stuck in deployer address, cannot upgrade with multisig later. Transfer immediately after publish.

❌ **Not saving deployment artifacts** — lost package IDs mean you can't verify on-chain code or reference it. Save package ID + upgrade cap ID + tx digest.

❌ **Not updating frontend package IDs** — frontend calls old package, all transactions fail. Automate package ID updates in `.env` post-deployment.

See [reference.md](references/reference.md) for upgrade compatibility rules and [examples.md](references/examples.md) for deployment scripts. If the CLI is missing or you hit `client/server api version mismatch`, see the **sui-install** skill.

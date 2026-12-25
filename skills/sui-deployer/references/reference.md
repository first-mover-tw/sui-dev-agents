# SUI Deployer Reference

## Upgrade Compatibility Rules

When upgrading a published package, SUI enforces compatibility based on the UpgradeCap's policy:

| Policy | Value | Allows |
|--------|-------|--------|
| `compatible` | 0 | Add new functions/modules, add new struct abilities. Cannot remove/change existing public signatures. |
| `additive` | 128 | Only add new modules. Cannot change existing modules at all. |
| `dep_only` | 192 | Only change dependencies. Cannot change any module code. |
| `immutable` | — | No upgrades possible (UpgradeCap destroyed). |

Wallet check first: run `echo n | sui client active-address`. If it fails, stop and have the user run `sui client` in their own terminal; without a config, `sui client` and `sui move` commands create a wallet and print its recovery phrase.

```bash
# Check current policy
sui client object <UPGRADE_CAP_ID> --json | jq '.content.fields.policy'

# Make package immutable (irreversible!)
sui client call --package 0x2 --module package --function make_immutable \
  --args <UPGRADE_CAP_ID> --gas-budget 10000000
```

## Gas Budget Guidelines

Protocol 143 charges every publish/upgrade up front: 1 SUI + 0.01 SUI per module + 0.01 SUI per listed dependency, before computation and storage (`crates/sui-types/src/gas/pre_execution.rs:18-39` @ `mainnet-v1.86.1`; details in SKILL.md). The budget must cover the minimum budget plus that charge, or a 1.86.1 node rejects it at signing and simulation with `GasBudgetTooLow` (`crates/sui-transaction-checks/src/lib.rs:374-393`); the pre-P143 budgets (0.1-0.5 SUI) are all too low.

| Operation | P143 charge (0-2 dependencies) | Starting budget (rule of thumb, confirm by dry-run) |
|-----------|-------------------|-------------------|
| Simple module publish (1-3 modules) | 1.01-1.05 SUI | 2,000,000,000 |
| Multi-module package (4-9 modules) | 1.04-1.11 SUI | 2,000,000,000 |
| Complex package (10+ modules) | 1.10 SUI and up | 3,000,000,000 (storage grows with package size) |
| Upgrade | same formula as publish | 2,000,000,000 |

Always dry-run first: `sui client publish --dry-run --gas-budget <BUDGET>`

## Multisig UpgradeCap Transfer

```bash
# Transfer UpgradeCap to multisig address
sui client transfer --to <MULTISIG_ADDRESS> --object-id <UPGRADE_CAP_ID> --gas-budget 10000000
```

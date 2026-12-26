# SUI Deployer Examples

## Full Deployment Script

```bash
#!/bin/bash
set -e

NETWORK=${1:-testnet}   # testnet or mainnet. devnet and localnet: see "Stage 1: Devnet" in SKILL.md
echo "Deploying to $NETWORK..."

# Stop if there is no wallet config: sui would create one and print its recovery phrase
echo n | sui client active-address > /dev/null || { echo "No Sui wallet config: run 'sui client' first" >&2; exit 1; }

# The env is named on each command: a switch would persist for every terminal and session

# Run tests for the environment the publish goes to; without --build-env the CLI builds for
# whichever env is active. It takes an environment Move.toml knows: testnet and mainnet are
# built in. devnet and localnet are not: without an entry under [environments] this test and
# the publish below both stop (sui 1.86.1), and `sui client test-publish` is the command to use.
echo "Running tests..."
sui move test --build-env "$NETWORK"

# Dry-run
echo "Dry-running publish..."
# P143 charges 1 SUI + 0.01 SUI/module + 0.01 SUI/dependency per publish/upgrade up front, so the budget must exceed it (see SKILL.md)
sui client --client.env "$NETWORK" publish --dry-run --gas-budget 2000000000

# Publish
echo "Publishing..."
RESULT=$(sui client --client.env "$NETWORK" publish --gas-budget 2000000000 --json)

# Keep the raw result first: the package is on chain now, and if the parsing below fails
# (set -e stops the script) the IDs are still in this file
echo "$RESULT" > "publish-$NETWORK.json"

# Extract IDs. The "published" entry has no objectType, so default it before matching
PACKAGE_ID=$(echo "$RESULT" | jq -r '.objectChanges[] | select(.type=="published") | .packageId')
UPGRADE_CAP=$(echo "$RESULT" | jq -r '.objectChanges[] | select((.objectType // "") | endswith("::package::UpgradeCap")) | .objectId')

echo "Package ID: $PACKAGE_ID"
echo "UpgradeCap: $UPGRADE_CAP"

# Save artifacts
echo "{\"network\": \"$NETWORK\", \"packageId\": \"$PACKAGE_ID\", \"upgradeCap\": \"$UPGRADE_CAP\", \"timestamp\": \"$(date -u +%Y-%m-%dT%H:%M:%SZ)\"}" > deployment-$NETWORK.json

echo "Deployed to $NETWORK"
```

## Upgrade Script

```bash
#!/bin/bash
set -e

NETWORK=$1
UPGRADE_CAP=$2
[ -z "$UPGRADE_CAP" ] && echo "Usage: upgrade.sh <NETWORK> <UPGRADE_CAP_ID>" && exit 1

# Same check as in the deployment script
echo n | sui client active-address > /dev/null || { echo "No Sui wallet config: run 'sui client' first" >&2; exit 1; }

sui move test --build-env "$NETWORK"  # the same environment the upgrade goes to
sui client --client.env "$NETWORK" upgrade --upgrade-capability "$UPGRADE_CAP" --gas-budget 2000000000 --json  # upgrades pay the same P143 charge as publishes
echo "Upgrade complete"
```

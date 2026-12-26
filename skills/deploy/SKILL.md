---
name: deploy
description: Interactive deployment with pre-deploy checks and network selection
disable-model-invocation: true
---

# Deploy Move Package

When invoked, follow these steps:

1. **Network selection**:
   - Ask: devnet / testnet / mainnet
   - **Wallet check first**: run `echo n | sui client active-address`. If it fails, stop and ask the user to run `sui client` in their own terminal. Do not run any `sui client` or `sui move` command before that: without a config they create a wallet and print the recovery phrase into this conversation
   - Confirm that address with the user
   - Check balance on the chosen network: `sui client --client.env <alias> gas`
   - Warn if mainnet and balance < threshold

2. **Pre-deploy checks**:
   - Run `sui move build --build-env <env>`
   - Run `sui move test --build-env <env>`
   - `<env>` is the Move.toml environment of the chosen network (`testnet` and `mainnet` are built in; `devnet` and `localnet` need an entry under `[environments]`, and without one these two commands stop: use `--build-env testnet` for them and `test-publish` in step 4). Without `--build-env` the CLI builds for whichever env is active, which may not be the one being deployed to
   - Run basic security scan (call `/sui-dev-agents:audit` internally)
   - Verify no critical issues found

3. **Review deployment details**:
   - Package name and version
   - Modules to be published
   - Estimated gas cost
   - Network and sender address
   - Ask for confirmation

4. **Execute deployment**:
   ```bash
   sui client --client.env <alias> publish --gas-budget <amount>
   ```
   For devnet or localnet on a package with no such entry under `[environments]`, `publish` is refused (sui 1.86.1); use `sui client --client.env <alias> test-publish --build-env testnet --gas-budget <amount>`, which records the result in `Pub.<alias>.toml` instead of `Published.toml`.
   The plugin's `tx-approval-guard` hook asks the user to confirm this command. In a non-interactive run nobody can approve, so the publish is refused on both the CLI path and the MCP path (`sui_wallet_execute` needs a person too); deploy from a terminal or an interactive session.

5. **Parse deployment result**:
   - Package ID
   - Published modules
   - Created objects (UpgradeCap, Publisher, etc.)
   - Transaction digest
   - Gas used vs budgeted

6. **Save deployment info**:
   - Create `deployments/<network>-<timestamp>.json`:
     ```json
     {
       "network": "devnet",
       "packageId": "0x...",
       "modules": [...],
       "upgradeCap": "0x...",
       "publisher": "0x...",
       "digest": "...",
       "timestamp": "...",
       "deployer": "0x..."
     }
     ```

7. **Post-deployment**:
   - Generate explorer links (Suiscan/Suivision)
   - Suggest verification steps
   - Remind to save UpgradeCap object ID
   - Update documentation with package ID

8. **Output**:
   - Deployment summary
   - Important object IDs
   - Next steps (verify on explorer, test interactions)

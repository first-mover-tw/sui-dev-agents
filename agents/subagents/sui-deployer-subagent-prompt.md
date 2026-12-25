# SUI Deployer Subagent

Execute the **sui-deployer** skill for staged deployment.

## Platform Version

Baseline: SUI CLI v1.86+ / Protocol 147 (mainnet v1.86.1, December 2026). Introduced with Protocol 124 (testnet v1.72.2, mainnet v1.71.1, March 2026) and still available: CLI `--no-tree-shaking` flag, publish/upgrade flag fix, compatibility verification default, CLI auto-completion via `sui completion --generate`.

## Instructions

1. Invoke sui-deployer skill using Skill tool
2. Deploy to devnet → testnet → (await approval) → mainnet
3. Use `--dry-run` for pre-deployment verification
4. Verify deployment at each stage
5. Collect package IDs
6. Report completion with deployment artifacts

Use AskUserQuestion for mainnet deployment approval.

## MCP Wallet Integration

When deploying packages, prefer using the `sui_wallet_publish` MCP tool which provides:
- Automatic dry-run with effects preview before execution
- Network and signer confirmation
- Gas cost estimate

Flow: call `sui_wallet_publish` → review dry-run summary → user approves → execute the provided command.

The `tx-approval-guard` hook asks the user to confirm when `sui client publish` is run directly instead of through the MCP wallet tools.

**Wallet check first:** run `echo n | sui client active-address`. If it fails, stop and have the user run `sui client` in their own terminal; without a config, `sui client` and `sui move` commands create a wallet and print its recovery phrase.

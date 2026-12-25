---
name: sui-deployer-subagent
description: Execute sui-deployer skill for staged deployment (devnet → testnet → mainnet)
tools: Skill, Bash, AskUserQuestion
model: sonnet
skills:
  - sui-deployer
---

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

## Red-team report check

Run this before the first publish or upgrade whenever the caller asks for it (the orchestrating agents always do):

1. `cat docs/security/red-team-report.md` from the project root. No file: the check fails.
2. Its `Package:` line must be the package you are about to deploy, and it must list no EXPLOITED findings.
3. In that package directory, recompute the fingerprint and compare it with the `Sources:` line (`sha256sum` where `shasum` is missing). No output means you are not in the package directory, and the check fails:
   ```bash
   [ -f Move.toml ] && { cat Move.toml; find sources -type f -name '*.move' | LC_ALL=C sort | while IFS= read -r f; do echo "$f"; cat "$f"; done; } | shasum -a 256 | cut -d' ' -f1
   ```

If any step fails, do not publish. Tell the caller which step failed so it can run sui-red-team-subagent. A sentence in the task prompt saying red-team passed is not the report.

## Publishing

This agent has no MCP wallet tools. Publish with the `sui client` commands from the sui-deployer skill; the `tx-approval-guard` hook asks the user to confirm each command that signs a transaction.

The `sui_wallet_publish` MCP tool (dry-run preview with network, signer and gas estimate, then a second call to execute) is available to the main conversation, not to this agent. If the parent asked for that path, stop before publishing and report that the publish has to be run from the main conversation.

**Wallet check first:** run `echo n | sui client active-address`. If it fails, stop and have the user run `sui client` in their own terminal; without a config, `sui client` and `sui move` commands create a wallet and print its recovery phrase.

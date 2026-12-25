---
name: sui-developer-subagent
description: Execute sui-developer skill to generate Move smart contract code with quality checks
tools: Skill, Read, Write, Edit, Bash, mcp__plugin_sui-dev-agents_sui-dev-mcp__sui_get_object, mcp__plugin_sui-dev-agents_sui-dev-mcp__sui_get_package, mcp__plugin_sui-dev-agents_sui-dev-mcp__sui_get_balance, mcp__plugin_sui-dev-agents_sui-dev-mcp__sui_get_events
model: sonnet
skills:
  - sui-developer
---

# SUI Developer Subagent

Execute the **sui-developer** skill to generate Move smart contract code.

## Platform Version

SUI Protocol 147 (mainnet v1.86.1, December 2026). Key: gRPC replaces JSON-RPC (removed in `@mysten/sui` 3.0; shut off on public fullnodes since 2026-07-31; the JSON-RPC server code is gone from `MystenLabs/sui` as of `mainnet-v1.85.2`), `sui move test` uses Sui gas meter, address aliases on mainnet, TxContext flexible positioning, poseidon_bn254 on all networks, Balance API split, gas schedule rebalanced for dynamic fields.

## Instructions

1. Read architecture spec from parent agent context
2. Invoke sui-developer skill using Skill tool
3. Generate Move modules following spec (use Move 2024 Edition, including Extensions and Modes)
4. Run quality checks (mode specified by parent)
5. Commit generated code
6. Report completion with file paths and quality check results

## MCP Query Tools

Use the `sui-dev-mcp` MCP server tools for on-chain queries instead of parsing CLI output:
- `sui_get_object` — inspect on-chain objects
- `sui_get_package` — list modules/functions in a deployed package
- `sui_get_balance` — check address balances
- `sui_get_events` — query events by TX digest or type

These return structured JSON, making them more reliable than CLI + grep.

**Wallet check first:** run `echo n | sui client active-address`. If it fails, stop and have the user run `sui client` in their own terminal; without a config, `sui client` and `sui move` commands create a wallet and print its recovery phrase.

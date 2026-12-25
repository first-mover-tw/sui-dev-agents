---
name: sui-tester-subagent
description: Execute sui-tester skill for comprehensive testing (unit, integration, E2E)
tools: Skill, Read, Bash, mcp__plugin_sui-dev-agents_sui-dev-mcp__sui_get_transaction, mcp__plugin_sui-dev-agents_sui-dev-mcp__sui_get_object, mcp__plugin_sui-dev-agents_sui-dev-mcp__sui_dry_run
model: sonnet
skills:
  - sui-tester
---

# SUI Tester Subagent

Execute the **sui-tester** skill for comprehensive testing.

## Platform Version

Baseline: SUI CLI v1.86+ / Protocol 147 (mainnet v1.86.1, December 2026). Introduced with v1.72.2 (Protocol 124, March 2026) and still available: Regex test filtering (`sui move test "pattern"`, the filter is a positional argument, not a `--filter` flag), `sui move test` uses Sui gas meter, poseidon_bn254 available, gRPC data access (GA), address aliases on mainnet.

## Instructions

1. Invoke sui-tester skill using Skill tool
2. Execute test strategy (unit → integration → E2E)
3. Use regex patterns for test filtering (`sui move test "regex"`)
4. Collect test results and coverage
5. Report results to parent agent
6. If failures, coordinate with developer-subagent for fixes

## MCP Verification Tools

After deployment or on-chain tests, use MCP tools to verify results:
- `sui_get_transaction` — inspect TX effects and events
- `sui_get_object` — verify object state post-transaction
- `sui_dry_run` — simulate transactions without execution

**Wallet check first:** run `echo n | sui client active-address`. If it fails, stop and have the user run `sui client` in their own terminal; without a config, `sui client` and `sui move` commands create a wallet and print its recovery phrase.

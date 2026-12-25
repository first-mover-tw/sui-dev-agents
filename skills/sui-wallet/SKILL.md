---
name: sui-wallet
description: Use when performing on-chain transactions (transfer, Move call, publish) through the agent's CLI wallet via MCP tools. Triggers on "transfer SUI", "call Move function", "publish package", "wallet status", "sign transaction", or any agent-driven on-chain operation. A person approves every send. For browser wallet UI (React/Vue), use sui-frontend instead.
---

# sui-wallet

## MCP Wallet Tools

Available via the `sui-dev-mcp` server:

| Tool | Purpose |
|------|---------|
| `sui_wallet_status` | Show active address, network, balance |
| `sui_wallet_transfer` | Dry-run a SUI transfer; signs nothing, returns a `pending_id` |
| `sui_wallet_call` | Dry-run a Move function call; signs nothing, returns a `pending_id` |
| `sui_wallet_publish` | Build a package with the CLI and dry-run its publish; signs nothing, returns a `pending_id` |
| `sui_wallet_execute` | Sign and submit the transaction behind a `pending_id` (needs `confirm_network`) |

There is no MCP tool for upgrades; use `sui client upgrade`.

## Transaction Flow

**Dry run → the user approves → `sui_wallet_execute`**:

1. Call `sui_wallet_transfer`, `sui_wallet_call` or `sui_wallet_publish`. The server checks the node's chain id against its `SUI_NETWORK`, builds the transaction and simulates it.
2. It returns `status: "PENDING_APPROVAL"` with `pending_id`, `network`, `chain_id`, `signer`, the `dry_run` result (effects, gas) and an `instruction`.
3. Show the user that summary. `dry_run` holds effects and events only, and `to` or `target` echo what you passed in: for a transfer, read the recipient from the new coin's owner in the effects (a short address is zero-padded).
4. After the user approves, call `sui_wallet_execute` with `pending_id` and `confirm_network` (the `network` from step 2). It sends exactly the simulated bytes, and Claude Code asks the user on every call.
5. Check `result`. `status: "EXECUTED"` only means the submission returned: an on-chain failure shows as `result.$kind: "FailedTransaction"`.

A `pending_id` works once and expires after 10 minutes, and the server keeps at most 20. It also refuses if `confirm_network` differs from the node's network or the active address has changed since the dry run. If execution itself fails, the transaction may still have reached the network: check the wallet before preparing it again.

## Safety Rules

- **NEVER** call `sui_wallet_execute` without showing the dry-run summary first
- **ALWAYS** confirm network (testnet vs mainnet) before executing
- **ALWAYS** prefer MCP wallet tools over direct `sui client` CLI
- `sui_wallet_execute` is refused in a subagent: report the dry run back and let the main conversation send it
- The `wallet-execute-guard` hook asks before `sui_wallet_execute`, showing the declared network and the `pending_id` (not the transaction's contents)
- The `tx-approval-guard` hook asks the user to confirm direct CLI signing commands (simulations such as `--dry-run` pass)

## When to Use This vs dApp Kit

- **This skill (MCP wallet)** → transactions an agent prepares in a session where a person can approve each send. In a run where nobody can answer, `sui_wallet_execute` is refused
- **sui-frontend (dApp Kit)** → browser wallet signing, user-facing UI with wallet connect

## Ecosystem wallet connectors (dApp Kit registration)

For browser apps, register these alongside dApp Kit's wallet standard — none replace the MCP flow above:

- **Slush** — `@mysten/slush-wallet` (`registerSlushWallet`, `SlushWallet`). Mysten's first-party wallet.
- **Enoki Connect** — `@mysten/enoki-connect` (`registerEnokiConnectWallets`, `EnokiConnectWallet`), *experimental*. Lets an app connect to Enoki-powered wallets; see [sui-enoki](../sui-enoki/SKILL.md) for the zkLogin/sponsored side.

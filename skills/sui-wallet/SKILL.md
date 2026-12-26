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
| `sui_wallet_transfer` | Dry-run a SUI transfer; signs nothing, returns a `pending_id` and a `summary` |
| `sui_wallet_call` | Dry-run a Move function call; signs nothing, returns a `pending_id` and a `summary` |
| `sui_wallet_publish` | Build a package with the CLI and dry-run its publish; signs nothing, returns a `pending_id` and a `summary` |
| `sui_wallet_execute` | Sign and submit the transaction behind a `pending_id` (needs `confirm_network` and `confirm_summary`) |

There is no MCP tool for upgrades; use `sui client upgrade`.

### Arguments of `sui_wallet_call`

`args` is one string per parameter, in order, without the `TxContext`. The server reads the function's parameter types from the node, encodes each string by its type and shows the encoded value:

| Parameter | Give | Shown as |
|-----------|------|----------|
| object (any reference, or a struct by value) | `"0x6"` | `object 0x…06` (64 digits) |
| `u8` … `u256` | `"1000000"` (decimal digits only) | `u64 1000000` |
| `bool` | `"true"` or `"false"` | `bool true` |
| `address` | `"0x"` followed by all 64 hex digits (a shorter form is refused, not padded) | `address 0x…` (64 digits) |
| `0x2::object::ID` | `"0x6"` (a short form is padded) | `id 0x…06` (64 digits) |
| `0x1::string::String`, `0x1::ascii::String` | `"hi"` (printable ASCII only for `ascii`) | `string "hi"`, `ascii "hi"` |

Refused at the dry run: a value that does not fit its type, a wrong number of arguments, a function the node does not return, and parameters this tool does not encode (vectors, `Option`, a generic `T` by value, so generic calls whose argument is a bare type parameter, such as `0x2::transfer::public_freeze_object<T>` or `public_share_object<T>`, cannot be called with this tool). A reference parameter is always taken as an object, so functions that take `&String`, `&u64`, `&ID` or `&vector<…>` cannot be called with this tool either. For those, use `sui client call` or `sui client ptb`.

`type_args` are type tags with hex addresses, such as `0x2::sui::SUI`. Move Registry names (`@org/app::m::T`) are refused, also inside another type, as they are for `package_id`: look the address up first.

## Transaction Flow

**Dry run → the user approves → `sui_wallet_execute`**:

1. Call `sui_wallet_transfer`, `sui_wallet_call` or `sui_wallet_publish`. The server checks the node's chain id against its `SUI_NETWORK`, builds the transaction and simulates it.
2. It returns `status: "PENDING_APPROVAL"` with `pending_id`, `summary`, `network`, `chain_id`, `signer`, the `dry_run` result (effects, gas) and an `instruction`.
3. Show the user `summary` and what the simulation did. `summary` is one line the server builds from the values the transaction was built from: amount and recipient, or call target with its type arguments and typed arguments (`args=[u64 1000000, object 0x…06]`), or module and dependency counts with a digest over both and the package path; always with signer and network. On mainnet the line starts with `MAINNET (real funds): `: say so to the user in plain words before asking. A long one is cut at the end of the arguments or path and ends with ` ...(cut <n> more) sha256=…`: then show the user the full `type_args` and `args` (or `package_path`) of the dry-run result as well. Recipient, package and signer are shown as full 64-digit addresses. A transfer's `recipient` has to be written out in full (`0x` and all 64 hex digits) and its `amount` can have at most 9 decimals and 15 significant digits, counted on the number as the server receives it; anything else is refused. Check the MIST in `summary` against the amount the user asked for. A short `package_id` or object id in a call (an `ID` argument too) is accepted and shown as the padded address it stands for; one that is not a hex address is refused. An argument for a parameter of type `address` is not padded: like a transfer's recipient it has to be `0x` and all 64 hex digits.
4. Call `sui_wallet_execute` with `pending_id`, `confirm_network` (the `network` from step 2) and `confirm_summary` (the `summary`, copied exactly: one different character and the server refuses, without using up the `pending_id`). Claude Code asks the user on every call. Its dialog lists the three arguments, so that line is what the user reads there; the hook's own wording is not shown in it. Once approved, it sends exactly the simulated bytes.
5. Read `status`. `EXECUTED`: the effects in the node's answer report success. `FAILED_ON_CHAIN` (an error result): they report a failure; the transaction reached the chain, gas was charged, `error` says why. `SUBMITTED`: the answer does not say how it went, so look `digest` up before doing anything else, and do not prepare the transaction again until you know. Tell the user which one it was.

A `pending_id` works once and expires after 10 minutes, and the server keeps at most 20. It also refuses if `confirm_network` differs from the node's network, `confirm_summary` differs from the stored summary or the active address has changed since the dry run. If the key cannot be loaded or signing fails, the server says that nothing was sent. If the submission itself fails, the message starts with `Result unknown`: the transaction may still have reached the network; the message gives its digest, look it up before preparing it again. Either way that `pending_id` is used up.

## Safety Rules

- **NEVER** call `sui_wallet_execute` without showing the user the dry run's `summary` first
- **ALWAYS** confirm network (testnet vs mainnet) before executing
- **ALWAYS** prefer MCP wallet tools over direct `sui client` CLI
- `sui_wallet_execute` is refused in a subagent: report `pending_id`, `network` and `summary` back and let the main conversation send it. The approval shows the server's own description of the transaction, so a report that describes it wrongly is either refused or visible there
- The `wallet-execute-guard` hook has Claude Code ask before `sui_wallet_execute` and refuses it in a subagent. What the user reads in that dialog is the call's three arguments (`pending_id`, `confirm_network`, `confirm_summary`), not the hook's wording
- The `tx-approval-guard` hook asks the user to confirm direct CLI signing commands (simulations such as `--dry-run` pass)

## When to Use This vs dApp Kit

- **This skill (MCP wallet)** → transactions an agent prepares in a session where a person can approve each send. In a run where nobody can answer, `sui_wallet_execute` is refused
- **sui-frontend (dApp Kit)** → browser wallet signing, user-facing UI with wallet connect
- **An agent that signs with nobody approving each send** (spend limits enforced outside the agent, scoped delegation, no key in the agent's context) → not covered by this plugin; see the community skill `sui-agent-wallets` (`MystenLabs/community-skills@ca0a449b`). The MCP wallet here signs with the local `sui` keystore and depends on the per-send approval prompt

## Ecosystem wallet connectors (dApp Kit registration)

For browser apps, register these alongside dApp Kit's wallet standard — none replace the MCP flow above:

- **Slush** — `@mysten/slush-wallet` (`registerSlushWallet`, `SlushWallet`). Mysten's first-party wallet.
- **Enoki Connect** — `@mysten/enoki-connect` (`registerEnokiConnectWallets`, `EnokiConnectWallet`), *experimental*. Lets an app connect to Enoki-powered wallets; see [sui-enoki](../sui-enoki/SKILL.md) for the zkLogin/sponsored side.

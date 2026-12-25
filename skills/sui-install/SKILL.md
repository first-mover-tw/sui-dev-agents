---
name: sui-install
description: Use when installing or updating the Sui CLI, managing CLI versions with suiup, or resolving environment/setup problems — "install sui", "update sui", "command not found", "sui not found", "client/server api version mismatch", build errors about "old dependencies", switching CLI versions per network, or installing toolchain components (Walrus, MVR, Move Analyzer, site-builder). Also use for first-time client setup, getting faucet tokens, recovering keys from a phrase, or "Cannot find gas coin for signer address". For deploying/upgrading packages use sui-deployer; for on-chain data queries use sui-ts-sdk.
---

# SUI Install & Environment Setup

> Source: docs.sui.io (via MystenLabs/skills@e0b80b8d `sui-install/`; suiup behaviour checked against the installed `suiup 0.1.1` `--help`). Commands use the `@network` suffix rather than pinned version numbers — the CLI version must match the network's protocol version.

Covers machine setup and environment problems: installing/updating the CLI, fixing version mismatches, first-time client config, and getting test tokens. For deployment/upgrade see `sui-deployer`; for gas-model/epoch/network concepts see `sui-developer`; for on-chain data queries see `sui-ts-sdk`.

## Installing & updating with suiup

`suiup` is the official installer and version manager for the Sui toolchain (Sui CLI, Walrus, MVR, Move Analyzer).

```bash
curl -sSfL https://raw.githubusercontent.com/MystenLabs/suiup/main/install.sh | sh
```

Then install the CLI for a specific network — the version MUST match the network or you get build/publish failures:

```bash
suiup install sui@testnet     # Testnet-compatible CLI
suiup install sui@mainnet     # Mainnet-compatible CLI
```

| Command | Syntax | What it does |
|---|---|---|
| `install` | `suiup install sui@testnet` | Download + install a binary for a network; also makes it the default (suiup 0.1.1 `--help`) |
| `update` | `suiup update sui@testnet` | Download the latest version and set it as the default (suiup 0.1.1 `--help`) |
| `switch` | `suiup switch sui@testnet` | Make the latest installed version for a network the active default (latest installed version for that network/release; to pin a specific installed version use `suiup default set sui@testnet-1.39.3`) |
| `default` | `suiup default get` / `suiup default set sui@testnet` | Show or set the default version |
| `which` | `suiup which` | Show the path where default binaries are installed |
| `doctor` | `suiup doctor` | Run diagnostic checks on the environment |
| `show` | `suiup show` | List installed binaries with versions + which is default |
| `status` | `suiup status` | Show which binaries have updates available + the command to update |
| `self update` | `suiup self update` | Update suiup itself |

- **`update` and `install` set the new version as the default** (suiup 0.1.1: the `-y` flag is deprecated and has no effect "an update always sets the new version as the default"). On older suiup releases this may not hold; the version gates are unverified here (upstream claims `update` from 0.0.14, `install` from 0.1.1). If `sui --version` still shows an old version after `update`, run `suiup --version`, `suiup show`, then `suiup switch sui@testnet`.
- `switch` takes a single `binary@network` argument (`sui@testnet`, `walrus@testnet`, `move-analyzer@testnet`) — NOT positional args like `suiup switch sui testnet v1.70.2`.
- **Windows:** `curl | sh` needs a Unix shell — use WSL, or `choco install sui` (Chocolatey).
- **Alternatives:** `brew install sui` (macOS/Linux), `choco install sui` (Windows). These can NOT install extra Stack components (Walrus, MVR) and may be slow on first run.

### Optional toolchain components

Install only when explicitly needed (`suiup install` also makes each one the default on suiup 0.1.1; use `switch` only to change versions):

```bash
suiup install move-analyzer   # Move Language Server
suiup install mvr             # Move Registry CLI (onchain package manager)
suiup install walrus          # Walrus decentralized-storage CLI
suiup install site-builder    # Walrus site builder
```

## Version mismatch troubleshooting

The CLI version must match the network you target — each network runs a specific protocol version.

- **`client/server api version mismatch` warning** = your local CLI is older than the network. Do NOT ignore it — it causes build failures and unexpected behavior. Fix:

  ```bash
  suiup update sui@testnet      # download latest and set it as default
  suiup show                    # verify which version is now active
  ```

- **"sui not found" / command not found** → usually suiup's binary directory is not on `PATH`. Run `suiup doctor` (diagnostics) and `suiup which` (prints where default binaries live), then add that directory to `PATH`. If `sui` runs but is the wrong version, check `which sui` for another install earlier on `PATH`, and `suiup show` / `suiup default get` for the active version. Do not reinstall.
- **Build errors mentioning "old dependencies"**, transaction/publish failures, or odd behavior after a network upgrade are common mismatch symptoms.
- Diagnose with:

  ```bash
  sui --version                 # your installed version
  echo n | sui client active-env  # which network you target; "n" declines wallet creation if none exists
  ```

## First-time client setup

**Agents: do not run this step.** Ask the user to run it in their own terminal, because the recovery phrase would end up in the conversation. An empty stdin counts as `Y`, so without a config any `sui client` or `sui move` command triggers it. Check with `echo n | sui client active-address`.

Running `sui client` for the first time prompts to create a config — accept the default (Enter / `Y`), or skip the prompt with `sui client -y`. It generates a key pair + address, a 12-word recovery phrase (shown ONCE — save it immediately), and `client.yaml`.

Config + key locations:

- macOS/Linux: `~/.sui/sui_config/client.yaml` and `~/.sui/sui_config/sui.keystore`
- Windows: `%USERPROFILE%\.sui\sui_config\client.yaml` (and `sui.keystore`)

`sui.keystore` holds Base64-encoded private keys — it is NOT your machine's system keychain.

Recover an address from a recovery phrase (entire phrase in single quotes, correct order):

```bash
sui keytool import '<12-WORD-PHRASE>' ed25519
```

### Address & environment management

| Command | Purpose |
|---|---|
| `sui client active-env` | Show current network |
| `sui client active-address` | Show current address |
| `sui client envs` | List configured environments |
| `sui client switch --env devnet` | Switch network (do NOT hand-edit client.yaml) |
| `sui client switch --address <ADDRESS>` | Switch active address |
| `sui client new-address ed25519` | Create a new address |
| `sui client addresses` | List local addresses + aliases |
| `sui client balance` | Check SUI balance |
| `sui client gas` | List gas coin objects |

## Getting test tokens (faucet)

Testnet/Devnet tokens are free and have no value.

| Method | How |
|---|---|
| Web faucet | `faucet.sui.io` — enter address, pick network, request |
| CLI (Devnet, Testnet, Localnet) | `sui client faucet` (uses the active network; `--url` overrides) |
| TypeScript SDK | `requestSuiFromFaucetV3({ host, recipient })` from `@mysten/sui/faucet` for the proof-of-work faucets (devnet, testnet or localnet per the `.d.mts`; `getFaucetHost(network)` returns the host); `requestSuiFromFaucetV2()` from the same sub-export for the non-PoW local faucet (`@mysten/sui` 3.2.0 `dist/faucet/faucet-v3.d.mts:25-32`, `faucet.d.mts:17-22`) |
| Discord | `!faucet <ADDRESS>` in `#devnet-faucet` / `#testnet-faucet` |

> **`sui client faucet` works on Testnet too (verified at CLI 1.85.2).** Testnet and Devnet faucets use a proof-of-work API (`GET /v3/challenge`, `POST /v3/gas`; `crates/sui/src/faucet.rs:4`), and the payout goes to the recipient's **address balance**, not a `Coin` object (`crates/sui/src/client_commands.rs:3081-3091` @ `mainnet-v1.85.2`: "sent {amount} to the address balance of …"). `--url` takes the PoW faucet base URL (e.g. `https://faucet.testnet.sui.io`) or, for a non-PoW faucet such as the local one of `sui start --with-faucet`, its full `/gas` or `/v2/gas` URL (`client_commands.rs:246-258`, `faucet.rs:148-156`; the active-network default is `find_faucet_url`, `client_commands.rs:4556-4575`). Check the result with `sui client balance` or `sui client gas`; at 1.86.1 the latter lists coin objects plus an `address balance` row (`crates/sui/src/client_commands.rs:2283-2292` @ `mainnet-v1.86.1`). Faucets are rate-limited.

## Coin management

"Cannot find gas coin for signer address" → first see where the SUI is:

```bash
sui client balance --with-coins   # each coin's object ID and balance, plus the address balance
```

- SUI may sit in the **address balance** (faucet payouts do) rather than in a coin. When the CLI leaves gas selection to the full node, the node pays from the address balance if the transaction never touches the gas coin and that balance covers the budget (`crates/sui/src/client_commands.rs:3636-3670` @ `mainnet-v1.86.1`).
- If your only coin is also an input of the PTB, use `gas` for that input (`--split-coins gas "[1000]"`) instead of its object ID.
- Many tiny coins but none big enough for gas → merge with `sui client ptb`:

```bash
# Merge one coin into another
sui client ptb --merge-coins @0xPRIMARY_COIN_ID "[@0xCOIN_TO_MERGE_ID]"
# Merge several at once
sui client ptb --merge-coins @0xPRIMARY_COIN_ID "[@0xCOIN_A, @0xCOIN_B, @0xCOIN_C]"
```

Use `sui client ptb` for all CLI transaction operations — avoid legacy single-purpose helpers (`merge-coin`, `split-coin`, `transfer`) which are less composable and may be deprecated.

## Explorers

Inspect transactions/objects/addresses with SuiVision (`suivision.xyz`) or Suiscan (`suiscan.xyz`). Use `sui replay` to locally re-execute a past transaction for debugging.

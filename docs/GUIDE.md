# SUI Dev Agents - Complete Usage Guide

Complete guide to building production-ready SUI blockchain applications using the sui-dev-agents plugin. Aligned with SUI SDK v3, dApp Kit v3, and Move 2024 Edition.

## Table of Contents

1. [Installation](#installation)
2. [Commands](#commands)
3. [Skills](#skills)
4. [Agents](#agents)
5. [MCP Server & Agent Wallet](#mcp-server--agent-wallet)
6. [Hooks](#hooks)
7. [Rules](#rules)
8. [Developer Tools](#developer-tools)
9. [Examples](#examples)
10. [Workflows](#workflows)

---

## Installation

### Install from Marketplace

```bash
/plugin marketplace add first-mover-tw/sui-dev-agents
/plugin install sui-dev-agents
```

### Direct Installation

```bash
/plugin install first-mover-tw/sui-dev-agents
```

### Post-Installation Setup

1. Install rules for code quality:
```bash
bash ~/.claude/plugins/sui-dev-agents/scripts/install-rules.sh
```

2. Verify SUI environment:
```bash
bash ~/.claude/plugins/sui-dev-agents/scripts/check-sui-env.sh
```

---

## Commands

Fast, focused operations for common tasks. Commands are invoked with `/sui-dev-agents:` prefix.

### `/sui-dev-agents:init`

Initialize new SUI Move project with proper structure.

**Usage:**
```bash
/sui-dev-agents:init
```

**Prompts:**
- Project name (required)
- Description (optional)
- Target directory (default: current)

**Creates:**
- Project structure via `sui move new`
- Enhanced `Move.toml` (edition set, no explicit framework dependency — implicit)
- Test directories and scaffolds
- Git repository with initial commit
- Documentation files

**Example:**
```bash
/sui-dev-agents:init
→ Project name: my-nft-collection
→ Description: NFT collection with dynamic traits
→ ✅ Created at ./my-nft-collection/
```

### `/sui-dev-agents:build`

Build Move contracts with syntax verification.

**Usage:**
```bash
/sui-dev-agents:build
```

**Actions:**
- Runs `sui move build`
- Shows compilation errors with line numbers
- Verifies syntax correctness
- Reports build time

**Example:**
```bash
/sui-dev-agents:build
→ Building...
→ ✅ Build successful (2.3s)
→ 📦 Package ID: 0x...
```

### `/sui-dev-agents:test`

Run comprehensive test suite.

**Usage:**
```bash
/sui-dev-agents:test
```

**Includes:**
- Unit tests in `sources/`
- Integration tests in `tests/`
- Gas benchmarks
- Test coverage report

**Options:**
- Filter tests by pattern (regex)
- Gas profiling mode
- Verbose output

**Example:**
```bash
/sui-dev-agents:test
→ Running 15 tests...
→ ✅ 15 passed, 0 failed
→ Gas usage: 1.2M avg
```

### `/sui-dev-agents:deploy`

Deploy contracts to network. Runs only when you type it: Claude cannot start this command on its own.

**Usage:**
```bash
/sui-dev-agents:deploy
```

**Prompts:**
- Target network (devnet/testnet/mainnet)
- Confirmation for testnet/mainnet
- Gas budget

**Actions:**
- Builds contracts
- Publishes to selected network
- Saves package ID to config
- Updates deployment docs

**Example:**
```bash
/sui-dev-agents:deploy
→ Network: devnet
→ Gas budget: 100000000
→ ✅ Deployed at 0xABC...
```

### `/sui-dev-agents:audit`

Security audit and vulnerability scan.

**Usage:**
```bash
/sui-dev-agents:audit
```

**Checks:**
- OWASP vulnerability patterns
- Reentrancy risks
- Integer overflow/underflow
- Access control issues
- Gas optimization opportunities

**Output:**
- Severity levels (Critical/High/Medium/Low)
- Line numbers and descriptions
- Remediation suggestions

**Example:**
```bash
/sui-dev-agents:audit
→ Scanning 8 Move files...
→ ⚠️  2 medium issues found
→ ✅ No critical issues
```

### `/sui-dev-agents:upgrade`

Upgrade deployed contracts. Runs only when you type it: Claude cannot start this command on its own.

**Usage:**
```bash
/sui-dev-agents:upgrade
```

**Prompts:**
- Package ID to upgrade
- Upgrade capability object
- Migration strategy

**Actions:**
- Compatibility verification
- Upgrade policy validation
- Publishes upgrade
- Updates package references

**Example:**
```bash
/sui-dev-agents:upgrade
→ Current: 0xABC...
→ ✅ Upgraded to 0xDEF...
```

### `/sui-dev-agents:gas`

Generate gas usage report.

**Usage:**
```bash
/sui-dev-agents:gas
```

**Reports:**
- Per-function gas costs
- Transaction gas estimates
- Storage costs
- Optimization suggestions

**Output:**
- Detailed CSV report
- Summary statistics
- Cost comparison

**Example:**
```bash
/sui-dev-agents:gas
→ mint_nft: 1.2M gas
→ transfer: 800K gas
→ Total: 2.0M gas
```

### `/sui-dev-agents:mcp-status`

Check MCP server connection and available tools.

**Usage:**
```bash
/mcp-status
→ Server: sui-dev-mcp (gRPC)
→ Network: testnet
→ Tools: 15 available
```

### `/sui-dev-agents:wallet-status`

Check agent wallet address and balance.

**Usage:**
```bash
/wallet-status
→ Address: 0x1234...
→ Balance: 1.5 SUI
→ Network: testnet
```

---

## Skills

Skills are invoked with `/` prefix (e.g., `/sui-architect`).

### Core Development Skills

#### `/sui-full-stack`
Complete end-to-end project workflow with Git integration.

**Phases:**
0. Git initialization
1. Architecture planning
2. Smart contract development
3. Frontend integration
4. Full-stack integration
5. Testing
6. Deployment
7. Documentation

**Best for:** New complete projects

#### `/sui-architect`
Architecture planning and specification generation.

**Outputs:**
- `docs/specs/YYYY-MM-DD-{project}-spec.md`
- Architecture diagrams (text-based)
- Security threat model
- Component interactions

**Best for:** Design phase, complex systems

#### `/sui-developer`
Move smart contract development with quality checks.

**Features:**
- Move 2024 Edition best practices
- Real-time syntax validation
- Gas optimization suggestions
- Security pattern enforcement

**Best for:** Contract implementation

#### `/sui-ts-sdk`
TypeScript SDK v3 integration — PTB construction, queries, sponsored transactions, BCS encoding.

**Features:**
- Programmable Transaction Blocks (PTB)
- Client queries and event subscriptions
- Sponsored transactions
- v1 → v2 migration reference

**Best for:** Backend/CLI SDK usage, transaction construction

#### `/sui-frontend`
React/Next.js/Vue frontend integration.

**Includes:**
- Wallet integration (@mysten/dapp-kit v2)
- SDK setup (@mysten/sui v3)
- Transaction builders
- Component templates

**Best for:** Frontend development

#### `/sui-tester`
Comprehensive testing framework.

**Test Types:**
- Unit tests (Move)
- Integration tests (Move)
- E2E tests (TypeScript)
- Gas benchmarks

**Best for:** Quality assurance

#### `/sui-deployer`
Staged deployment to networks.

**Networks:**
- Devnet (quick iteration)
- Testnet (confirmation required)
- Mainnet (full security checklist)

Every publish runs in the main conversation, where the hook asks you first; a subagent can only dry-run.

**Best for:** Production deployment

### Security & Analysis Skills

#### `/sui-red-team`
Adversarial security testing with automated attack simulation.

**Features:**
- 8 attack categories (reentrancy, flash loan, overflow, access control, etc.)
- Configurable rounds (default 10)
- `--keep-tests` to preserve generated attack tests
- Security report with EXPLOITED/SUSPICIOUS/DEFENDED classification

**Best for:** Pre-deployment security validation

#### `/sui-decompile`
On-chain contract reverse engineering and source retrieval.

**Methods:**
- SUI CLI (fastest, no browser)
- Suivision Explorer (verified source)
- Suiscan Explorer (fallback)

**Best for:** Studying existing on-chain contracts

#### `/move-code-quality`
Move Book code quality checklist analysis.

**Best for:** Code quality gate before deployment

#### `/sui-wallet`
Agent wallet operations via MCP server.

**Features:**
- Dry run → you approve → `sui_wallet_execute` sends exactly what was simulated
- Transfer, call, publish operations
- SDK-based PTB (no CLI shell injection risk)

**Best for:** On-chain transactions from Claude Code

### Infrastructure Skills

#### `/sui-security-guard`
Security scanning and vulnerability detection.

**Modes:**
- `standard` - Common vulnerabilities
- `strict` - Enhanced checks
- `paranoid` - Maximum scrutiny

**Best for:** Security audits

#### `/sui-docs-query`
Latest SUI documentation lookup.

**Sources:**
- Official SUI docs
- Move Book
- API references
- Protocol updates

**Best for:** Looking up APIs

### Ecosystem Integration Skills

#### `/sui-kiosk`
NFT marketplace protocol integration.

**Features:**
- Transfer policies
- Royalty enforcement
- List/purchase flows
- Kiosk management

#### `/sui-zklogin`
Zero-knowledge authentication.

**Features:**
- OAuth provider integration
- zkProof generation
- On-chain verification
- Session management

#### `/sui-deepbook`
DEX protocol integration.

**Features:**
- Order book management
- Liquidity pools
- Trading flows
- Price oracles

#### `/sui-walrus`
Decentralized storage integration.

**Features:**
- Blob storage
- Metadata management
- IPFS-like addressing
- Storage costs

---

## Agents

Agents are used for complex multi-step orchestration via the Agent tool.

### Agent Hierarchy

```
sui-supreme
├── sui-core-agent          (runs the sui-full-stack skill; calls the phase subagents below directly)
├── sui-infrastructure-agent
│   ├── sui-docs-query-subagent
│   └── sui-security-guard-subagent
├── sui-development-agent
│   ├── sui-architect-subagent
│   ├── sui-developer-subagent
│   ├── sui-frontend-subagent
│   ├── sui-tester-subagent
│   └── sui-deployer-subagent
└── sui-ecosystem-agent
    ├── sui-kiosk-subagent
    ├── sui-zklogin-subagent
    ├── sui-deepbook-subagent
    ├── sui-walrus-subagent
    └── [more ecosystem subagents]
```

### Using Agents

**Example 1: Complete Project Build**
```typescript
Agent({
  subagent_type: "sui-supreme",
  prompt: "Build a DeFi AMM with DeepBook integration",
  description: "DeFi AMM complete build"
})
```

**Example 2: Specific Development Phase**
```typescript
Agent({
  subagent_type: "sui-development-agent",
  prompt: "Implement staking contract with time-locks",
  description: "Staking contract"
})
```

**Example 3: Ecosystem Integration**
```typescript
Agent({
  subagent_type: "sui-ecosystem-agent",
  prompt: "Add Walrus storage for NFT metadata",
  description: "Walrus integration"
})
```

---

## MCP Server & Agent Wallet

### Overview

Built-in MCP server (`mcp-server/`) provides 15 tools for on-chain data queries and wallet operations. It ships as one prebuilt file, `mcp-server/bundle/server.mjs`, so there is nothing to install: it needs only Node.js 22 or newer on `PATH`. Uses a single **gRPC client** (`SuiGrpcClient`, `@mysten/sui` SDK v3) for all tools — gRPC-only; the earlier JSON-RPC path has been removed. All responses use `safeStringify` for consistent BigInt handling.

### Query Tools (10)

| Tool | Description |
|------|-------------|
| `sui_get_balance` | All coin balances for an address |
| `sui_get_object` | Object details by ID |
| `sui_get_owned_objects` | Objects owned by address |
| `sui_get_coins` | Coin objects with pagination |
| `sui_get_events` | Events by transaction digest |
| `sui_get_transaction` | Transaction details |
| `sui_dry_run` | Simulate transaction execution |
| `sui_get_latest_checkpoint` | Latest checkpoint number |
| `sui_resolve_name` | SuiNS bidirectional name resolution |
| `sui_get_package` | Package modules, structs, functions |

### Wallet Tools (5)

| Tool | Description |
|------|-------------|
| `sui_wallet_status` | Active address, network and SUI balance |
| `sui_wallet_transfer` | Dry-run a SUI transfer; returns a `pending_id` and a `summary` |
| `sui_wallet_call` | Dry-run a Move function call; returns a `pending_id` and a `summary` |
| `sui_wallet_publish` | Build a package and dry-run its publish; returns a `pending_id` and a `summary` |
| `sui_wallet_execute` | Sign and submit the transaction behind a `pending_id`; takes `pending_id`, `confirm_network` and `confirm_summary` |

**Security model:**

- The dry-run tools (`sui_wallet_transfer`, `_call`, `_publish`) never sign. They return `status: "PENDING_APPROVAL"` with `pending_id`, `summary`, `network`, `chain_id`, `signer`, the dry-run result and an `instruction`.
- `sui_wallet_execute` signs the stored transaction, byte for byte what was simulated, only if the node's chain id matches the server's `SUI_NETWORK` label and `confirm_network`, and only for the address that simulated it. A `pending_id` works once, expires after 10 minutes, and at most 20 wait at a time (in the server's memory).
- `summary` is one line the server builds from the values the transaction was built from, for example `transfer 100000000 MIST to 0x… from 0x… on testnet`. On mainnet it starts with `MAINNET (real funds): `. `sui_wallet_execute` must repeat it exactly in `confirm_summary`; on any difference the server signs nothing, keeps the `pending_id` usable and does not say what the right line is. Target, gas budget, signer and network come before the arguments or the path, so a long line loses only the end of those. So what the approval shows is the server's own description of what gets signed.
- `sui_wallet_call` reads the function's parameter types from the node and encodes each string in `args` by its type: objects, `u8` to `u256`, `bool`, `address`, `0x2::object::ID` and the two standard string types. The summary shows what was encoded, for example `args=[u64 1000000, object 0x…06]`. Values that do not fit, a wrong number of arguments and other parameter types (vectors, `Option`, a generic `T` by value) are refused at the dry run. A reference parameter is always taken as an object, so functions that take `&String`, `&u64`, `&ID` or `&vector<…>` cannot be called with this tool. `type_args` must be type tags with hex addresses; Move Registry names are refused there and in `package_id`.
- `sui_wallet_execute` carries `requiresUserInteraction`, so Claude Code asks a person on every call, even when an allow rule covers the tool. Its dialog lists the arguments of the call: `pending_id`, `confirm_network` and `confirm_summary`. Read the summary there: it is the line the server will check against the transaction. `confirm_network` names the network too, and the bundled server starts the summary with `MAINNET (real funds): ` on mainnet. Where nobody can answer, the call is refused.
- `sui_wallet_execute` answers with one of three statuses, read from the effects in the node's answer. `EXECUTED`: the effects report success. `FAILED_ON_CHAIN` (an error result, with `error`): the effects report a failure, so the transaction reached the chain, gas was charged and nothing else changed. `SUBMITTED`: the answer holds no effects or contradicts itself, so it does not say how the transaction went. Every answer carries `digest`, computed from the bytes that were signed: look it up. In all three the `pending_id` is used up.
- If the key cannot be loaded or signing fails, the answer says that nothing was sent. If the submission itself throws (the request failed on the way, or the node answered something the SDK cannot read), the message starts with `Result unknown`: the transaction may still have reached the network, and the message gives its digest to look up before preparing it again.
- `sui_wallet_transfer` takes a `recipient` only as `0x` followed by all 64 hex digits, and an `amount` only if it is a positive number of SUI with at most 9 decimals and 15 significant digits; the MIST in the summary are read from its decimal digits. The digits are counted on the number as the server receives it: an amount written with more digits than a JSON number holds (`20000000.000000001`) arrives already rounded, so the MIST in the summary are what counts. The most a transfer takes is 18446744073.709551615 SUI (2^64 - 1 MIST); with 15 significant digits that is `18446744073.7095`. `gas_budget` has to be a whole number of MIST, from 1 to 9007199254740991. A larger budget is refused as too large. So is a larger amount written with 15 significant digits or fewer; one written with more is refused for its digits, whatever its size.
- The `wallet-execute-guard` and `tx-approval-guard` hooks (below) cover the MCP path and direct `sui client` commands. They are reminders, not a sandbox.

### Configuration

Set `SUI_NETWORK` to `mainnet`, `testnet`, `devnet` or `localnet` (default: testnet; any other value stops the server at startup) and optionally `SUI_GRPC_URL` to override the gRPC endpoint. Only point `SUI_GRPC_URL` at nodes you trust — transaction resolution depends on its object data. localnet gRPC is unverified; override via `SUI_GRPC_URL` if needed.

---

## Hooks

Automatic verification hooks in `hooks/hooks.json`.

### PreToolUse Hooks (4)

| Hook | Trigger | Purpose |
|------|---------|---------|
| `gas-budget-guard` | `Bash` with `sui client publish` / `upgrade` and `--gas-budget` of 10 SUI or more | Ask for confirmation of a simulation with such a budget; for a command that signs, `tx-approval-guard` decides instead, and its question mentions the budget |
| `red-team-guard` | `Bash` with `sui client publish` / `upgrade` | Remind Claude that the `sui-red-team` skill can be run first |
| `tx-approval-guard` | `Bash` with a `sui client` command that signs or broadcasts (`publish`, `upgrade`, `call`, `ptb`, `transfer*`, `pay*`, `send-funds`, ...), a `sui client switch`, or a script file that signs or changes the CLI's environment | Ask in the main conversation; refuse signing in a subagent |
| `wallet-execute-guard` | The `sui-dev-mcp` tools `sui_wallet_execute`, `_transfer`, `_call` and `_publish` | Ask before `sui_wallet_execute` (the dialog lists the call's arguments, the summary among them); refuse it in a subagent; dry runs pass |

**`tx-approval-guard` in detail:**

- **Network and signer.** The question shows the env alias, the chain id the node reports and the signer, with `MAINNET:` first on mainnet. A specific network is named only when the whole command is readable (`cd <dir>` and literal `sui client` calls that agree on the env); otherwise, or when the lookup fails, the first line is `NETWORK UNKNOWN`. Pin the env with `--client.env <alias>` directly after `sui client`.
- **Subagents never sign.** In a subagent every signing command that the hook can read is refused, on every network, without calling `sui` (see the known limits below for what it cannot read). It can still simulate.
- **Simulations.** `--dry-run`, `--dev-inspect`, `--preview`, `--serialize-unsigned-transaction`, `--help` and `-h` pass without a question when the line can be read exactly: plain words, `$NAME` variables, simple quoted strings, output redirections, and `;`, `&&`, `|` between commands. `sudo sui client publish --dry-run`, `bash -c "sui client publish --dry-run"`, a command substitution, a here-string or a trailing comment are asked anyway (refused in a subagent).
- **`sui client switch`.** It passes without a question only when every switch call is written plainly with literal `--address`, `--env <alias on a non-mainnet chain>`, `--json`, `-q`/`--quiet` or `--help`/`-h`. Otherwise it asks; a subagent is refused.
- **Scripts.** A script the command runs (`bash x.sh`, `source x.sh`, `./x`) is read one level deep. One with a signing line is asked (refused in a subagent), and so is one that cannot be read (missing, or over 262144 bytes) whose name says deploy, publish, upgrade or mainnet. A script that signs nothing and runs `sui client switch`, `new-env` or `remove-env` (other than with `--help` or `-h`) is asked and refused the same way: the env or address it leaves active is not read, so the question says to treat it as mainnet.
- **Size bounds.** A command over 131072 bytes, more than 50 lines or 200 `;&|` pieces that sign, or more than 20 script files, 8 seconds of reading them, or too many directory changes to follow, ends in a question (refused in a subagent) rather than going through unread. A hostile command near the 131072-byte cap can take the hook several seconds; on a heavily overloaded machine it could reach the hook's 30-second time limit, after which Claude Code runs the command.

**`wallet-execute-guard` in detail:** the hook refuses the call in a subagent, and in the main conversation returns `ask` with a reason. For `sui_wallet_execute` on the bundled server, Claude Code (tried on 2.1.358) shows its own dialog with the call's three arguments and does not show that reason, so do not count on the lines below reaching the person there. The reason holds `Network (declared):` (what the call put in `confirm_network`), `Pending:` (the `pending_id`) and `Transaction (declared):` (the `confirm_summary`, cut with ` (cut)` after 700 characters; a summary from the bundled server is shorter). For the bundled server it adds that the server signs only if that line and the network match. The first line is `MAINNET:` for a declared mainnet, and `NETWORK UNKNOWN` when the server is not the plugin's bundled one or `confirm_network` is missing or unknown. A `CONTENTS UNKNOWN:` line follows (or comes first) when `confirm_summary` is missing, empty or not text, and `CONTENTS INCOMPLETE:` in the same place when the server had to cut the summary. The dry-run tools pass, except on an older or hand-configured server that still takes `execute` on them: then they are asked, with `NETWORK UNKNOWN` and an `Action:` line.

### UserPromptSubmit Hook (1)

| Hook | Trigger | Purpose |
|------|---------|---------|
| `mainnet-guard` | Prompt mentions mainnet together with publish/upgrade/deploy/migrate (English or Chinese) | Add a pre-flight checklist to Claude's context |

### PostToolUse Hooks (2)

| Hook | Trigger | Purpose |
|------|---------|---------|
| `move-lint` | `Edit`/`Write` on `.move` files | Run `sui move build --test` on the owning package; on failure, give Claude the compiler output |
| `jsonrpc-warn` | `Edit`/`Write` on TypeScript and JavaScript files | Tell Claude which lines use removed JSON-RPC calls or `SuiJsonRpcClient` |

### SessionStart Hook (1)

| Hook | Trigger | Purpose |
|------|---------|---------|
| `active-env` | Session starts | Display active SUI network |

### Stop Hook (1)

| Hook | Trigger | Purpose |
|------|---------|---------|
| `test-reminder` | Claude finishes a turn | Show the user a reminder to run tests if `.move` files differ from `HEAD` |

**Configuration:** `hooks/hooks.json` — all hook scripts in `scripts/hooks/`

**Requirements and limits:**

- The hook scripts need `bash` and `jq`. Without `jq` a hook reports an error, does nothing, and does not block the tool call. Shells without `bash` (PowerShell-only Windows) are not supported.
- Where nobody can answer a confirmation (`claude -p`, background agents), Claude Code treats the question as a denial and shows Claude the reason. `sui_wallet_execute` is refused there too. Simulate with `--dry-run` or the wallet dry-run tools, and sign from an interactive session or your own terminal.
- `move-lint` runs a real build after each `.move` edit: it writes `build/`, may update `Move.lock`, may fetch dependencies, and is cancelled after 120 seconds. It stays off until the sui client is configured (`~/.sui/sui_config/client.yaml`, or `$SUI_CONFIG_DIR/client.yaml`).

### Known limits of the signing guards

The hooks read text; they are not a sandbox. They stop the ordinary way of signing without a person seeing it, not someone who sets out to obfuscate a shell command.

**Not seen by the Bash hook (runs with no question):**

- A program name or subcommand that is not written out: held in a variable (`$CLI client publish` where the name gives no hint, `a="client publish"; sui $a`, `set -- client publish; sui "$@"`), built by brace expansion (`sui {client,publish}`), a glob, `${IFS}`, a command substitution inside a word (`pub$(:)lish`), an alias, `eval`, words split across adjacent quoted strings inside `bash -c '…'`, `xargs` fed from `echo`, or zsh-only expansions. (Separately, a gas budget passed as a variable is missed only by the budget check in `gas-budget-guard`; a publish that signs is still asked when the hook can read it.)
- A `sui client switch` hidden the same way when the command spells no `sui client` call at all; with `sui` and `client` both in variables behind `sudo`, `nohup`, `nice`, `timeout` or a prefix that has options (`env -i`, `time -p`, `command -p` before `$S $C switch`); or with `sui` in a variable and the word `switch` broken by quotes or a backslash (`$S client sw""itch`) or in a variable itself.
- `sui client new-env` typed as the command itself, with no `sui client switch` in the same command. A script that runs it is asked about (see Scripts above); the same line typed directly is not.
- Scripts beyond the first level: what a script runs in turn, `make`, `npm run`, Python or Node programs. Also a path held in a variable (`$PWD/ship.sh`), a script fed to a shell on stdin, a directory created earlier in the same command, a launcher other than `sudo`, `env`, `time`, `nohup`, `exec`, `command`, `timeout`, `gtimeout`, `nice` and `xargs`, a redirection before the command (`2>/dev/null ./ship.sh`), a directly executed file whose `#!` names dash or ksh and has no shell suffix, `bash - ship.sh`, a path with spaces after `bash -norc`, and a heredoc whose body is run by a shell named on a later line.
- A heredoc fed to a shell that is named only inside quotes (`"$SHELL" <<EOF`, `"bash" <<EOF`, `| sudo "sh"`, `su - bob -c "bash -s" <<EOF`) is read as plain text: a missing deploy-named script in it is not judged by its name. A script that exists and signs, and a signing or switching line written out in the text, are still caught.
- Text that spells `<<WORD` inside a double-quoted string that also holds `$(…)` is taken for a heredoc, and a `case` pattern's `)` inside `$( … )` ends the substitution early for the hook. After either, a script path with spaces or a missing deploy-named script can be missed.
- Without `--client.env`, the active env is read when the question is asked and used by `sui` later. Another terminal or session can switch it in between.

**Asked or refused more than needed (the cost of broad detection):**

- A subagent is refused any command that spells a signing call, even inside `grep`, a commit message or a heredoc. The same text asks in the main conversation, as does `sui client objects | grep transfer`.
- `git switch` next to a `sui client` call, when a path or word is `sui` or `client` (`sui client envs; git -C ~/code/sui switch dev`), or when `git` itself is in a variable (`$GIT switch dev`, also behind a shell keyword).
- In a command with an allowed `sui client switch`, anything else that contains the word `switch` and is not plainly readable: the word in quotes (`echo "Switched to testnet"`, `git commit -m 'feat: switch'`), in a comment, or in heredoc text on a line with anything but plain words (quotes, backquotes, `!`, `(`, `*`). These ask, and are refused for a subagent.
- A heredoc with a deploy-like path in its text, when the line that opens it has an unquoted shell word, even in a comment (`cat > notes.md <<'EOF' # bash`), or an escaped quote outside a string before the `<<` (`'it'\''s'`, `it\'s`).
- `bash` as a mere argument, when an option value or the word after it is named like a deploy script (`grep -rn bash -o publish`).
- A script that switches to a test network (`sui client switch --env testnet`), one that only prints such a command (`echo 'run: sui client switch --env testnet'`), and one with a `sui client` call and another command's `switch` on the same line (`sui client gas; git switch main`).
- A Bash call whose hook input `jq` cannot parse is refused (retry with plain text); so is a wallet call.
- Commands over the size bounds.

**Environment:** with `jq` missing, or failing on every call (for example a syntax error in `~/.jq`), the hooks are skipped. With `sui` missing, slow or answering something unexpected, the network is `NETWORK UNKNOWN` and you are still asked.

**MCP:**

- The hook matches a server named `sui-dev-mcp` (bundled, or configured by hand under that name). This server registered under another name is covered only by `requiresUserInteraction`; another wallet server is not covered at all.
- For `sui_wallet_execute` on the bundled server, Claude Code shows the call's arguments and not the hook's reason (tried on 2.1.358 with a testnet transfer; for `sui client` commands it does show the reason). So do not count on the hook's first lines there: a cut summary is recognisable by its ` ...(cut <n> more) sha256=…` ending, and mainnet by the summary's first words, which the bundled server writes. The dialog's title names the server (`plugin:sui-dev-agents:sui-dev-mcp` for the bundled one). Whether the reason, with `NETWORK UNKNOWN` or `CONTENTS UNKNOWN`, is shown for a server that does not mark the tool `requiresUserInteraction` was not tried.
- The question for `sui_wallet_execute` shows the server's summary of the arguments, not the effects of the transaction. For a publish that is the number of modules and dependencies, one digest over the bytecode and the dependency ids, and the path, not the code itself; the ids are in `dependencies` of the dry-run result. A summary over 600 characters is cut at the end, with a mark and a digest of the whole line (the hook's reason then says `CONTENTS INCOMPLETE`): read the full `type_args` and `args` (or `package_path`) in the dry-run result.
- A recipient, package or signer is shown as the full 64-digit address. A transfer refuses a recipient that is not written out in full, and a call refuses an argument for a parameter of type `address` that is not: any 32 bytes are an address, so one typed a digit short would pass the dry run and name somebody else. In a call, a short package id, object id (also for a parameter of type `ID`) or type argument (`0x2`, `0x6`) is still accepted and shown padded: one typed a digit short is visible as a padded address, but not refused, so compare it with the one you meant.
- The parameter types come from the node, like the simulation itself: use a node you trust. The line says which values a call passes, not what the function does with them.
- An older or hand-configured server gets no such binding: the line is then only what the call declares, and the question does not vouch for it.
- `EXECUTED` is what the node answered at submission. `SUBMITTED` leaves the outcome open (see above).

**A second layer:** permission rules in your settings ask independently of the hooks. They are also text matching, and this Bash rule asks for read-only `sui client` commands too:

```json
{
  "permissions": {
    "ask": [
      "Bash(sui client:*)",
      "mcp__plugin_sui-dev-agents_sui-dev-mcp__sui_wallet_execute"
    ]
  }
}
```

---

## Rules

Installable coding conventions in `rules/`.

### Installation

```bash
bash ~/.claude/plugins/sui-dev-agents/scripts/install-rules.sh
```

Installs to: `~/.claude/rules/`

### Rule Files

#### `sui-move/conventions.md`
- Module structure patterns
- Naming conventions (PascalCase, snake_case)
- Entry function patterns
- TxContext positioning (Protocol 124)
- Error handling conventions

#### `sui-move/security.md`
- Access control patterns
- Reentrancy prevention
- Integer overflow checks
- Capability management
- Shared object safety

#### `sui-move/testing.md`
- Test organization (sources/ vs tests/)
- `#[test_only]` usage
- Mock object creation
- Gas profiling patterns
- Test coverage goals

#### `common/code-quality.md`
- Code review checklist
- Documentation standards
- Git commit conventions
- Refactoring guidelines
- Performance considerations

### Using Rules

Rules are automatically applied by Claude in all SUI projects. They provide:
- Consistent code style
- Security best practices
- Test patterns
- Quality standards

---

## Developer Tools

### MCP Server (`mcp-server/`)

Built-in MCP server with 15 gRPC tools. Loaded automatically from `mcpServers` in the plugin manifest (`.claude-plugin/plugin.json`). The repository has no `.mcp.json` at its root on purpose: Claude Code would read one as project configuration when you open the repository itself, where `${CLAUDE_PLUGIN_ROOT}` has no value. To run the plugin from a working tree, MCP server included, start Claude Code with `claude --plugin-dir <path to the repository>`.

The plugin runs `mcp-server/bundle/server.mjs`, a single file built from `mcp-server/src/` with all of its npm dependencies inside (their licences are in `THIRD-PARTY-NOTICES.txt` next to it). After changing the source or a dependency, rebuild and commit it:
```bash
cd mcp-server && npm ci && npm run bundle
```
CI rebuilds the bundle and fails if the committed file differs. The bundle carries the dependency versions in `mcp-server/package-lock.json`; an SDK or MCP security fix reaches users only when the bundle is rebuilt and released.

### LSP Configuration (`.lsp.json`)

move-analyzer LSP configuration for IDE integration.

**Usage:** nothing to copy. Claude Code reads the file from the installed plugin; it only needs `move-analyzer` on your `PATH` (see the `sui-install` skill).

**Provides:**
- Move syntax highlighting
- Autocomplete
- Go to definition
- Type checking

---

## Examples

Complete starter projects in `examples/`.

### starter-nft

NFT collection with Kiosk integration.

**Includes:**
- `sources/nft.move` - NFT module
- `sources/collection.move` - Collection management
- TypeScript SDK integration
- Frontend components
- Deployment scripts

**Usage:**
```bash
cp -r ~/.claude/plugins/sui-dev-agents/examples/starter-nft ./my-nft
cd my-nft
/sui-dev-agents:build
/sui-dev-agents:test
/sui-dev-agents:deploy
```

### starter-defi

DeFi AMM with liquidity pools.

**Includes:**
- `sources/pool.move` - Liquidity pool
- `sources/swap.move` - Token swapping
- `sources/farming.move` - Yield farming
- Price oracle integration
- Frontend dashboard

### starter-dao

DAO governance with voting.

**Includes:**
- `sources/governance.move` - Proposal system
- `sources/voting.move` - Voting mechanism
- `sources/treasury.move` - Treasury management
- Multi-sig support
- Admin dashboard

### CLAUDE.md Template

Project-specific Claude instructions.

**Usage:**
```bash
cp ~/.claude/plugins/sui-dev-agents/examples/CLAUDE.md ./.claude/
# Edit to customize for your project
```

**Includes:**
- Project context
- Coding conventions
- Deployment procedures
- Testing strategies

---

## Workflows

### Workflow 1: Quick Iteration

For fast development cycles:

```bash
# 1. Initialize
/sui-dev-agents:init

# 2. Write code
# ... edit Move files ...

# 3. Build (hook auto-verifies on save)
/sui-dev-agents:build

# 4. Test
/sui-dev-agents:test

# 5. Audit
/sui-dev-agents:audit

# 6. Deploy
/sui-dev-agents:deploy

# 7. Check gas
/sui-dev-agents:gas
```

### Workflow 2: Complete Project

For full project setup:

```bash
# 1. Install rules first
bash ~/.claude/plugins/sui-dev-agents/scripts/install-rules.sh

# 2. Run full-stack skill
/sui-full-stack
→ Guided through all phases
→ Git integration automatic
→ Production-ready output

# 3. Verify deployment
/sui-dev-agents:audit
```

### Workflow 3: Example-Based Start

Start from template:

```bash
# 1. Copy starter
cp -r ~/.claude/plugins/sui-dev-agents/examples/starter-nft ./my-project

# 2. Customize
cd my-project
# ... edit Move files ...

# 3. Quick deploy
/sui-dev-agents:build
/sui-dev-agents:test
/sui-dev-agents:deploy
```

### Workflow 4: Existing Project Enhancement

Add features to existing project:

```bash
# 1. Update architecture
/sui-architect --update

# 2. Add ecosystem integration
/sui-zklogin

# 3. Modify contracts
/sui-developer

# 4. Update frontend
/sui-frontend

# 5. Test and upgrade
/sui-dev-agents:test
/sui-dev-agents:upgrade
```

---

## Advanced Topics

### Custom Hooks

Modify `hooks/hooks.json` for project-specific automation.

### Custom Rules

Add project rules to `.claude/rules/` for consistent patterns.

### Agent Composition

Combine multiple agents for complex workflows.

### Performance Optimization

Use gas reports and profiling for optimization.

---

## Troubleshooting

### Commands Not Found

```bash
# Verify plugin installation
/plugin list

# Reinstall if needed
/plugin install sui-dev-agents
```

### Hooks Not Running

Check hooks configuration:
```bash
cat ~/.claude/plugins/sui-dev-agents/hooks/hooks.json
```

The hook scripts need `jq`. Without it each hook reports an error and does nothing:
```bash
jq --version
```

### Rules Not Applied

Reinstall rules:
```bash
bash ~/.claude/plugins/sui-dev-agents/scripts/install-rules.sh
```

### Build Failures

Verify SUI environment:
```bash
bash ~/.claude/plugins/sui-dev-agents/scripts/check-sui-env.sh
```

---

## Resources

- **Quick Start:** `docs/QUICKSTART.md`
- **Architecture:** `docs/ARCHITECTURE.md`
- **Changelog:** `CHANGELOG.md`
- **Skills:** `skills/*/SKILL.md`
- **Agents:** `agents/*.md`

---

## Data Access Architecture (v1.67+)

SUI provides three data access methods:

| Method | Status | Best For |
|--------|--------|----------|
| **gRPC** | GA | Backend services, real-time streaming, transaction execution |
| **GraphQL RPC** | GA | Frontend queries, complex object graphs, historical data (indexer) |
| **JSON-RPC** | **Shut off on public fullnodes** (permanently deactivated 2026-07-31) | Removed (server code deleted at `mainnet-v1.85.2`) |

- JSON-RPC was removed in `@mysten/sui` 3.0: `@mysten/sui/jsonRpc` survives only as a stub whose constructor throws (its types are `any`, so an import type-checks and then fails at runtime), and the JSON-RPC server code is gone from `MystenLabs/sui` as of `mainnet-v1.85.2`; use `SuiGrpcClient` (`@mysten/sui/grpc`) or `SuiGraphQLClient` (`@mysten/sui/graphql`).
- The plugin's MCP server uses `SuiGrpcClient` for all operations
- Custom RPC users must migrate to gRPC endpoints
- `jsonrpc-warn` hook detects removed JSON-RPC patterns in your code
- See `skills/sui-frontend/references/grpc-reference.md` for details

**Built for Protocol 147 (mainnet v1.86.1), Move 2024 Edition, SUI SDK v3, dApp Kit v3**

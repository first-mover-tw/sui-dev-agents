# SUI Dev Agents

**v2.23.0** — An open-source toolkit built for the SUI community to streamline blockchain development. Provides skills, agents, commands, hooks, rules, and a built-in **MCP Server** for on-chain queries + agent wallet. Aligned with **SUI CLI v1.86+** (Protocol 147, mainnet v1.86.1), **SUI SDK v3** (`@mysten/sui` 3.2.x), **dApp Kit v3** (`@mysten/dapp-kit-react` / `@mysten/dapp-kit-core`), **Move 2024 Edition**, and **gRPC transport** (JSON-RPC shut down on public fullnodes — permanently deactivated 2026-07-31). Integrates [MystenLabs/skills](https://github.com/MystenLabs/skills) as source of truth (it replaces `MystenLabs/sui-dev-skills`, which was retired on 2026-11-02).

Works with **Claude Code** (full plugin) and other AI development tools (rules-only) — see [Platform Guides](docs/platforms/).

## 📦 Installation

### Claude Code (Full Plugin)

```bash
# From Marketplace
/plugin marketplace add first-mover-tw/sui-dev-agents
/plugin install sui-dev-agents

# Or in one step (Claude Code 2.1.275 or later)
/plugin install sui-dev-agents --marketplace first-mover-tw/sui-dev-agents
```

### Other AI Tools (Rules-Only)

Rules and skill prompts are portable markdown — works with any AI-powered development tool. Quick setup for popular CLI tools:

| Tool | Quick Start |
|------|-------------|
| **Antigravity** | `cp -r rules/sui-move/ .antigravity/rules/` |
| **Gemini CLI** | `cat rules/sui-move/conventions.md rules/sui-move/security.md > GEMINI.md` |
| **Codex CLI** | `cat rules/sui-move/conventions.md rules/sui-move/security.md > codex-instructions.md` |
| **OpenCode** | `cp rules/sui-move/conventions.md .opencode/context/sui-conventions.md` |

> Detailed guides for 14 platforms (Cursor, Windsurf, Cline, GitHub Copilot, Zed, Continue, Aider, Augment Code, Amazon Q, and more): **[docs/platforms/](docs/platforms/)**

### Prerequisites

- **SUI CLI** >= 1.69 — `cargo install --locked --git https://github.com/MystenLabs/sui.git sui`
- **Claude Code** >= 1.0 — `npm install -g @anthropic-ai/claude-code`
- **Node.js** >= 22 (the MCP server's SDK requires it), **Rust** (stable), **Git** >= 2.0
- Recommended: [move-analyzer](https://github.com/MystenLabs/sui/tree/main/external-crates/move/crates/move-analyzer), [jq](https://jqlang.github.io/jq/)
- Optional: the official [Sui docs MCP server](https://docs.sui.io/getting-started/sui-mcp-server), which `/sui-docs-query` uses when it is connected — `claude mcp add --transport http sui-docs https://sui.mcp.kapa.ai` (browser sign-in on first use)

## 🚀 Quick Start

```bash
/sui-full-stack                # Full project: architecture → deploy
/sui-dev-agents:init           # Init new Move project
/sui-dev-agents:build          # Build & verify
/sui-dev-agents:test           # Run tests
/sui-dev-agents:deploy         # Deploy to network
/sui-dev-agents:audit          # Security audit
```

## 🔑 Key Features

### 🔒 Security: Audit + Red Team + Decompile

```bash
/sui-security-guard            # Defensive scan, Git hooks, vulnerability detection
/sui-red-team                  # Adversarial testing & exploit simulation (10-round default)
/sui-decompile                 # Reverse-engineer on-chain contracts for analysis
/sui-dev-agents:audit          # Quick security checklist
```

Red Team simulates real attack vectors against your Move contracts — reentrancy, flash loan exploits, access control bypass, overflow attacks, fee rounding bypass — and generates a security report with fixes. Decompile lets you study any on-chain contract via CLI or block explorer.

### ⚡ Full Development Lifecycle

| Phase | Skill | What it does |
|-------|-------|-------------|
| Setup | `/sui-install` | Install Sui CLI (suiup), manage versions, fix version mismatch, client setup |
| Design | `/sui-architect` | Architecture spec generation |
| Design | `/sui-tools-guide` | Choose the right tool/library (Walrus vs IPFS, zkLogin vs Passkey, …) |
| Code | `/sui-developer` | Move contract dev + quality checks |
| SDK | `/sui-ts-sdk` | TypeScript SDK v3 — PTB, queries, sponsored tx |
| Frontend | `/sui-frontend` | React/Next.js + dApp Kit v3 wallet integration |
| Integration | `/sui-move-ts-bridge` | Move↔TS type generation, ABI wrappers, event listeners, E2E wiring |
| Test | `/sui-tester` | Unit, integration, E2E, gas benchmarks, coverage analysis |
| Deploy | `/sui-deployer` | Staged rollout: devnet → testnet → mainnet |
| Quality | `/move-code-quality` | Move Book code quality checklist |
| Versioning | `/sui-compat-matrix` | `@mysten/*` SDK version source-of-truth + bump SOP (CI-enforced) |

### 🧩 Ecosystem Integrations

`/sui-kiosk` (NFT marketplace) · `/sui-zklogin` (ZK auth) · `/sui-deepbook` (CLOB DEX + margin + predict) · `/sui-walrus` (storage + Walrus Memory) · `/sui-passkey` (WebAuthn) · `/sui-suins` (name service) · `/sui-seal` (threshold encryption & access control + Messaging SDK) · `/sui-enoki` (zkLogin-as-a-service + sponsored tx) · `/sui-nautilus` (TEE off-chain compute) · `/sui-indexer` (data pipelines)

### 🛠️ Utilities

`/sui-docs-query` (SUI/Move docs lookup: package-bundled docs, the official Sui docs MCP server, docs.sui.io markdown) · `/sui-wallet` (agent wallet ops via MCP tools; a person approves every send)

### 🔌 MCP Server + Agent Wallet

Built-in MCP server with 15 tools for on-chain queries and wallet operations (gRPC-only). JSON-RPC was removed in `@mysten/sui` 3.0: `@mysten/sui/jsonRpc` survives only as a stub whose constructor throws (its types are `any`, so an import type-checks and then fails at runtime), and the JSON-RPC server code is gone from `MystenLabs/sui` as of `mainnet-v1.85.2`; use `SuiGrpcClient` (`@mysten/sui/grpc`) or `SuiGraphQLClient` (`@mysten/sui/graphql`). Public fullnodes stopped serving JSON-RPC on 2026-07-31. The tools:

```bash
# Query tools (no approval needed)
sui_get_balance, sui_get_object, sui_get_coins, sui_get_events,
sui_get_transaction, sui_get_package, sui_resolve_name, ...

# Wallet tools (dry run → you approve → execute)
sui_wallet_status, sui_wallet_transfer, sui_wallet_call, sui_wallet_publish,
sui_wallet_execute   # the only one that signs; Claude Code asks you on every call
```

```bash
/wallet-status                 # Check agent wallet address + balance
/mcp-status                    # Verify MCP server connection
```

### 🤖 Agent Orchestration

For complex multi-step workflows, agents coordinate automatically:

```
sui-supreme → sui-core-agent / sui-development-agent / sui-ecosystem-agent
              └── 14 specialized subagents (including red-team)
```

### 🪝 Auto Hooks (9 hooks across 5 event types)

- **PreToolUse** — Gas budget guard, red-team reminder before deploy, tx-approval guard and wallet-execute guard (ask before a signing `sui client` command or MCP wallet call, refuse it in a subagent; reminders, not a sandbox)
- **UserPromptSubmit** — Mainnet operation warning
- **PostToolUse** — Build the Move package after `.move` edits and report compile errors, JSON-RPC warning (JSON-RPC was removed in `@mysten/sui` 3.0: `@mysten/sui/jsonRpc` survives only as a stub whose constructor throws, and the JSON-RPC server code is gone from `MystenLabs/sui` as of `mainnet-v1.85.2`)
- **SessionStart** — Show active SUI network
- **Stop** — Remind to run tests if .move files were modified

Hook scripts need `bash` and `jq`. See [docs/GUIDE.md](docs/GUIDE.md#hooks) for what each one does and its limits.

## 🌐 Cross-Platform Usage

Rules and skill prompts are portable markdown — see **[docs/platforms/](docs/platforms/)** for detailed installation guides covering 14 platforms including Cursor, Windsurf, Codex CLI, Gemini CLI, Aider, Cline, OpenCode, Zed, Continue, GitHub Copilot, Augment Code, Amazon Q, and Antigravity.

## ⚙️ Configuration

Skills can be configured via `.sui-full-stack.json`:

```json
{
  "auto_commit": true,
  "git_enabled": true,
  "github_sync": true,
  "quality_gates": true,
  "auto_verify_tests": true,
  "max_test_retries": 5,
  "default_quality_mode": "strict"
}
```

## 🎯 Best Practices

1. **Install rules first** - `bash scripts/install-rules.sh` for consistent code quality
2. **Start with commands** for quick iterations - `/sui-dev-agents:init`, `:build`, `:test`
3. **Use `/sui-full-stack` skill** for new complete projects - handles entire lifecycle
4. **Let hooks verify automatically** - PostToolUse hook checks syntax after edits
5. **Use agents for complex tasks** - let `sui-supreme` orchestrate multi-step workflows
6. **Security first** - run `/sui-dev-agents:audit` or `/sui-security-guard` before commits
7. **Test-driven** - use `/sui-dev-agents:test` throughout development
8. **Git integration** - enable auto-commit for clean history
9. **Start from examples** - copy starter projects for faster setup
10. **Ecosystem tools** - leverage SUI protocols (Kiosk, zkLogin, Walrus)

## 📚 Documentation

- **Quick Start:** `docs/QUICKSTART.md` — 5-minute introduction
- **Complete Guide:** `docs/GUIDE.md` — Full usage guide
- **Architecture:** `docs/ARCHITECTURE.md` — Component design
- **Platform Guides:** `docs/platforms/` — Installation for 14 AI tools
- **Commands:** `skills/{init,build,test,deploy,audit,gas,upgrade,mcp-status,wallet-status}/SKILL.md` — 9 command references
- **Skills:** `skills/sui-*/SKILL.md` and `skills/move-code-quality/SKILL.md` — 27 skill docs
- **Agents:** `agents/*.md` — 19 agent definitions
- **Rules:** `rules/**/*.md` — 5 coding conventions
- **MCP Server:** `mcp-server/` — 15 gRPC tools; ships prebuilt as `mcp-server/bundle/server.mjs`
- **Examples:** `examples/` — Starter projects

## 🔗 Integration with CLAUDE.md

This plugin integrates with your global CLAUDE.md rules:

- **auto_verify:** Automatic test execution and fixing (max 5 retries)
- **auto_quality_suggest:** Prompts for code review after major changes
- **error_recovery:** Auto-retry on API errors (max 5 times)
- **no_overengineering:** Focused, minimal solutions

## 🛠️ Troubleshooting

### SUI CLI Not Found
```bash
cargo install --locked --git https://github.com/MystenLabs/sui.git sui
which sui
```

### Move Build Errors
```bash
sui --version
bash scripts/protocol-version-check.sh
sui move build --force
```

## 📄 License

MIT License - Free to use and modify

## 👤 Author

Ramon Liao

## 🤝 Contributing

This is an open-source project for the SUI developer community. Contributions are welcome!

- **Bug reports & feature requests** — [Open an issue](https://github.com/first-mover-tw/sui-dev-agents/issues)
- **Pull requests** — Fork the repo, create a branch, submit a PR
- **New platform guides** — Add to `docs/platforms/` and update the platform README
- **Skill improvements** — Edit `skills/*/SKILL.md` with better prompts or patterns

PRs run CI (`.github/workflows/validate.yml`): plugin-structure validation, skill code-block type-checking + a `@check:skip` import gate against hallucinated `@mysten/*` APIs, SDK compat-matrix drift detection, a Move framework symbol check that resolves every ` ```move ` block against the pinned `sui` release, and a Move build check that compiles every ` ```move ` block declaring a `module` with the real Move compiler. Before editing skill code, see [`scripts/ci/README.md`](scripts/ci/README.md) — it covers the `@check:skip` syntax and marker rules. Run the checks locally with `bash scripts/ci/check-snippets.sh`, `bash scripts/ci/check-compat-matrix.sh`, `bash scripts/ci/check-move-symbols.sh` and `bash scripts/ci/check-move-build.sh` (the last one needs the pinned `sui` CLI on `PATH`).

---

**From idea to production-ready SUI dApp — guided every step of the way.**

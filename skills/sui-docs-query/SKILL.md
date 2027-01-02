---
name: sui-docs-query
description: Use when searching SUI-specific documentation, querying Move framework API references, or checking SUI CLI/tool versions. Triggers on "check SUI docs", "what's the API for", "sui client command", "Move stdlib function", "sui move build flags", "Sui Bridge", "bridge from Ethereum to Sui", or any SUI/Move-specific documentation lookup. Prefer this over generic web search for SUI-specific questions. It picks the source that matches the installed version first (package-bundled docs, the CLI's own help), then the official Sui docs MCP server and docs.sui.io markdown pages.
---

# SUI Documentation Query Engine

**Answer SUI/Move documentation questions from the source closest to what the user has installed.**

Work down this list and stop at the first source that answers the question. Say which source you used.

## 1. What is installed (version-matched, offline)

**TypeScript SDK questions.** Many `@mysten/*` packages ship their own docs for coding agents. They match the installed version exactly, so prefer them over any web page:

```bash
ls node_modules/@mysten/
cat node_modules/@mysten/sui/docs/llms-index.md   # routing index: which page covers which topic
```

Read the index, then only the page you need (`node_modules/@mysten/sui/docs/<page>.md`). Packages with a `docs/llms-index.md` (checked on 2026-12-25): `sui` 3.2.0, `dapp-kit-react` 3.0.6, `dapp-kit-core` 2.0.6, `kiosk` 2.0.6, `walrus` 2.0.6, `seal` 2.0.6, `zksend` 2.0.6, `bcs` 2.1.4, `slush-wallet` 2.0.6. Without one: `deepbook-v3` 3.5.0, `suins` 3.0.6, `enoki` 2.0.6, `messaging` 0.3.0; for those read the package's `dist/*.d.mts` types, then the web docs below.

When signatures matter, the `.d.mts` files under `node_modules/@mysten/<pkg>/dist/` are the final word.

**CLI questions.** Ask the installed binary. `--help` reads no wallet config and is safe to run:

```bash
sui --version
sui client publish --help
sui move test --help
```

## 2. Sui docs MCP server (official, current)

The official server at `https://sui.mcp.kapa.ai` searches the Sui docs, blogs, GitHub source and example apps, refreshed every few hours. It is not bundled with this plugin: it needs a one-time browser sign-in (Google or GitHub) and allows 300 requests per tool per user per day.

Use it when its tools are available in the session (they appear under the name the user gave the server, usually `sui-docs`):

| Tool | Use |
|------|-----|
| `search_sui_knowledge_sources` | Search; returns ranked results with source URLs |
| `get_sui_knowledge_documents` | Fetch a full document by exact URL, for example a URL from the search results |

If the tools are not there, go to step 3. Tell the user once that they can add the server with:

```bash
claude mcp add --transport http sui-docs https://sui.mcp.kapa.ai
```

## 3. Official docs as markdown (no setup)

- Append `.md` to any `https://docs.sui.io/...` page URL to get markdown instead of HTML. A page that does not exist answers HTTP 404, so check the status.
- Find the page in an index first:

| Site | Index |
|------|-------|
| Sui (Move, CLI, framework, guides) | `https://docs.sui.io/llms.txt` (`/llms-full.txt` for every page) |
| TypeScript SDKs (`@mysten/*`) | `https://sdk.mystenlabs.com/llms.txt` |
| Walrus, Walrus Sites, Walrus Memory | `https://docs.wal.app/llms.txt` |
| The Move Book (language reference) | `https://move-book.com/llms.txt` |
| SuiNS | `https://docs.suins.io/llms.txt` |

Enoki (`https://docs.enoki.mystenlabs.com`) and Seal (`https://docs.sui.io/sui-stack/seal`) have no markdown index; read their pages directly.

Web docs describe the latest release. If the project pins an older `@mysten/*` version, step 1 is right and the web page may not be.

## 4. Context7 (only if already connected)

If `mcp__plugin_context7_context7__*` tools are available, they can fill gaps: `resolve-library-id` with `sui`, `walrus`, `deepbook`, `suins`, `mysten dapp-kit` or `mysten sui sdk`, then `query-docs` with the resolved ID. Context7 is a third-party index and this plugin does not install it. Check anything it returns against step 1.

## Query Tips

- **Be specific:** "Transfer policy royalty enforcement in Kiosk" not "royalties"
- **Include version context:** name the installed version (`sui --version`, the `@mysten/sui` version in `package.json`)
- **One topic per query:** Split compound questions into separate queries
- **Official skills for topics this plugin does not cover:** `MystenLabs/skills@e0b80b8d` `sui-for-ethereum/` (EVM-to-Sui concept map), `generate-sui-agent-config/` (agent config generation), `sui-networks-gas/` (networks and gas)

## Sui Bridge

For the native Sui ↔ Ethereum bridge (assets, IDs, daily limits, finality, governance), read **[references/sui-bridge.md](references/sui-bridge.md)**. It was checked against both chains on the date it gives.

## When to Use

- User asks about a SUI CLI command or flag
- Need to check Move stdlib / framework API signatures
- Verifying current SUI version behavior or breaking changes
- Any SUI-specific question where your training data might be outdated

## When NOT to Use

- Non-SUI libraries (React, Node, Vite) → use that library's own docs
- General Move language questions → use `sui-developer` skill
- Architecture decisions → use `sui-architect` or `sui-tools-guide`

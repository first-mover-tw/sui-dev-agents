# SUI Dev Agents Plugin

**Comprehensive SUI Move development toolkit with hierarchical AI agents and specialized skills.**

## Overview

The SUI Dev Agents plugin provides a complete development environment for building SUI Move applications, from architecture to deployment. It features:

- **Hierarchical Agent System** - Supreme → Category → Subagents coordination
- **27 Specialized Skills** - Core development + ecosystem integrations
- **End-to-End Workflows** - Architecture → Development → Testing → Deployment
- **Ecosystem Integrations** - Kiosk, Walrus, zkLogin, DeepBook, and more

## Quick Start

### Using the Supreme Agent

The simplest way to start any SUI development task:

```
@sui-supreme Build an NFT marketplace with Kiosk integration
```

The supreme agent will:
1. Analyze your requirements
2. Route to appropriate category agents
3. Coordinate specialized subagents
4. Return complete implementation

### Using Skills Directly

For specific tasks, invoke skills directly:

```bash
# Full-stack project
/sui-full-stack

# Architecture only
/sui-architect

# Move development
/sui-developer

# Frontend development
/sui-frontend

# Deployment
/sui-deployer
```

## Agent Hierarchy

### Level 1: Supreme Agent

**@sui-supreme** - Top-level task router and orchestrator

- Analyzes user requests
- Routes to appropriate category agents
- Manages cross-category coordination
- Provides unified responses

### Level 2: Category Agents (4)

| Agent | Responsibility |
|-------|---------------|
| **@sui-core-agent** | Core full-stack workflows (architecture → deployment) |
| **@sui-development-agent** | Development tasks (contracts + frontend) |
| **@sui-ecosystem-agent** | Ecosystem integrations (Kiosk, Walrus, zkLogin, etc.) |
| **@sui-infrastructure-agent** | Infrastructure (docs, security, monitoring) |

### Level 3: Subagents (14)

#### Development Subagents (6)
- `sui-architect-subagent` - Architecture and specs
- `sui-developer-subagent` - Move smart contracts
- `sui-frontend-subagent` - TypeScript/React frontend
- `sui-tester-subagent` - Testing and QA
- `sui-red-team-subagent` - Adversarial testing before deployment
- `sui-deployer-subagent` - Multi-stage deployment

#### Ecosystem Subagents (6)
- `sui-kiosk-subagent` - NFT marketplaces
- `sui-walrus-subagent` - Decentralized storage
- `sui-zklogin-subagent` - OAuth authentication
- `sui-passkey-subagent` - WebAuthn login
- `sui-deepbook-subagent` - DEX integration
- `sui-move-ts-bridge-subagent` - Contract-frontend integration

#### Infrastructure Subagents (2)
- `sui-docs-query-subagent` - Documentation queries
- `sui-security-guard-subagent` - Security scanning

SuiNS, Seal, Nautilus, Enoki and the indexer have no subagent of their own; they are skills (below).

Claude Code nests subagents three layers deep, so a category agent calls its subagents directly and never goes through another category agent. The full hierarchy is in `docs/agents/README.md`.

## Skills Reference

### Development Lifecycle Skills (11)

| Skill | Use When |
|-------|----------|
| **sui-full-stack** | Starting complete SUI projects (architecture → deployment) |
| **sui-install** | Installing the Sui CLI (suiup), managing versions, client setup |
| **sui-architect** | Planning architecture, generating specs |
| **sui-developer** | Writing Move contracts, quality checks |
| **sui-ts-sdk** | TypeScript SDK v3: PTBs, queries, sponsored transactions |
| **sui-frontend** | Building TypeScript/React dApps |
| **sui-move-ts-bridge** | Connecting contracts to frontend |
| **sui-tester** | Testing contracts and integration |
| **sui-red-team** | Adversarial testing and exploit simulation before deployment |
| **sui-deployer** | Deploying to devnet/testnet/mainnet |
| **move-code-quality** | Move Book code quality checklist |

### Ecosystem Integration Skills (10)

| Skill | Integration |
|-------|-------------|
| **sui-kiosk** | NFT marketplace with transfer policies |
| **sui-walrus** | Decentralized blob storage and Walrus Memory |
| **sui-zklogin** | OAuth login (Google/Facebook) |
| **sui-passkey** | WebAuthn passwordless auth |
| **sui-deepbook** | Orderbook DEX, margin and predict |
| **sui-suins** | SUI name service |
| **sui-nautilus** | TEE off-chain compute |
| **sui-seal** | Threshold encryption, access control and encrypted messaging |
| **sui-enoki** | zkLogin as a service and sponsored transactions |
| **sui-indexer** | Custom data pipelines |

### Infrastructure and Utility Skills (6)

| Skill | Purpose |
|-------|---------|
| **sui-docs-query** | Query SUI documentation and APIs |
| **sui-security-guard** | Security scanning and secret detection |
| **sui-tools-guide** | Navigate ecosystem tools |
| **sui-wallet** | Agent wallet operations through the MCP tools (dry run, you approve, `sui_wallet_execute` sends) |
| **sui-decompile** | Reverse-engineer on-chain contracts for analysis |
| **sui-compat-matrix** | `@mysten/*` SDK version source of truth and bump procedure |

## Usage Examples

### Example 1: Full-Stack NFT Marketplace

```
@sui-supreme Build an NFT marketplace with:
- Kiosk integration for royalties
- Walrus for metadata storage
- zkLogin for easy onboarding
```

**What happens:**
1. Supreme routes to `sui-core-agent`
2. Core agent invokes `sui-full-stack` skill
3. Delegates to:
   - `sui-architect-subagent` → Generate spec
   - `sui-developer-subagent` → Write Move contracts
   - `sui-kiosk-subagent`, `sui-walrus-subagent`, `sui-zklogin-subagent` → Integrate Kiosk, Walrus, zkLogin
   - `sui-frontend-subagent` → Build React UI
   - `sui-tester-subagent` → Run tests
   - `sui-red-team-subagent` → Attack the contracts; deployment waits for a report with no EXPLOITED findings
   - `sui-deployer-subagent` → Prepare the deployment; the main conversation publishes

### Example 2: Add Kiosk to Existing Project

```
@sui-supreme Add Kiosk integration to my NFT contract
```

**What happens:**
1. Supreme routes to `sui-ecosystem-agent`
2. Ecosystem agent delegates to `sui-kiosk-subagent`
3. Kiosk subagent invokes `sui-kiosk` skill
4. Returns Kiosk integration code

### Example 3: Architecture Planning Only

```
/sui-architect

I want to build a DeFi lending protocol on SUI
```

**What happens:**
1. Guided Q&A about project requirements
2. Generates comprehensive specification
3. Outputs: `docs/specs/lending-spec.md`

### Example 4: Deploy to Mainnet

```
@sui-supreme Deploy my contracts to mainnet
```

**What happens:**
1. Supreme routes to `sui-development-agent`
2. Development agent delegates to `sui-deployer-subagent`
3. Deployer prepares the deployment (build, tests, dry runs) and hands back the publish commands; it cannot sign
4. The main conversation publishes devnet, testnet, then mainnet, and the `tx-approval-guard` hook asks you before each one
5. Returns package IDs and deployment report

## Agent Coordination Flow

### How Agents Work Together

```
User Request
    ↓
[sui-supreme] - Analyzes intent
    ↓
[Category Agent] - Determines workflow
    ↓
[Subagent(s)] - Execute specialized tasks
    ↓
[Skills] - Provide implementation guidance
    ↓
Complete Implementation
```

### Cross-Category Coordination

The supreme agent can split one request across categories. Each category agent calls its own subagents; it does not call another category agent.

**Example: NFT Marketplace**
```
sui-supreme
  ├─ sui-development-agent
  │   ├─ sui-architect-subagent
  │   ├─ sui-developer-subagent
  │   └─ sui-frontend-subagent
  ├─ sui-ecosystem-agent
  │   ├─ sui-kiosk-subagent
  │   └─ sui-walrus-subagent
  └─ sui-infrastructure-agent
      └─ sui-security-guard-subagent
```

## Best Practices

### When to Use Each Entry Point

**Use @sui-supreme when:**
- You have a high-level goal or requirement
- You're unsure which agent/skill to use
- You need multiple agents to coordinate

**Use Category Agents (@sui-development-agent, etc.) when:**
- You know the category of work (development, ecosystem, infrastructure)
- You want direct access to a specific workflow

**Use Skills (/sui-architect, etc.) when:**
- You know exactly which skill you need
- You want to bypass agent routing
- You're following a specific workflow

### Workflow Recommendations

**New Projects:**
1. Start with `/sui-full-stack` or `@sui-supreme`
2. Let the full workflow guide you through all phases

**Existing Projects:**
1. Use specific skills for targeted updates
2. Example: `/sui-kiosk` to add NFT marketplace features

**Learning/Exploration:**
1. Use `/sui-tools-guide` to understand ecosystem
2. Use `/sui-docs-query` for specific documentation

## Configuration

The plugin is configured via `.claude-plugin/plugin.json`:

```json
{
  "name": "sui-dev-agents",
  "version": "<release>",
  "skills": "./skills/",
  "commands": "./commands/",
  "mcpServers": { "sui-dev-mcp": { "command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/mcp-server/bundle/server.mjs"] } },
  "agents": ["./agents/sui-supreme.md", "..."]
}
```

## Directory Structure

```
sui-dev-agents/
├── .claude-plugin/
│   ├── plugin.json          # Plugin configuration
│   └── README.md            # This file
├── agents/
│   ├── sui-supreme.md       # Supreme agent
│   ├── sui-*-agent.md       # Category agents (4)
│   └── sui-*-subagent.md    # Subagents (14)
└── skills/
    ├── sui-full-stack/      # Full-stack workflow
    ├── sui-architect/       # Architecture planning
    ├── sui-developer/       # Move development
    ├── sui-frontend/        # Frontend development
    ├── sui-kiosk/           # Kiosk integration
    ├── sui-walrus/          # Walrus storage
    └── ...                  # 27 total skills
```

## Getting Help

### Documentation Queries

```
/sui-docs-query "How to use Object Display Standard?"
```

### Tool Selection

```
/sui-tools-guide
```

### Security Scanning

```
/sui-security-guard
```

## Version

The current version is the `version` field of `.claude-plugin/plugin.json`; changes per release are in `CHANGELOG.md`.

## License

MIT. See `LICENSE`.

## Contributing

Issues and pull requests: https://github.com/first-mover-tw/sui-dev-agents

# SUI Agent Architecture

Complete hierarchical agent system for SUI blockchain development.

## Hierarchy

```
sui-supreme (Supreme Orchestrator)
├── sui-core-agent (Core Workflows: runs the sui-full-stack skill and calls the phase subagents below directly)
├── sui-infrastructure-agent (Infrastructure Services)
│   ├── sui-docs-query-subagent
│   └── sui-security-guard-subagent
├── sui-development-agent (Development Workflows)
│   ├── sui-architect-subagent
│   ├── sui-developer-subagent
│   ├── sui-frontend-subagent
│   ├── sui-deployer-subagent
│   ├── sui-tester-subagent
│   └── sui-red-team-subagent
└── sui-ecosystem-agent (Ecosystem Integrations)
    ├── sui-kiosk-subagent
    ├── sui-walrus-subagent
    ├── sui-zklogin-subagent
    ├── sui-passkey-subagent
    ├── sui-deepbook-subagent
    └── sui-move-ts-bridge-subagent
```

## Agent Types

- **Supreme Agent** (`sui-supreme`): Top-level orchestrator
- **Category Agents** (4): Domain-specific coordinators
- **Subagents** (14): Skill executors

## Usage

Invoke via Claude Code Agent tool:

```typescript
Agent({
  subagent_type: "sui-supreme",
  prompt: "Build an NFT marketplace with Kiosk integration",
  description: "NFT marketplace build"
})
```

## Nesting limit

Claude Code lets subagents nest three layers below the main conversation, and an agent on the third layer has no Agent tool. `sui-supreme` → category agent → subagent is the deepest chain that works. A category agent never goes through another category agent: it calls the subagent it needs directly.

## Agent Definitions

One Markdown file per agent in this folder, each registered in `.claude-plugin/plugin.json`. The plugin loads them when it is enabled; there is nothing to install or register by hand.

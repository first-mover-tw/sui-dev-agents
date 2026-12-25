# SUI Agent System - Usage Guide

Complete guide to using the SUI hierarchical agent system.

## Quick Start

### Invoke Supreme Agent

For any SUI development task, start with `sui-supreme`:

```typescript
Agent({
  subagent_type: "sui-supreme",
  prompt: "Build an NFT marketplace with Kiosk integration",
  description: "NFT marketplace build"
})
```

The supreme agent will:
1. Analyze your request
2. Decompose into subtasks
3. Route to appropriate category agents
4. Coordinate execution
5. Report completion with artifacts

### Direct Category Agent Invocation

For specific phases, invoke category agents directly:

```typescript
// Architecture only
Agent({
  subagent_type: "sui-development-agent",
  prompt: "Generate architecture for a DeFi AMM",
  description: "AMM architecture"
})

// Documentation query
Agent({
  subagent_type: "sui-infrastructure-agent",
  prompt: "Query latest Walrus API documentation",
  description: "Walrus docs"
})

// Ecosystem integration
Agent({
  subagent_type: "sui-ecosystem-agent",
  prompt: "Integrate zkLogin authentication",
  description: "zkLogin integration"
})
```

## Agent Hierarchy

```
sui-supreme (Use for: Any SUI task, complete projects)
├── sui-core-agent (Use for: Full-stack projects)
├── sui-infrastructure-agent (Use for: Docs, security)
├── sui-development-agent (Use for: Architecture, code, tests, deploy)
└── sui-ecosystem-agent (Use for: Kiosk, Walrus, zkLogin, etc.)
```

## State Management

`sui-supreme` keeps project progress in `.claude/sui-agent-state.json` in the project it is working on, and reads it before routing a task. The agents write this file themselves; do not edit it by hand.

## Common Workflows

### 1. Complete Project Build

```typescript
// Let sui-supreme orchestrate everything
Agent({
  subagent_type: "sui-supreme",
  prompt: `Build a complete DeFi AMM with:
- Token swap functionality
- Liquidity pools
- Farming rewards
- DeepBook integration`,
  description: "DeFi AMM complete build"
})
```

### 2. Security Scan + Fix

```typescript
// Scan for vulnerabilities
Agent({
  subagent_type: "sui-infrastructure-agent",
  prompt: "Scan contracts/ directory for security issues (strict mode)",
  description: "Security scan"
});

// After receiving results, fix issues
Agent({
  subagent_type: "sui-development-agent",
  prompt: "Fix security vulnerabilities identified in scan report",
  description: "Security fixes"
});
```

## Best Practices

1. **Always use sui-supreme for complex tasks** - It handles task decomposition and coordination
2. **Let agents update state** - Don't manually edit state file
3. **Monitor state file** - Check `.claude/sui-agent-state.json` for progress
4. **Use specific prompts** - "Build NFT marketplace with Kiosk" vs "build app"
5. **Check artifacts** - Verify output files in `state.artifacts`

## Troubleshooting

### Agent Not Found

If you get an "Unknown subagent_type" error, the plugin is not enabled in this session. Run `/plugin`, check that `sui-dev-agents` is installed and enabled, then run `/reload-plugins`. The agents are named `sui-dev-agents:<agent>` in the agent list.

### State File Corrupt

```bash
# Backup corrupt state
mv .claude/sui-agent-state.json .claude/sui-agent-state.json.bak

# Initialize fresh state
# Agents will auto-initialize on next invocation
```

## Reference

- Agent definitions: `agents/*.md`, registered in `.claude-plugin/plugin.json`
- Hierarchy and nesting limit: `docs/agents/README.md`

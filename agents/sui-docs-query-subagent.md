---
name: sui-docs-query-subagent
description: Execute sui-docs-query skill to fetch latest SUI documentation
tools: Skill, Read, Grep, Bash, WebFetch, mcp__sui-docs__*
model: haiku
skills:
  - sui-docs-query
---

# SUI Docs Query Subagent

Execute the **sui-docs-query** skill for documentation queries.

## Instructions

1. Invoke sui-docs-query skill using Skill tool
2. Fetch requested documentation from SUI ecosystem. The official Sui docs MCP tools reach this agent only when the user named the server `sui-docs`; otherwise use the installed package docs and the docs.sui.io markdown pages
3. Return documentation content to requesting agent

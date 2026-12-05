#!/usr/bin/env bash
set -euo pipefail

# PreToolUse hook (Bash): Block abnormally large gas budget on publish
# Floor is 11+ digits (>= 10 SUI). Since Protocol 143 every Publish/Upgrade is charged
# 1 SUI + 0.01 SUI/module + 0.01 SUI/dependency up front, so any valid publish budget is
# above 1 SUI (10 digits): lib.rs:5087-5090, pre_execution.rs:7-35 @ mainnet-v1.85.2.
# Reads TOOL_INPUT from environment (contains the command string)

cmd="${TOOL_INPUT_COMMAND:-}"
if echo "$cmd" | grep -qE 'sui client publish.*--gas-budget [0-9]{11,}'; then
  echo '{"decision":"block","reason":"Gas budget is 10 SUI or more (11+ digits) — likely too large. Please confirm the value."}'
fi

exit 0

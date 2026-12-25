#!/usr/bin/env bash
set -euo pipefail

# PreToolUse hook (Bash): ask before a publish or upgrade with a very large gas budget.
# Threshold is 11+ digits of MIST (>= 10 SUI). Since Protocol 143 every Publish/Upgrade is
# charged 1 SUI + 0.01 SUI/module + 0.01 SUI/dependency up front, so any valid budget is
# above 1 SUI (10 digits): crates/sui-types/src/gas/pre_execution.rs:18-39 @ mainnet-v1.86.1.
# Accepts `--gas-budget N`, `--gas-budget=N`, `+N` (the CLI parses it), quoted or escaped
# digits and leading zeros. A budget passed through a shell variable is not visible here.
#
# Once the command contains a publish or upgrade (see the detection rule in lib/common.sh),
# the budget is looked for in the whole command, not only next to it: a `2>&1` or a quoted
# `;` would otherwise separate the two. A large --gas-budget on another command in the same
# command string therefore asks as well.
#
# A command that signs is tx-approval-guard.sh's to decide, and its question mentions a
# large budget: this hook then stays silent, so one tool call gets one question. It still
# asks for simulations.

. "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

cmd=$(hook_input_field '.tool_input.command') || exit 1
[[ -n "$cmd" ]] || exit 0
# Too large to read in time: tx-approval-guard.sh answers for it without parsing.
((${#cmd} <= SUI_MAX_COMMAND_BYTES)) || exit 0

hook_require_awk || exit 1

if sui_tx_needs_decision "$cmd" "$SUI_TX_SUBCOMMANDS" "$SUI_SIMULATION_FLAGS"; then
  exit 0
fi

if sui_large_gas_budget "$cmd"; then
  emit_pretool_ask "sui client publish/upgrade with a gas budget of 10 SUI or more (an 11+ digit MIST value). A small package needs about 2 SUI. Confirm the budget is intended."
fi

exit 0

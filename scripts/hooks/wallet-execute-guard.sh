#!/usr/bin/env bash
set -euo pipefail

# PreToolUse hook (MCP wallet tools): ask the user before one of them signs a transaction, and
# refuse it for a subagent (agent_id in the hook input). It does not call sui.
#
# sui_wallet_execute always signs. sui_wallet_transfer, _call and _publish sign only on a
# server that still takes `execute` (older or hand-configured): then anything but an absent,
# false or null `execute` counts. Without it they are dry runs and pass.
#
# The network in the question is what the call declares (confirm_network), which only the
# plugin's bundled server is known to enforce. When that cannot be vouched for, the first line
# says NETWORK UNKNOWN.
#
# Past the tool name, a failure never passes: a field that cannot be read counts against the
# call, and an unreadable agent_id is refused like a subagent's.

. "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

# read_filter <jq-filter>
# Like hook_field, for tests that have to be made inside jq: the shell drops trailing
# newlines and NUL bytes, and `// empty` turns false and "" into nothing.
read_filter() {
  jq -r "$1" 2>/dev/null <<<"$HOOK_INPUT"
}

# shown <jq-path> [max]
# A value the model supplied, fit to stand after a label.
shown() {
  local value
  if value=$(hook_field "$1") && value=$(printf '%s' "$value" | one_line "${2:-200}"); then
    printf '%s' "${value:-(none)}"
  else
    printf '%s' "(not shown)"
  fi
}

# emit <ask|deny> <reason>
# The decision is printed even when jq cannot build it.
emit() {
  local out
  if out=$("emit_pretool_$1" "$2") && [[ -n "$out" ]]; then
    printf '%s\n' "$out"
  else
    printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"%s","permissionDecisionReason":"%s"}}\n' "$1" \
      "NETWORK UNKNOWN: an MCP wallet tool is about to sign, and its details could not be shown. Treat it as mainnet. Only the main conversation may run it, with the user's approval."
  fi
}

# Arguments can make jq refuse the whole input (a lone surrogate, very deep nesting), and then
# neither the call nor the caller can be read: refuse it. (Without jq HOOK_INPUT is empty.)
if ! hook_read_input; then
  [[ "$HOOK_INPUT" == *sui_wallet_* ]] || exit 1
  printf '%s\n' '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"The hook could not read the input of this wallet call, so the call was refused. Retry it with plain arguments from the main conversation."}}'
  exit 0
fi
if tool=$(hook_field '.tool_name'); then
  tool=${tool##*__}
else
  # The matcher only sends wallet tools here.
  tool=unreadable
fi

case $tool in
  sui_wallet_execute | unreadable) ;;
  sui_wallet_transfer | sui_wallet_call | sui_wallet_publish)
    execute=$(read_filter '.tool_input.execute | if . == null or . == false then "no" else "yes" end') || execute=yes
    [[ "$execute" != no ]] || exit 0
    ;;
  *) exit 0 ;;
esac

if ! agent=$(hook_field '.agent_id'); then
  agent=unreadable
fi
if [[ -n "$agent" ]]; then
  emit deny "Subagents do not sign transactions, and this MCP wallet call would. Report the exact call back so the main conversation can make it with the user's approval."
  exit 0
fi

declared=$(read_filter '.tool_input.confirm_network | if . == null then "missing" elif . == "mainnet" or . == "testnet" or . == "devnet" or . == "localnet" then . else "other" end') || declared=other
source=$(read_filter '.mcp_server.source | if . == "plugin" then "bundled" else "other" end') || source=other

banner=""
if [[ "$tool" != sui_wallet_execute ]]; then
  banner="NETWORK UNKNOWN: this server executes without sui_wallet_execute."
elif [[ "$source" != bundled ]]; then
  banner="NETWORK UNKNOWN: this is not the plugin's bundled server."
else
  case $declared in
    testnet | devnet | localnet) ;;
    mainnet) banner="MAINNET: this signs a real transaction with real funds." ;;
    missing) banner="NETWORK UNKNOWN: confirm_network is missing." ;;
    *) banner="NETWORK UNKNOWN: confirm_network is not a known network." ;;
  esac
fi
[[ "$banner" != "NETWORK UNKNOWN"* ]] || banner+=" Treat it as mainnet."

reason="${banner:+$banner$'\n'}An MCP wallet tool signs and submits a transaction with the CLI's active key."$'\n'
reason+="Network (declared): $(shown '.tool_input.confirm_network')"$'\n'
case $tool in
  sui_wallet_execute) reason+="Pending: $(shown '.tool_input.pending_id')" ;;
  sui_wallet_transfer) reason+="Action: transfer $(shown '.tool_input.amount' 40) SUI to $(shown '.tool_input.recipient')" ;;
  sui_wallet_call) reason+="Action: call $(shown '.tool_input.package_id' 80)::$(shown '.tool_input.module' 80)::$(shown '.tool_input.function_name' 80)" ;;
  sui_wallet_publish) reason+="Action: publish $(shown '.tool_input.package_path')" ;;
  *) reason+="Action: (the tool name could not be read)" ;;
esac
# What the server signs is only known for the two shapes named here.
case $tool in
  sui_wallet_execute)
    [[ "$source" != bundled ]] || reason+=$'\n'"The plugin's bundled server signs exactly the transaction it simulated and refuses a network it is not connected to."
    ;;
  sui_wallet_transfer | sui_wallet_call | sui_wallet_publish)
    reason+=$'\n'"The transaction is rebuilt from these arguments and may differ from an earlier dry run."
    ;;
esac
reason+=$'\n'"Approve only if signing it is intended."

emit ask "$reason"
exit 0

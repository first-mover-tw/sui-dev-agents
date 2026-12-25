#!/usr/bin/env bash
set -euo pipefail

# PreToolUse hook (Bash): ask the user before a `sui client` command that signs or
# broadcasts a transaction with the CLI's active key, so the ordinary way of doing that is
# not taken without a person seeing it. The MCP wallet tools dry-run first and wait for
# approval.
#
# A subagent (agent_id in the hook input) does not sign: every command that needs a decision
# here is denied, without looking anything up. It can simulate with --dry-run and hand the
# commands to the main conversation, which is always asked.
#
# The question names the signer and the network. The network is what the node reports as
# its chain id (see sui_net_resolve), for the env named by `--client.env` or else the
# active env. A specific network is named only when the whole command is nothing but
# `cd <dir>` and literal `sui client` calls that agree on the env (see sui_readable_env).
# Otherwise it is "unknown", and treated like mainnet, as it also is when:
#   - sui is missing, fails, is too slow or answers something unexpected, or the alias
#     says mainnet and the chain does not;
#   - --client.config or SUI_CONFIG_DIR;
#   - the command assigns HOME, or names sui_config, client.yaml or .sui/;
#   - it also runs `sui client switch`, `new-env` or `remove-env`.
# These are best effort: there are more ways to redirect sui than can be listed. With
# --sender in the command the prompt says the signer may differ from the one shown.
#
# Size bounds, because a hook that times out lets the command run: a command over
# SUI_MAX_COMMAND_BYTES is decided without being parsed or looked up, whatever it holds,
# and one with too many sui client calls (see sui_too_large_to_read) is not read line by
# line and is unknown.
#
# Limit of an unpinned command: the active env is read now and used by sui later. Anything
# that switches it in between (another session, another terminal) changes where the
# transaction goes. Pinning with --client.env closes that.
#
# In a run with nobody to answer (claude -p, a background agent) Claude Code turns the
# question into a denial and shows Claude the reason.
#
# Simulations and help pass without a question: --dry-run, --dev-inspect, --preview,
# --serialize-unsigned-transaction, --help and -h (these subcommands print their help and
# exit, whatever else is on the line; checked on sui 1.85.2), when the line is made only of plain words, simple
# variables, simple quoted strings and simple redirections, and every `sui client`
# transaction on it is its own command with the flag as an argument (see
# plain_sui_calls_have_flag), and every `sui client` call on those lines has a literal
# subcommand (see sui_subcommands_literal). Anything less clear asks.
#
# This is a reminder, not a sandbox: it reads the command text, so a transaction hidden
# behind a shell variable, an alias, a script file or an obfuscated program name is not seen.
# A word produced by an expansion (`sui client ${X:-publish}`) is not seen either.
# When a text tool fails, so that the command cannot be read, it is treated as unknown.

. "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

# One tool call gets one answer: every check calls `decide`, the strictest level wins
# (deny over ask) with the first reason given at that level, and the end of the script
# prints it.
DECISION="" REASON=""

# decide <ask|deny> <reason>
decide() {
  if [[ -z "$DECISION" || ("$1" == deny && "$DECISION" == ask) ]]; then
    DECISION=$1 REASON=$2
  fi
}

SUBAGENT_REFUSAL="Subagents do not sign transactions. Simulate with --dry-run, and report the exact commands back so the main conversation can run them with the user's approval."

# A command too large to parse, so it may sign. Nothing is looked up.
check_oversized() {
  local reason="NETWORK UNKNOWN: the command is too large to read. Treat it as mainnet; it may sign a transaction with the CLI's active key."
  if [[ -n "$agent" ]]; then
    decide deny "${reason} ${SUBAGENT_REFUSAL}"
  else
    decide ask "${reason} Approve only if running it is intended."
  fi
}

# A text tool failed, so what the command does cannot be told. No text tool is used
# from here on, and nothing is looked up.
check_unreadable() {
  local reason="NETWORK UNKNOWN: the command could not be read (a text tool failed). Treat it as mainnet; it may sign a transaction with the CLI's active key."
  if [[ -n "$agent" ]]; then
    decide deny "${reason} ${SUBAGENT_REFUSAL}"
  else
    decide ask "${reason} Approve only if running it is intended."
  fi
}

# A `sui client` command that signs. Sets no output of its own.
check_signing() {
  local alias="" large=0 readable=0 plain reason shown

  if [[ -n "$agent" ]]; then
    decide deny "This sui client command signs and submits a transaction with the CLI's active key. ${SUBAGENT_REFUSAL}"
    return 0
  fi

  if sui_too_large_to_read "$cmd" "$SUI_TX_SUBCOMMANDS"; then
    large=1
  elif alias=$(sui_readable_env "$cmd" "$SUI_TX_SUBCOMMANDS"); then
    readable=1
  fi
  # (sui_net_resolve sets globals: called directly, never in $( ). With no alias it
  # asks for the active env.)
  sui_net_resolve "$alias"
  if [[ $large -eq 1 ]]; then
    net_mark_unknown "too many sui client calls in one command to read"
  elif [[ $readable -eq 0 ]]; then
    net_mark_unknown "the command is not written plainly enough to be sure which network it signs on"
  fi
  # What can change, between this check and the signature, the config or env used.
  # (The last cause found is the one named. $plain is lower case.)
  plain=$(printf '%s\n' "$cmd" | join_continuations | shell_unquote)
  # (The word test first: searching a long command for the full form is slow.)
  if [[ $large -eq 0 ]] && grep -qE 'switch|new-env|remove-env' <<<"$plain" && sui_client_runs "$cmd" 'switch|new-env|remove-env'; then
    net_mark_unknown "the command also changes sui environments or the active address"
  fi
  if grep -qE '(^|[[:space:];&|(`])home\+?=|sui_config|client\.yaml|\.sui/' <<<"$plain"; then
    net_mark_unknown "the command sets HOME or names the sui config files"
  fi
  if grep -qE -- '--client\.config|sui_config_dir' <<<"$plain"; then
    net_mark_unknown "--client.config or SUI_CONFIG_DIR is set"
  fi

  case $NET_CLASS in
    mainnet) reason="MAINNET: this command signs a real transaction with real funds."$'\n' ;;
    unknown) reason="NETWORK UNKNOWN: ${NET_WHY}. Treat it as mainnet; any network shown below may not be the one the command signs on."$'\n' ;;
    *) reason="" ;;
  esac
  if [[ -n "$NET_CHAIN" ]]; then
    # The alias is text from sui (or from the command): shown only when it is a plain name.
    shown=""
    if [[ "$NET_ALIAS" =~ ^[A-Za-z0-9._-]+$ ]]; then
      shown="$(printf '%s' "$NET_ALIAS" | one_line 64) "
    fi
    reason+="Network: ${shown}(chain ${NET_CHAIN})"$'\n'
  fi
  if [[ -n "$NET_SIGNER" ]]; then
    reason+="Signer: ${NET_SIGNER}"$'\n'
  fi
  if grep -qF -- '--sender' <<<"$plain"; then
    reason+="--sender appears in the command and may name a different sender."$'\n'
  fi
  reason+="This sui client command signs and submits a transaction with the CLI's active key."
  if sui_large_gas_budget "$cmd"; then
    reason+=" Its gas budget is 10 SUI or more (an 11+ digit MIST value); a small package needs about 2 SUI."
  fi

  if [[ $readable -eq 1 && -z "$alias" ]]; then
    reason+=" Not pinned: it signs on whatever env is active when it runs. --client.env <alias> directly after 'sui client' fixes the env."
  fi
  decide ask "${reason} For transfers, Move calls and publishing, the MCP wallet tools (sui_wallet_transfer, sui_wallet_call, sui_wallet_publish) dry-run first and wait for approval; with the CLI, add --dry-run to simulate. Approve only if running it directly is intended."
}

hook_read_input || exit 1
cmd=$(hook_field '.tool_input.command') || exit 1
[[ -n "$cmd" ]] || exit 0
agent=$(hook_field '.agent_id') || exit 1

# (The size comes first: nothing else may run on a command over it.)
if ((${#cmd} > SUI_MAX_COMMAND_BYTES)); then
  check_oversized
elif ! hook_require_awk; then
  exit 1
elif sui_tx_needs_decision "$cmd" "$SUI_TX_SUBCOMMANDS" "$SUI_SIMULATION_FLAGS"; then
  if [[ -n "$SUI_CANNOT_TELL" ]]; then
    check_unreadable
  else
    check_signing
  fi
fi

case $DECISION in
  deny) emit_pretool_deny "$REASON" ;;
  ask) emit_pretool_ask "$REASON" ;;
esac
exit 0

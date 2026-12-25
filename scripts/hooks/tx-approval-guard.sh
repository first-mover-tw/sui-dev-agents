#!/usr/bin/env bash
set -euo pipefail

# PreToolUse hook (Bash): ask the user before a `sui client` command that signs or
# broadcasts a transaction with the CLI's active key, so the ordinary way of doing that is
# not taken without a person seeing it. The MCP wallet tools dry-run first and wait for
# approval.
#
# The question names the network and the signer. The network is what the node reports as
# its chain id (see sui_net_resolve), for the env named by `--client.env` when the command
# pins one, else for the active env. It is "unknown", and treated like mainnet, when that
# cannot be established or the command may change it after the check. The causes:
#   - sui is missing, fails, is too slow or answers something unexpected, or the alias
#     says mainnet and the chain does not;
#   - --client.config or SUI_CONFIG_DIR;
#   - the command assigns HOME, or names sui_config or client.yaml;
#   - it also runs `sui client switch`, `new-env` or `remove-env`, pinned or not;
#   - a --client.env that cannot be read: not a plain call, quotes around sui words, a
#     comment, a substitution, different envs, or a signing line without it;
#   - the command names .sui/;
#   - too many sui client calls to read in time (see sui_too_large_to_read).
# These are best effort: there are more ways to redirect sui than can be listed. With
# --sender in the command the prompt says the signer may differ from the one shown.
#
# A subagent (agent_id in the hook input) gets a question only when the network is neither
# mainnet nor unknown, the env is pinned, and the command is nothing but `cd <dir>` and
# `sui client --client.env <alias> ...` calls (see sui_only_pinned_calls). Anything else
# is denied. The main conversation is always asked.
#
# Cost bounds, because a hook that times out lets the command run: a command over
# SUI_MAX_COMMAND_BYTES that mentions sui is treated as unknown without being parsed or
# looked up, and one with too many calls is not run through the grammar.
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
# plain_sui_calls_have_flag). Anything less clear asks.
#
# This is a reminder, not a sandbox: it reads the command text, so a transaction hidden
# behind a shell variable, an alias, a script file or an obfuscated program name is not seen.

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

SUBAGENT_SHAPE="A subagent's signing command may consist only of 'cd <dir>' and 'sui client --client.env <alias> ...' calls; run other steps as separate commands."

# A command too large to parse that mentions sui. Nothing is looked up.
check_oversized() {
  local reason="NETWORK UNKNOWN: the command is too large to read. Treat it as mainnet; it may sign a transaction with the CLI's active key."
  if [[ -n "$agent" ]]; then
    decide deny "${reason} A subagent may not sign on a network that cannot be confirmed. Report back and let the main conversation run it, where the user is asked. ${SUBAGENT_SHAPE}"
  else
    decide ask "${reason} Approve only if running it is intended."
  fi
}

# A `sui client` command that signs. Sets no output of its own.
check_signing() {
  local alias="" pin=0 large=0 plain reason shown shape=""

  if sui_too_large_to_read "$cmd" "$SUI_TX_SUBCOMMANDS"; then
    large=1 pin=2
  else
    alias=$(sui_pinned_env "$cmd" "$SUI_TX_SUBCOMMANDS") || pin=$?
  fi
  # (sui_net_resolve sets globals: called directly, never in $( ).)
  if [[ $pin -eq 0 ]]; then
    sui_net_resolve "$alias"
  else
    sui_net_resolve
    if [[ $large -eq 1 ]]; then
      net_mark_unknown "too many sui client calls in one command to read"
    elif [[ $pin -ne 1 ]]; then
      net_mark_unknown "the command is not written plainly enough to read --client.env from it (quotes around sui words, comments, substitutions, or different envs)"
    fi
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

  if [[ -n "$agent" ]]; then
    if [[ $large -eq 0 ]] && ! sui_only_pinned_calls "$cmd" "$SUI_TX_SUBCOMMANDS"; then
      shape=" $SUBAGENT_SHAPE"
    fi
    if [[ "$NET_CLASS" != open ]]; then
      decide deny "${reason} A subagent may not sign on mainnet or on a network that cannot be confirmed. Report back and let the main conversation run it, where the user is asked.${shape}"
      return 0
    fi
    if [[ $pin -ne 0 ]]; then
      decide deny "${reason} A subagent may sign only when the command names its env: put --client.env <alias> directly after 'sui client', on every transaction.${shape}"
      return 0
    fi
    if [[ -n "$shape" ]]; then
      decide deny "${reason}${shape}"
      return 0
    fi
  elif [[ $pin -ne 0 ]]; then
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
  if grep -qiF sui <<<"$cmd"; then
    check_oversized
  fi
elif sui_tx_needs_decision "$cmd" "$SUI_TX_SUBCOMMANDS" "$SUI_SIMULATION_FLAGS"; then
  check_signing
fi

case $DECISION in
  deny) emit_pretool_deny "$REASON" ;;
  ask) emit_pretool_ask "$REASON" ;;
esac
exit 0

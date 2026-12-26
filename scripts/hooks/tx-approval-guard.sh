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
# `sui client switch` changes the active env or address for every terminal and session. It
# passes without a question only when every switch call is written plainly with literal
# arguments: `--address`, `--env <alias>` whose chain is not mainnet (and nothing in the
# command can change what the alias means), --json, -q, --help. Otherwise it asks (a
# subagent is refused).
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
# A script file the command runs (`bash x.sh`, `source x.sh`, `./x`) is read line by
# line by the same rules; one that signs gets the question too (a subagent is refused).
# So does one that signs nothing and runs `sui client switch`, `new-env` or `remove-env`
# (anything but their --help): where it switches to is not read, and a line that only
# prints such a command counts, as a printed publish does.
# One that cannot be read (missing, over 262144 bytes) does when its name says deploy,
# publish, upgrade or mainnet. Only one level is read: what a script runs in turn,
# `make`, `npm run` and Python or Node programs are not seen, nor is a path held in a
# variable, or a script fed to a shell on stdin (`bash < x.sh`, `cat x.sh | sh`).
# Also not seen: a directly executed file whose `#!` names dash or ksh and has no .sh,
# .bash or .zsh suffix; a script started by a launcher other than sudo, env, time,
# nohup, exec, command, timeout, gtimeout, nice and xargs (`caffeinate`, `stdbuf`,
# `setsid`, `builtin`, `find -exec`), or by xargs with `-S <n>` or a long option that
# takes a separate value (`--max-args 1`); one with a redirection before it
# (`2>/dev/null ./x.sh`); `bash - x.sh`; and a path with blanks after `bash -norc`. A missing
# file in a heredoc is not judged by its name when the shell that gets the text is spelled in
# quotes (`"bash" <<EOF`, `su -c "bash -s" <<EOF`).
#
# This is a reminder, not a sandbox: it reads the command text, so a transaction hidden
# behind a shell variable, an alias or an obfuscated program name is not seen.
# A word produced by an expansion (`sui client ${X:-publish}`) is not seen either. Nor is a
# switch with `sui` in a variable whose `switch` is broken up (`$S client sw""itch`) or in a
# variable too, or with `sui` and `client` both in variables behind sudo, nohup, nice, timeout
# or a prefix that has options (`env -i $S $C switch`).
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

# mark_config_redirects <unquoted-command>
# Marks the network unknown when sui may read another config than the one looked up.
mark_config_redirects() {
  local rc=0
  grep -qE '(^|[[:space:];&|(`])home\+?=|sui_config|client\.yaml|\.sui/' <<<"$1" || rc=$?
  case $rc in
    0) net_mark_unknown "the command sets HOME or names the sui config files" ;;
    1) ;;
    *) net_mark_unknown "the command could not be checked (a text tool failed)" ;;
  esac
  rc=0
  grep -qE -- '--client\.config|sui_config_dir' <<<"$1" || rc=$?
  case $rc in
    0) net_mark_unknown "--client.config or SUI_CONFIG_DIR is set" ;;
    1) ;;
    *) net_mark_unknown "the command could not be checked (a text tool failed)" ;;
  esac
}

# describe_network <what-mainnet-means> <what-the-network-shown-may-not-be>
# Puts the lines that name the network and the signer, from NET_*, in NET_TEXT.
describe_network() {
  local shown name
  case $NET_CLASS in
    mainnet) NET_TEXT="MAINNET: $1"$'\n' ;;
    unknown) NET_TEXT="NETWORK UNKNOWN: ${NET_WHY}. Treat it as mainnet; any network shown below may not be the one $2."$'\n' ;;
    *) NET_TEXT="" ;;
  esac
  if [[ -n "$NET_CHAIN" ]]; then
    # The alias is text from sui (or from the command): shown only when it is a plain name.
    shown=""
    if [[ "$NET_ALIAS" =~ ^[A-Za-z0-9._-]+$ ]]; then
      # (A failed filter leaves the name out; it must not end the hook without a decision.)
      if name=$(printf '%s' "$NET_ALIAS" | one_line 64); then
        shown="$name "
      fi
    fi
    NET_TEXT+="Network: ${shown}(chain ${NET_CHAIN})"$'\n'
  fi
  if [[ -n "$NET_SIGNER" ]]; then
    NET_TEXT+="Signer: ${NET_SIGNER}"$'\n'
  fi
}

# A `sui client` command that signs. Sets no output of its own.
check_signing() {
  local alias="" large=0 readable=0 plain reason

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
  if ! plain=$(printf '%s\n' "$cmd" | join_continuations | shell_unquote); then
    check_unreadable
    return 0
  fi
  # (The word test first: searching a long command for the full form is slow.)
  if [[ $large -eq 0 ]] && grep -qE 'switch|new-env|remove-env' <<<"$plain" && sui_client_runs "$cmd" 'switch|new-env|remove-env'; then
    net_mark_unknown "the command also changes sui environments or the active address"
  fi
  mark_config_redirects "$plain"

  describe_network "this command signs a real transaction with real funds." "the command signs on"
  reason=$NET_TEXT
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

# A piece that may be a switch call, after plain_sui_bare ("@" marks a variable or a
# string): `client` or `sui` with `switch` later, or a marked first word with `switch`
# later (behind shell keywords, `env` and the like, or VAR=value words too). Broader than the
# detection regex: `$S client switch`, `sui $C switch`, `do $S $C switch`.
SWITCH_PIECE='((^|[[:blank:]@])client|(^|[[:blank:]@/])sui)[[:blank:]@](.*[[:blank:]@])?switch([^[:alnum:]_-]|$)|^[[:blank:]]*((do|then|else|elif|if|while|until|time|env|command|exec|[A-Za-z_][A-Za-z0-9_]*=[^[:blank:]]*)[[:blank:]]+)*@(.*[[:blank:]@])?switch([^[:alnum:]_-]|$)'

# switch_absent <cmd>
# True only when the whole command is readable and no piece of it may be a switch call: the
# words came from different commands (`sui client envs; git switch dev`).
switch_absent() {
  local joined bare pieces rc=0
  sui_subcommands_literal "$1" switch || return 1
  joined=$(printf '%s\n' "$1" | join_continuations) || return 1
  bare=$(plain_sui_bare "$joined" switch @) || return 1
  pieces=$(tr ';&|' '\n\n\n' <<<"$bare") || return 1
  [[ -n "$pieces" ]] || return 1
  grep -qiE "$SWITCH_PIECE" <<<"$pieces" || rc=$?
  [[ $rc -eq 1 ]]
}

# switch_targets <cmd>
# Prints the alias of every `--env` of the command's `sui client switch` calls, one per
# line (nothing when there is none). Returns 1 when the targets cannot all be read: every
# call has to be plain, `switch` directly after `sui client`, with only `--env <word>`,
# `--address <word>`, --json, -q, --quiet, --help and -h, and at most one --env. A variable
# or a string is never a word here: the shell may split it into further arguments.
switch_targets() {
  local lines rest others bare pieces piece rc=0 found=0
  local name="[A-Za-z0-9_][A-Za-z0-9._-]*"
  # ("@" is the mark of a variable or a string: kept out of the whole value.)
  local literal=${SAFE_CHARS//@/}
  local option="(--env[[:blank:]]+${name}|--address[[:blank:]]+[A-Za-z0-9_][${literal}]*|--json|--quiet|-q|--help|-h)"
  if switch_absent "$1"; then
    return 0
  fi
  ! sui_too_large_to_read "$1" switch || return 1
  lines=$(sui_client_lines "$1" switch) || return 1
  [[ -n "$lines" ]] || return 1
  # (A switch spelled across the other lines.)
  rest=$(sui_client_lines "$1" switch --rest) || return 1
  ! sui_client_runs "$rest" switch || return 1
  # (One of the other lines that may be a switch call whose words are hidden.)
  others=$(grep -i switch <<<"$rest") || rc=$?
  [[ $rc -le 1 ]] || return 1
  if [[ -n "$others" ]]; then
    bare=$(plain_sui_bare "$others" switch @) || return 1
    pieces=$(tr ';&|' '\n\n\n' <<<"$bare") || return 1
    [[ -n "$pieces" ]] || return 1
    rc=0
    grep -qiE "$SWITCH_PIECE" <<<"$pieces" || rc=$?
    [[ $rc -eq 1 ]] || return 1
  fi
  # (A second call whose subcommand is not a literal word.)
  sui_subcommands_literal "$1" switch || return 1
  bare=$(plain_sui_bare "$lines" switch @) || return 1
  pieces=$(tr ';&|' '\n\n\n' <<<"$bare") || return 1
  while IFS= read -r piece; do
    rc=0
    grep -qiE "$SWITCH_PIECE" <<<"$piece" || rc=$?
    [[ $rc -ne 1 ]] || continue
    [[ $rc -eq 0 ]] || return 1
    found=1
    grep -qE "${SUI_CALL_START}switch([[:blank:]]+${option})*[[:blank:]]*\$" <<<"$piece" || return 1
    [[ "$piece" != *--env*--env* ]] || return 1
    sed -E -n "s/.*[[:blank:]]--env[[:blank:]]+(${name}).*/\1/p" <<<"$piece" || return 1
  done <<<"$pieces"
  [[ $found -eq 1 ]]
}

# decide_switch <alias> [why-unknown]
# The decision for a switch that may not pass, from what NET_* and the arguments hold.
# With no alias, the target could not be read.
decide_switch() {
  local reason="" shown="" name
  if [[ -z "$1" ]]; then
    reason="Switches the CLI environment or address to a target that could not be read from the command. Treat it as mainnet."$'\n'
  else
    case $NET_CLASS in
      mainnet) reason="MAINNET: after this, sui client commands sign real transactions with real funds."$'\n' ;;
      unknown) reason="NETWORK UNKNOWN: ${2}. Treat it as mainnet."$'\n' ;;
    esac
    if [[ "$1" =~ ^[A-Za-z0-9._-]+$ ]] && name=$(printf '%s' "$1" | one_line 64); then
      shown=$name
    fi
    reason+="Switches the CLI environment to ${shown:-an environment whose name is not shown}."$'\n'
    if [[ -n "$NET_CHAIN" ]]; then
      reason+="Network: ${shown:+$shown }(chain ${NET_CHAIN})"$'\n'
    fi
  fi
  reason+="The change persists for every terminal and session."
  if [[ -n "$agent" ]]; then
    decide deny "${reason} Subagents do not switch to an environment that is not confirmed to be off mainnet. Report the exact command back so the main conversation can run it with the user's approval."
  else
    decide ask "${reason} Approve only if switching is intended."
  fi
}

# `sui client switch`, for a command that needs no signing decision.
check_switch() {
  local plain targets target seen=" " rc=0
  if ! plain=$(printf '%s\n' "$cmd" | join_continuations | shell_unquote); then
    check_unreadable
    return 0
  fi
  # (The word test first: searching a long command for the full form is slow.)
  grep -qE 'switch' <<<"$plain" || rc=$?
  [[ $rc -ne 1 ]] || return 0
  if [[ $rc -ne 0 ]]; then
    check_unreadable
    return 0
  fi
  sui_client_runs "$cmd" switch || return 0
  if [[ -n "$SUI_CANNOT_TELL" ]]; then
    check_unreadable
    return 0
  fi

  if ! targets=$(switch_targets "$cmd"); then
    decide_switch ""
    return 0
  fi
  [[ -n "$targets" ]] || return 0

  # An alias means what the config says when the switch runs, not when it is looked up.
  NET_CLASS=open NET_CHAIN=""
  mark_config_redirects "$plain"
  rc=0
  grep -qE 'new-env|remove-env' <<<"$plain" || rc=$?
  if [[ $rc -ne 1 ]] && sui_client_runs "$cmd" 'new-env|remove-env'; then
    net_mark_unknown "the command also changes sui environments"
  fi
  if [[ $NET_CLASS != open ]]; then
    decide_switch "${targets%%$'\n'*}" "$NET_WHY"
    return 0
  fi

  while IFS= read -r target; do
    [[ "$seen" != *" $target "* ]] || continue
    seen+="$target "
    sui_net_resolve "$target"
    if [[ $NET_CLASS != open ]]; then
      decide_switch "$target" "$NET_WHY"
      return 0
    fi
  done <<<"$targets"
}

# decide_script <signs|switches|unread|many> <path>
# The decision for a script file that signs, or that changes the CLI's environment, or that
# could not be read and is named like one that signs, or for more of them than are read. The
# network is looked up only to be shown.
decide_script() {
  local shown what plain reason="" refusal=$SUBAGENT_REFUSAL shows="the script signs on"
  shown=$(printf '%s' "$2" | one_line) || shown="(path not shown)"
  case $1 in
    signs) what="This command runs a script with a sui client command that signs and submits a transaction with the CLI's active key." ;;
    switches)
      what="This command runs a script with a sui client command that changes the CLI's environment or active address (switch, new-env or remove-env). Where it points afterwards was not read: treat it as mainnet. The change persists for every terminal and session, and later sui client commands sign there."
      refusal="Subagents do not run scripts that change the CLI's environment or address. Report the exact command back so the main conversation can run it with the user's approval."
      shows="the script leaves active"
      ;;
    many) what="This command runs more script files than can be read in time, or changes directory too often to follow, so not all were read: one may sign with the CLI's active key." ;;
    *) what="This command runs a script whose contents could not be read, and its name says it deploys: it may sign with the CLI's active key." ;;
  esac
  [[ $1 == switches ]] || what+=" The script can change the network itself."
  if [[ -n "$agent" ]]; then
    decide deny "Script: ${shown}"$'\n'"${what} ${refusal}"
    return 0
  fi

  if ! plain=$(printf '%s\n' "$cmd" | join_continuations | shell_unquote); then
    check_unreadable
    return 0
  fi
  sui_net_resolve
  if sui_client_runs "$cmd" 'switch|new-env|remove-env'; then
    net_mark_unknown "the command also changes sui environments or the active address"
  fi
  mark_config_redirects "$plain"
  describe_network "the active env is mainnet: sui client commands sign real transactions with real funds." "$shows"
  reason="${NET_TEXT}Script: ${shown}"$'\n'"${what}"
  decide ask "${reason} The network above is the active env now. Approve only if running it is intended."
}

# More existing script files than this in one command, or this long spent on them, and the rest
# are not read: a hook that runs past its timeout lets the command run.
MAX_SCRIPTS=20
MAX_SCRIPT_SECS=8

# The `sui client` subcommands that change which env or address later commands use, and
# the only flags with which one of them changes nothing.
SUI_ENV_SUBCOMMANDS='switch|new-env|remove-env'
SUI_ENV_HARMLESS_FLAGS='--help|-h'

# Script files the command runs.
check_script() {
  local cwd list line kind path rc=0 ran count=0 switches="" deploys='([Dd][Ee][Pp][Ll][Oo][Yy]|[Pp][Uu][Bb][Ll][Ii][Ss][Hh]|[Uu][Pp][Gg][Rr][Aa][Dd][Ee]|[Mm][Aa][Ii][Nn][Nn][Ee][Tt])[^/]*$'
  script_possible "$cmd" || return 0
  if ! cwd=$(hook_field '.cwd'); then
    check_unreadable
    return 0
  fi
  list=$(script_candidates "$cmd" "${cwd:-$PWD}") || rc=$?
  case $rc in
    0) ;;
    2)
      decide_script many "(not listed)"
      return 0
      ;;
    *)
      check_unreadable
      return 0
      ;;
  esac
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    kind=${line:0:1} path=${line:1}
    # (Only real files take time to read.)
    if [[ -f "$path" ]]; then
      count=$((count + 1))
      if ((count > MAX_SCRIPTS || SECONDS - SUI_STARTED_AT >= MAX_SCRIPT_SECS)); then
        decide_script many "$path"
        return 0
      fi
    elif [[ ! -e "$path" && "$kind" == [wi] ]]; then
      # A path in the text of a heredoc that no shell is given: not judged by its name.
      continue
    fi
    ran=0
    [[ "$kind" != [Ii] ]] || ran=1
    rc=0
    # (Not the loop's input: a candidate such as /dev/stdin would read the rest of the list.)
    script_signs "$path" "$SUI_TX_SUBCOMMANDS" "$SUI_SIMULATION_FLAGS" "$ran" </dev/null || rc=$?
    case $rc in
      0)
        decide_script signs "$path"
        return 0
        ;;
      1)
        # It signs nothing. Read once more, by the same rules, for a change of environment,
        # unless the first reading used up the time: a second one as slow would not end in it.
        if ((SECONDS - SUI_STARTED_AT >= MAX_SCRIPT_SECS)); then
          decide_script many "$path"
          return 0
        fi
        rc=0
        script_signs "$path" "$SUI_ENV_SUBCOMMANDS" "$SUI_ENV_HARMLESS_FLAGS" "$ran" </dev/null || rc=$?
        case $rc in
          # Kept, not decided: a script after this one may sign, and that is the stricter thing
          # to say (only the first is named).
          0) [[ -n "$switches" ]] || switches=$path ;;
          1) ;;
          # (Readable a moment ago: whatever happened in between, it cannot be told.)
          *)
            check_unreadable
            return 0
            ;;
        esac
        ;;
      2)
        if [[ "$path" =~ $deploys ]]; then
          decide_script unread "$path"
          return 0
        fi
        ;;
      *)
        check_unreadable
        return 0
        ;;
    esac
  done <<<"$list"
  [[ -z "$switches" ]] || decide_script switches "$switches"
}

# A description can make jq refuse the whole input (a lone surrogate, very deep nesting), and
# then neither the command nor the caller can be read, and a command that signs need not spell
# sui: refuse whatever has a tool_input, a key the harness writes. A jq that is missing
# (HOOK_INPUT is empty) or fails on anything is not that: the hook is skipped.
if ! hook_read_input; then
  [[ "$HOOK_INPUT" == *'"tool_input"'* ]] || exit 1
  jq -n 1 >/dev/null 2>&1 || exit 1
  printf '%s\n' '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"The hook could not read the input of this command, so it was refused. Retry it with plain text from the main conversation."}}'
  exit 0
fi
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

# (A decision made above is already the strictest one this caller can get, and nothing is
# to be looked up for a subagent's signing command.)
# A subagent's script is judged before the switch: refusing it needs no lookup.
if [[ -z "$DECISION" && -n "$agent" ]]; then
  check_script
fi
if [[ -z "$DECISION" ]]; then
  check_switch
fi
if [[ -z "$DECISION" && -z "$agent" ]]; then
  check_script
fi

case $DECISION in
  deny) emit_pretool_deny "$REASON" ;;
  ask) emit_pretool_ask "$REASON" ;;
esac
exit 0

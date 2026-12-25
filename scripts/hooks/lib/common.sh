# Shared helpers for the plugin hooks. Sourced by the scripts one level up.
#
# Claude Code gives a command hook its input as a single JSON object on stdin
# (.tool_input.command, .tool_input.file_path, .prompt, ...). It sets no
# environment variables carrying the tool input or the prompt. A hook that
# reads the wrong channel gets an empty string, matches nothing and exits 0, which is
# indistinguishable from "nothing to report" -- so every hook reads its input
# through hook_input_field, and scripts/ci/tests/hooks.test.mjs feeds each one
# real stdin JSON.

# Byte-wise text tools: the same character classes on macOS and Linux, and no
# "illegal byte sequence" failure on unusual input.
export LC_ALL=C

HOOK_NAME=${0##*/}
HOOK_NAME=${HOOK_NAME%.sh}

# hook_require_jq
# Returns 1 with a message on stderr when jq is missing. For hooks that write
# JSON but read nothing from stdin.
hook_require_jq() {
  if ! command -v jq >/dev/null 2>&1; then
    echo "sui-dev-agents ${HOOK_NAME}: jq not found on PATH, hook skipped (install jq to enable it)" >&2
    return 1
  fi
}

# hook_input_field <jq-path>
# Prints the field from the JSON on stdin; prints nothing when it is absent.
# Returns 1 with a message on stderr when jq is missing or stdin is not JSON
# (empty stdin included: Claude Code always sends an object).
# Callers exit 1 on that: Claude Code reports a non-zero exit other than 2 as a
# hook error and carries on, so a hook that cannot read its input is visible
# without blocking the user's tool call. (Exit 2 would block it.)
hook_input_field() {
  hook_require_jq || return 1
  local input value
  input=$(cat)
  # (A regex test, not ${input//...}: pattern substitution in bash 3.2, the
  # /bin/bash on macOS, takes minutes on a 30 KB input.)
  if ! [[ "$input" =~ [^[:space:]] ]] || ! value=$(jq -r "$1 // empty" 2>/dev/null <<<"$input"); then
    echo "sui-dev-agents ${HOOK_NAME}: could not parse the hook input on stdin as JSON, hook skipped" >&2
    return 1
  fi
  printf '%s' "$value"
}

# hook_read_input
# For hooks that need several fields: reads stdin once into HOOK_INPUT, with the
# same failure contract as hook_input_field. Call it directly, not in $( ).
HOOK_INPUT=""
hook_read_input() {
  hook_require_jq || return 1
  HOOK_INPUT=$(cat)
  if ! [[ "$HOOK_INPUT" =~ [^[:space:]] ]] || ! jq -e 'type == "object"' >/dev/null 2>&1 <<<"$HOOK_INPUT"; then
    echo "sui-dev-agents ${HOOK_NAME}: could not parse the hook input on stdin as JSON, hook skipped" >&2
    return 1
  fi
}

# hook_field <jq-path>
# Prints the field from HOOK_INPUT; prints nothing when it is absent.
hook_field() {
  local value
  value=$(jq -r "$1 // empty" 2>/dev/null <<<"$HOOK_INPUT") || return 1
  printf '%s' "$value"
}

# one_line [max]
# Filter: every byte that is not printable ASCII (control characters, newlines, each
# byte of anything non-ASCII) becomes a space, output cut to max bytes (default 200).
# For text the model supplied, before it goes into hook output.
# (The trailing cat drains the pipe: no SIGPIPE upstream under pipefail.)
one_line() {
  tr -c ' -~' ' ' | { head -c "${1:-200}"; cat >/dev/null; }
}

# shell_unquote
# Filter: removes quotes (with the `$` of `$'...'` and `$"..."`), backslashes
# and `{ } ,` and lowercases, so that `"sui" client publish`,
# `s\ui client publish`, `SUI client publish` (macOS file systems are
# case-insensitive), `sui client pub$''lish`, `sui client {publish,}` and
# `--gas-budget 1"0000000000"` read the way the shell will run them. Any other
# `$` stays: `publish$X` must still end the word `publish`. Only used to
# detect, never to exempt.
shell_unquote() {
  sed -e "s/[$]\\([\"']\\)/\\1/g" | tr -d "\"'\\\\{}," | tr 'A-Z' 'a-z'
}

# join_continuations
# Filter: removes backslash-newline pairs, as the shell does before it reads a
# command, so `pub\<newline>lish` is `publish` here too.
join_continuations() {
  sed -e ':a' -e '/\\$/{' -e '$!N' -e 's/\\\n//' -e 'ta' -e '}'
}

# The guards below do not parse shell. They follow two rules instead:
#
#   Detection is broad. A line is treated as a transaction when, with quotes and
#   backslashes removed and case folded, it has the words sui ... client ...
#   <subcommand> in that order, whatever stands between them. That sees
#   `bash -c "sui client publish"`, `"sui" client publish`, `SUI client publish`,
#   `$(command -v sui) client publish`, `sui client 2>&1 publish` and
#   `sui client --client.config 'a;b.yaml' publish`. The cost is a question for
#   `echo "sui client publish"` and for `sui client objects | grep transfer`.
#
#   Exemption is narrow. A simulation flag only counts when the whole line is
#   made of things this file can read exactly (see plain_sui_calls_have_flag).
#   Everything else asks.

# sui_tx_regex <subcommand-alternation>
sui_tx_regex() {
  printf '%s' "sui[^[:space:]]*[[:space:]]+(.*[[:space:]])?client[[:space:]]+(.*[[:space:]])?(${1})([^[:alnum:]_-]|\$)"
}

# sui_client_runs <shell-command> <subcommand-alternation>
# True when the command runs `sui client <subcommand>` by the detection rule.
# The whole command is read as one line here, because a newline inside `$( )`,
# backquotes or a quoted string does not end a command:
# `sui client $(<newline>) publish` is one publish.
sui_client_runs() {
  local flat
  flat=$(printf '%s\n' "$1" | join_continuations | shell_unquote | tr '\n' ' ')
  grep -qE "$(sui_tx_regex "$2")" <<<"$flat"
}

# sui_client_lines <shell-command> <subcommand-alternation> [--rest]
# Prints, unmodified, every line of the command (continuations joined) that
# runs `sui client <subcommand>` by the detection rule above. Prints nothing
# when the words only come together across lines; sui_client_runs is true for
# those, and callers must not exempt them.
#
# With --rest, prints the command with exactly those lines emptied instead:
# what a caller has not looked at yet.
#
# Lines are matched as one stream (line N of the unquoted copy is line N of the
# original), not one process per line: a 2,000-line heredoc must cost
# milliseconds. Text goes through variables, not `... | grep -q`: under
# pipefail a writer killed by SIGPIPE would read as "no match".
sui_client_lines() {
  local joined plain numbers n
  local -a script=()
  joined=$(printf '%s\n' "$1" | join_continuations)
  plain=$(shell_unquote <<<"$joined")
  numbers=$(grep -nE "$(sui_tx_regex "$2")" <<<"$plain" | cut -d: -f1) || true
  if [[ -z "$numbers" ]]; then
    if [[ "${3:-}" == --rest ]]; then
      printf '%s\n' "$joined"
    fi
    return 0
  fi
  if [[ "${3:-}" == --rest ]]; then
    for n in $numbers; do
      script+=(-e "${n}s/.*//")
    done
    sed "${script[@]}" <<<"$joined"
  else
    for n in $numbers; do
      script+=(-e "${n}p")
    done
    sed -n "${script[@]}" <<<"$joined"
  fi
}

# Characters a word may consist of for the exemption: nothing the shell treats
# specially. (The hyphen is last so the set can sit inside a bracket.)
SAFE_CHARS='A-Za-z0-9_@%+=:,./~-'

# The start of a plain `sui client` call: optional VAR=value words, then sui itself.
SUI_CALL_START="^[[:blank:]]*([A-Za-z_][A-Za-z0-9_]*=[${SAFE_CHARS}]*[[:blank:]]+)*([${SAFE_CHARS}]*/)?sui[[:blank:]]+client[[:blank:]]+"

# plain_sui_bare <line> <subcommand-alternation> <mark>
# Steps 1-4 of the grammar below: prints the line with variables and simple
# strings replaced by <mark> and simple redirections removed. Returns 1 when the
# line is not made only of things that can be read exactly. Several lines at once
# work the same way: all of them have to pass.
plain_sui_bare() {
  local line=$1 subs=$2 mark=$3 bare
  if grep -qiE "[\"'][^\"']*(sui|client|${subs})[^\"']*[\"']" <<<"$line"; then
    return 1
  fi
  bare=$(printf '%s\n' "$line" | sed -E \
    -e 's/\$\{[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*/'"${mark}"'/g' \
    -e "s/\"[[:blank:]${SAFE_CHARS}]*\"|'[^']*'/${mark}/g" \
    -e 's/[[:blank:]][0-9]*>&[0-9]+([[:blank:];&|]|$)/ \1/g' \
    -e "s/[[:blank:]][0-9]*>>?[[:blank:]]*[${SAFE_CHARS}]+/ /g")
  if grep -qvE "^[[:blank:];&|${SAFE_CHARS}]*\$" <<<"$bare"; then
    return 1
  fi
  printf '%s\n' "$bare"
}

# plain_sui_calls_have_flag <line> <flag-alternation> <subcommand-alternation>
# True only when every `sui client <subcommand>` on the line is a plain call
# that carries one of the flags. Used to let simulations (--dry-run and
# friends) through, so it accepts a small grammar and refuses the rest:
#
#   1. A quoted string that mentions sui, client or a subcommand is refused
#      (`bash -c "sui client publish"`, `"sui" client publish`).
#   2. $NAME and ${NAME} become "_". So does a double-quoted string of safe
#      characters and spaces, and a single-quoted string (literal in shell).
#      A flag inside any of them is gone; text glued to them cannot become one
#      (`"x"--dry-run` is `_--dry-run`).
#   3. A simple output redirection goes away with its target (`> out.json`,
#      `2>/dev/null`, `2>&1`, and so `> --dry-run`). `>&1--dry-run` is not
#      one: the shell reads that as a file name, so it is left for rule 4.
#   4. What is left may only be safe-character words, spaces, tabs and ; & |.
#      (Not other white space: the shell does not split words at a vertical
#      tab, form feed or carriage return, so `x<VT>--dry-run` is one word.)
#      Anything else -- a quote that did not pair, a backslash, `$(`, a
#      backquote, `${X:+...}`, `<`, braces, a comment -- is refused. With only
#      words and separators left, cutting at ; & | is exactly what the shell
#      does, so each flag belongs to the command it is written on.
#   5. Each piece that is a transaction must start with sui itself, after
#      optional VAR=value words (not `sudo sui ...`, not `echo sui ...`), have
#      no bare `--` (it ends option parsing), and have the flag as a word.
#      The word right after `--publish` or `--upgrade` does not count: those
#      `sui client ptb` options take it as a path, whatever it looks like, so
#      `ptb --publish --dry-run` publishes the directory named `--dry-run`.
#   6. At least one piece must be a transaction: if none is, it was hidden in
#      something replaced in step 2.
plain_sui_calls_have_flag() {
  local line=$1 flags=$2 subs=$3 bare part found=0
  bare=$(plain_sui_bare "$line" "$subs" _) || return 1
  while IFS= read -r part; do
    grep -qiE "$(sui_tx_regex "$subs")" <<<"$part" || continue
    found=1
    grep -qE "${SUI_CALL_START}" <<<"$part" || return 1
    part=$(sed -E 's/(^|[[:blank:]])--(publish|upgrade)[[:blank:]]+[^[:blank:]]+/ /g' <<<"$part")
    if grep -qE '(^|[[:blank:]])--([[:blank:]]|$)' <<<"$part"; then
      return 1
    fi
    grep -qE "(^|[[:blank:]])(${flags})([[:blank:]]|\$)" <<<"$part" || return 1
  done < <(tr ';&|' '\n\n\n' <<<"$bare")
  [[ $found -eq 1 ]]
}

# Every `sui client` subcommand that signs or broadcasts (sui 1.85.2), and the
# flags that make such a command a simulation (or help).
SUI_TX_SUBCOMMANDS='publish|upgrade|call|ptb|transfer|transfer-sui|pay|pay-sui|pay-all-sui|send-funds|merge-coin|split-coin|party-transfer|serialized-tx|serialized-tx-kind|execute-signed-tx|execute-combined-signed-tx|test-publish|test-upgrade'
SUI_SIMULATION_FLAGS='--dry-run|--dev-inspect|--preview|--serialize-unsigned-transaction|--help|-h'

# Beyond this many bytes a command is not parsed at all (join_continuations alone
# takes too long on many continued lines).
SUI_MAX_COMMAND_BYTES=131072

# The grammar below costs several processes per line and per ;&| piece, and a hook that
# runs past its timeout lets the command run: beyond these sizes it is not applied.
SUI_MAX_SIGNING_LINES=50
SUI_MAX_SIGNING_PIECES=200

# sui_too_large_to_read <cmd> <subcommand-alternation>
# True when the lines that sign are too many, or hold too many pieces.
sui_too_large_to_read() {
  local lines count
  lines=$(printf '%s\n' "$1" | join_continuations | shell_unquote | grep -E "$(sui_tx_regex "$2")") || return 1
  count=$(grep -c '' <<<"$lines")
  ((count > SUI_MAX_SIGNING_LINES)) && return 0
  count=$(tr ';&|' '\n\n\n' <<<"$lines" | grep -c '')
  ((count > SUI_MAX_SIGNING_PIECES))
}

# sui_tx_needs_decision <cmd> <subcommand-alternation> <simulation-flags>
# True when the command signs and is not wholly a whitelisted simulation (or is too
# large to tell).
sui_tx_needs_decision() {
  local cmd=$1 subs=$2 flags=$3 lines line rest
  sui_client_runs "$cmd" "$subs" || return 1
  if sui_too_large_to_read "$cmd" "$subs"; then
    return 0
  fi

  # The words only come together across lines (a newline inside a substitution or
  # a quoted string): not something to read flags from.
  lines=$(sui_client_lines "$cmd" "$subs")
  [[ -n "$lines" ]] || return 0

  while IFS= read -r line; do
    plain_sui_calls_have_flag "$line" "$flags" "$subs" || return 0
  done <<<"$lines"

  # Every line that is a transaction on its own is a simulation. The rest of the
  # command must not spell another one across lines next to them
  # (`sui client publish --dry-run` on one line, `sui client $(<newline>) call` below).
  rest=$(sui_client_lines "$cmd" "$subs" --rest)
  sui_client_runs "$rest" "$subs"
}

# sui_pinned_env <cmd> <subcommand-alternation>
# Which env does the command itself name for its transactions?
#   0, alias printed: every signing line is a plain call with exactly one
#      `--client.env <literal word>` directly after `sui client`, all the same.
#   1: `--client.env` appears nowhere in the command (the active env applies).
#   2: anything else.
sui_pinned_env() {
  local cmd=$1 subs=$2 plain lines line bare part found word alias="" rest
  # "@" stands for a variable or a string: a safe character that no alias can
  # contain, so `--client.env "$NET"` cannot read as a literal name.
  local pinned="${SUI_CALL_START}--client\.env[[:blank:]]+([A-Za-z0-9_][A-Za-z0-9._-]*)([[:blank:]]|\$)"
  plain=$(printf '%s\n' "$cmd" | join_continuations | shell_unquote)
  grep -qF -- '--client.env' <<<"$plain" || return 1
  lines=$(sui_client_lines "$cmd" "$subs")
  [[ -n "$lines" ]] || return 2
  while IFS= read -r line; do
    bare=$(plain_sui_bare "$line" "$subs" @) || return 2
    found=0
    while IFS= read -r part; do
      grep -qiE "$(sui_tx_regex "$subs")" <<<"$part" || continue
      found=1
      [[ "$part" =~ $pinned ]] || return 2
      word=${BASH_REMATCH[3]}
      if grep -qE -- '--client\.env.*--client\.env' <<<"$part"; then
        return 2
      fi
      [[ -z "$alias" || "$alias" == "$word" ]] || return 2
      alias=$word
    done < <(tr ';&|' '\n\n\n' <<<"$bare")
    [[ $found -eq 1 ]] || return 2
  done <<<"$lines"
  # A transaction spelled across the other lines is not covered by the pin.
  rest=$(sui_client_lines "$cmd" "$subs" --rest)
  if sui_client_runs "$rest" "$subs"; then
    return 2
  fi
  printf '%s' "$alias"
}

# sui_only_pinned_calls <cmd> <subcommand-alternation>
# True when every piece of every line (cut at ; & | after the reduction above) is
# empty, `cd <word>`, or starts with `sui client --client.env <word>`, with nothing
# in front of it: no VAR=value, no path, no other program. This is the whole of what
# a subagent may sign with; listing what is harmful does not end.
sui_only_pinned_calls() {
  local joined bare pieces
  local call="sui[[:blank:]]+client[[:blank:]]+--client\.env[[:blank:]]+[A-Za-z0-9_][A-Za-z0-9._-]*([[:blank:]].*)?"
  local chdir="cd[[:blank:]]+[${SAFE_CHARS}]+[[:blank:]]*"
  joined=$(printf '%s\n' "$1" | join_continuations)
  bare=$(plain_sui_bare "$joined" "$2" @) || return 1
  # (Through a variable: in a pipeline, grep -q stopping early would fail the
  # writer under pipefail and turn "found something else" into success.)
  pieces=$(tr ';&|' '\n\n\n' <<<"$bare")
  ! grep -qvE "^[[:blank:]]*(${call}|${chdir})?\$" <<<"$pieces"
}

# sui_large_gas_budget <cmd>
# True when a publish or upgrade command carries a --gas-budget of 11+ digits of
# MIST (>= 10 SUI) anywhere in it.
sui_large_gas_budget() {
  local plain
  sui_client_runs "$1" 'publish|upgrade|test-publish|test-upgrade' || return 1
  plain=$(join_continuations <<<"$1" | shell_unquote)
  grep -qE -- '--gas-budget[[:space:]=]+\+?0*[1-9][0-9]{10,}' <<<"$plain"
}

# emit_pretool_ask <reason>
# PreToolUse: have Claude Code ask the user before the tool call runs. The
# reason is shown in the permission prompt (and to Claude if the call is denied).
emit_pretool_ask() {
  jq -cn --arg reason "$1" \
    '{hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: $reason}}'
}

# emit_pretool_deny <reason>
# PreToolUse: refuse the tool call; the reason is shown to Claude.
emit_pretool_deny() {
  jq -cn --arg reason "$1" \
    '{hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: $reason}}'
}

# emit_context <hook-event-name> <text>
# Adds text to Claude's context next to the tool result. Plain stdout from a
# PreToolUse or PostToolUse hook does not reach Claude; this does.
emit_context() {
  jq -cn --arg event "$1" --arg text "$2" \
    '{hookSpecificOutput: {hookEventName: $event, additionalContext: $text}}'
}

# emit_system_message <text>
# Shows a warning to the user. For events whose plain stdout reaches nobody
# (Stop) when the message is for the person, not an instruction for Claude.
emit_system_message() {
  jq -cn --arg text "$1" '{systemMessage: $text}'
}

# Which network would a `sui client` command sign for? The env alias is only a
# name, so the node is asked for its chain id. Anything short of a clean answer
# is "unknown", which callers treat like mainnet.
SUI_CHAIN_MAINNET=35834a8a
SUI_CHAIN_TESTNET=4c78adac

# All sui calls of one hook share this deadline (hooks.json allows 30 s).
SUI_DEADLINE_AT=""

# sui_read <sui-arguments...>
# Runs sui and puts its stdout in SUI_OUT. Returns 1 when sui fails, 2 when the
# deadline passes. Built-ins only (no `timeout` on macOS). A late sui is left
# running, never killed (it writes client.yaml); it and the subshell waiting for
# it have stderr redirected, so they do not keep the hook's pipes open.
sui_read() {
  local secs=${SUI_HOOK_DEADLINE_SECS:-8} left line status=""
  SUI_OUT=""
  # At most 20: the deadline has to end before the hook's timeout in hooks.json.
  [[ "$secs" =~ ^0*([0-9]|1[0-9]|20)$ ]] || secs=8
  [[ -n "$SUI_DEADLINE_AT" ]] || SUI_DEADLINE_AT=$((SECONDS + 10#$secs))
  left=$((SUI_DEADLINE_AT - SECONDS))
  ((left > 0)) || return 2
  while IFS= read -r -t "$left" line; do
    # The last line carries the exit status: bash 3.2 cannot wait for a process
    # substitution, and its `read -t` does not tell a timeout from end of file.
    if [[ "$line" == sui-exit=* ]]; then
      status=${line#sui-exit=}
      break
    fi
    SUI_OUT+="$line"$'\n'
    left=$((SUI_DEADLINE_AT - SECONDS))
    ((left > 0)) || break
  done < <(
    exec 2>/dev/null
    set +e
    # `n` answers the "create a new wallet?" prompt of a fresh install.
    echo n | sui "$@"
    printf '\nsui-exit=%s\n' "${PIPESTATUS[1]}"
  )
  if [[ -z "$status" ]]; then
    ((SECONDS < SUI_DEADLINE_AT)) && return 1
    return 2
  fi
  [[ "$status" == 0 ]] || return 1
}

# net_mark_unknown <why>
net_mark_unknown() {
  NET_CLASS=unknown
  NET_WHY=$1
}

# net_read <sui-arguments...>
# sui_read that records why the network is unknown when it fails.
net_read() {
  local rc=0
  sui_read "$@" || rc=$?
  case $rc in
    1) net_mark_unknown "sui client failed" ;;
    2) net_mark_unknown "sui did not answer in time" ;;
  esac
  return $rc
}

# sui_net_resolve [alias]
# Always returns 0 and sets NET_ALIAS, NET_CHAIN (8 hex or empty), NET_SIGNER
# (or empty), NET_CLASS (open | mainnet | unknown) and NET_WHY (empty unless
# unknown). Call it directly, not in $( ).
sui_net_resolve() {
  local line hex='^Hex: ([0-9a-f]{8})$' address='^0x[0-9a-f]{64}$'
  local -a env_flag=()
  NET_ALIAS=${1:-} NET_CHAIN="" NET_SIGNER="" NET_CLASS=open NET_WHY=""
  if ! command -v sui >/dev/null 2>&1; then
    net_mark_unknown "sui not found"
    return 0
  fi
  if [[ -n "$NET_ALIAS" ]]; then
    env_flag=(--client.env "$NET_ALIAS")
  elif net_read client active-env; then
    while IFS= read -r line; do
      [[ -z "$line" ]] || NET_ALIAS=$line
    done <<<"$SUI_OUT"
  fi
  # (${a[@]+...}: bash 3.2 calls an empty array unbound under `set -u`.)
  if [[ -z "$NET_WHY" ]] && net_read client ${env_flag[@]+"${env_flag[@]}"} chain-identifier; then
    while IFS= read -r line; do
      if [[ "$line" =~ $hex ]]; then
        NET_CHAIN=${BASH_REMATCH[1]}
      fi
    done <<<"$SUI_OUT"
    [[ -n "$NET_CHAIN" ]] || net_mark_unknown "unexpected chain-identifier output"
  fi
  # Last, so a slow answer here cannot use up the time the chain id needs. A
  # missing signer does not make the network unknown.
  if sui_read client ${env_flag[@]+"${env_flag[@]}"} active-address; then
    while IFS= read -r line; do
      if [[ "$line" =~ $address ]]; then
        NET_SIGNER=$line
      fi
    done <<<"$SUI_OUT"
  fi
  if [[ "$NET_CHAIN" == "$SUI_CHAIN_MAINNET" ]]; then
    NET_CLASS=mainnet
  elif [[ -n "$NET_CHAIN" && "$NET_ALIAS" == *[Mm][Aa][Ii][Nn]* ]]; then
    net_mark_unknown "alias says mainnet but the chain is $NET_CHAIN"
  fi
}

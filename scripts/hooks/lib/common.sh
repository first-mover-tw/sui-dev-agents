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

# hook_require_awk
# The same for awk, which the command guards join lines with: without it they would
# see no command at all and stay silent.
hook_require_awk() {
  if ! command -v awk >/dev/null 2>&1; then
    echo "sui-dev-agents ${HOOK_NAME}: awk not found on PATH, hook skipped (install awk to enable it)" >&2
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
# `$` stays: `publish$X` must still end the word `publish`. A closed `${...}`
# without blanks gets a `)` after it, so that the word behind it is still seen
# once the braces are gone: `${X:-}publish` runs publish, `$xpublish` does not.
# Only used to detect, never to exempt. The same for `$NAME` ended by a character that
# is removed here (`"$X"publish`): without the `)` it would read as `$xpublish`.
shell_unquote() {
  sed -e "s/[$]\\([\"']\\)/\\1/g" -e 's/\${[^{}[:space:]]*}/&)/g' -e "s/[$][A-Za-z_][A-Za-z0-9_]*[\"'\\\\{},]/&)/g" | tr -d "\"'\\\\{}," | tr 'A-Z' 'a-z'
}

# join_continuations
# Filter: removes backslash-newline pairs, as the shell does before it reads a
# command, so `pub\<newline>lish` is `publish` here too. The last line has
# nothing to join and keeps its backslash. One pass: sed, collecting the lines in
# its pattern space, takes seconds on many continued lines. (print with ORS, not
# printf: some awks limit the length of a formatted string.)
join_continuations() {
  awk 'NR > 1 { if (cont) { ORS = ""; print substr(prev, 1, length(prev) - 1) } else { ORS = "\n"; print prev } }
    { prev = $0; cont = /\\$/ }
    END { if (NR) { ORS = "\n"; print prev } }'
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

# What can stand in front of a word and leave it a word of its own: blanks, or the end
# of an expansion that may be empty (`$(:)client`, `${X}publish`, `$!publish`). Not a
# variable name: `$NOPEpublish` is one variable.
SUI_BEFORE_WORD='([[:space:])`}]|\$[0-9@*#?!$-])'
# What can follow the word "client" without a blank and still leave it `client`: an
# operator or the start of an expansion (`client</dev/null`, `client>out`,
# `client$NOPE`). Not `.`, `/`, `-` and the like: `client.ts` is a file.
SUI_CLIENT_WORD='client([<>&|;()`$][^[:space:]]*)?'

# sui_tx_regex <subcommand-alternation>
sui_tx_regex() {
  printf '%s' "sui[^[:space:]]*[[:space:]]+(.*${SUI_BEFORE_WORD})?${SUI_CLIENT_WORD}[[:space:]]+(.*${SUI_BEFORE_WORD})?(${1})([^[:alnum:]_-]|\$)"
}

# sui_client_runs <shell-command> <subcommand-alternation>
# True when the command runs `sui client <subcommand>` by the detection rule.
# The whole command is read as one line here, because a newline inside `$( )`,
# backquotes or a quoted string does not end a command:
# `sui client $(<newline>) publish` is one publish.
# Only "searched and did not match" is a no. When a filter or grep fails it cannot
# tell: it answers yes and sets SUI_CANNOT_TELL. Call it directly, not in $( ).
SUI_CANNOT_TELL=""
sui_client_runs() {
  local flat rc=0
  if flat=$(printf '%s\n' "$1" | join_continuations | shell_unquote | tr '\n' ' '); then
    grep -qE "$(sui_tx_regex "$2")" <<<"$flat" || rc=$?
    case $rc in
      0) return 0 ;;
      1) return 1 ;;
    esac
  fi
  SUI_CANNOT_TELL=1
  return 0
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
  joined=$(printf '%s\n' "$1" | join_continuations) || return 1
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

# A `sui client` call whose env (if named) and subcommand are literal words: never a
# variable or a string in either place.
SUI_LITERAL_CALL="sui[[:blank:]]+client([[:blank:]]+--client\\.env[[:blank:]]+[A-Za-z0-9_][A-Za-z0-9._-]*)?[[:blank:]]+[a-z][a-z0-9-]*([[:blank:]].*)?"

# plain_sui_bare <line> <subcommand-alternation> <mark> [keep]
# Steps 1-4 of the grammar below: prints the line with variables and simple
# strings replaced by <mark> and simple redirections removed. Returns 1 when the
# line is not made only of things that can be read exactly. Several lines at once
# work the same way: all of them have to pass. With "keep", a simple string without
# blanks leaves its content after the mark (`s"ui"` is <mark> between s and ui) and a
# variable leaves its name between two "%".
# Strings are replaced in one pass, left to right: a quote that is inside another
# string is left unpaired and the line refused. A second pass would pair up what the
# first left over, and swallow whatever stands between.
plain_sui_bare() {
  local line=$1 subs=$2 mark=$3 bare rc=0
  local strings="s/\"[[:blank:]${SAFE_CHARS}]*\"|'[^']*'/${mark}/g"
  local -a content=()
  local variables='s/\$\{[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*/'"${mark}"'/g'
  if [[ "${4:-}" == keep ]]; then
    variables='s/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/%\1\2%/g'
    # (Only strings of safe characters: it cannot reach across a word.)
    content=(-e "s/\"([${SAFE_CHARS}]*)\"|'([${SAFE_CHARS}]*)'/${mark}\\1\\2/g")
  fi
  # (Only "searched and did not match" passes, here and below: a failed tool refuses.)
  grep -qiE "[\"'][^\"']*(sui|client|${subs})[^\"']*[\"']" <<<"$line" || rc=$?
  [[ $rc -eq 1 ]] || return 1
  bare=$(printf '%s\n' "$line" | sed -E \
    -e "$variables" \
    ${content[@]+"${content[@]}"} -e "$strings" \
    -e 's/[[:blank:]][0-9]*>&[0-9]+([[:blank:];&|]|$)/ \1/g' \
    -e "s/[[:blank:]][0-9]*>>?[[:blank:]]*[${SAFE_CHARS}]+/ /g") || return 1
  rc=0
  grep -qvE "^[[:blank:];&|${SAFE_CHARS}]*\$" <<<"$bare" || rc=$?
  [[ $rc -eq 1 ]] || return 1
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
  local line=$1 flags=$2 subs=$3 bare part found=0 rc
  bare=$(plain_sui_bare "$line" "$subs" _) || return 1
  while IFS= read -r part; do
    # (Exit 1 is "no match"; a failed grep refuses the line.)
    rc=0
    grep -qiE "$(sui_tx_regex "$subs")" <<<"$part" || rc=$?
    [[ $rc -ne 1 ]] || continue
    [[ $rc -eq 0 ]] || return 1
    found=1
    grep -qE "${SUI_CALL_START}" <<<"$part" || return 1
    part=$(sed -E 's/(^|[[:blank:]])--(publish|upgrade)[[:blank:]]+[^[:blank:]]+/ /g' <<<"$part")
    rc=0
    grep -qE '(^|[[:blank:]])--([[:blank:]]|$)' <<<"$part" || rc=$?
    [[ $rc -eq 1 ]] || return 1
    grep -qE "(^|[[:blank:]])(${flags})([[:blank:]]|\$)" <<<"$part" || return 1
  done < <(tr ';&|' '\n\n\n' <<<"$bare")
  [[ $found -eq 1 ]]
}

# Every `sui client` subcommand that signs or broadcasts (sui 1.85.2), and the
# flags that make such a command a simulation (or help).
SUI_TX_SUBCOMMANDS='publish|upgrade|call|ptb|transfer|transfer-sui|pay|pay-sui|pay-all-sui|send-funds|merge-coin|split-coin|party-transfer|serialized-tx|serialized-tx-kind|execute-signed-tx|execute-combined-signed-tx|test-publish|test-upgrade'
SUI_SIMULATION_FLAGS='--dry-run|--dev-inspect|--preview|--serialize-unsigned-transaction|--help|-h'

# Beyond this many bytes a command is not parsed at all.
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

# sui_subcommands_literal <cmd> <subcommand-alternation>
# True when every `sui client` call on the lines that mention one has a literal
# subcommand. A simulation flag on one call says nothing about `sui client "pub"lish`
# next to it, which the detection rule does not count as a transaction.
sui_subcommands_literal() {
  local lines bare pieces others stripped rc=0
  # The caller has found such lines: none now means a tool failed. In every search
  # below only "looked and found none" may exempt.
  lines=$(sui_client_lines "$1" '[^[:space:]]+') || return 1
  [[ -n "$lines" ]] || return 1
  bare=$(plain_sui_bare "$lines" "$2" @ keep) || return 1
  pieces=$(tr ';&|' '\n\n\n' <<<"$bare") || return 1
  [[ -n "$pieces" ]] || return 1
  others=$(grep -vE "^[[:blank:]]*([A-Za-z_][A-Za-z0-9_]*=[${SAFE_CHARS}]*[[:blank:]]+)*([${SAFE_CHARS}]*/)?${SUI_LITERAL_CALL}\$" <<<"$pieces") || rc=$?
  [[ $rc -ne 1 ]] || return 0
  [[ $rc -eq 0 ]] || return 1
  # Is one of the rest a `sui client` call all the same, with or without the string marks?
  stripped=$(tr -d '@' <<<"$others") || return 1
  rc=0
  # (In this view "%" closes a variable and "@" stands before the content of a string.)
  grep -qiE "sui[^[:space:]]*[[:space:]]+(.*(${SUI_BEFORE_WORD}|%))?client([<>&|;()\`\$%@[:space:]]|\$)" <<<"$others"$'\n'"$stripped" || rc=$?
  [[ $rc -eq 1 ]]
}

# sui_tx_needs_decision <cmd> <subcommand-alternation> <simulation-flags>
# True when the command signs and is not wholly a whitelisted simulation (or is too
# large to tell).
sui_tx_needs_decision() {
  local cmd=$1 subs=$2 flags=$3 lines line rest
  sui_client_runs "$cmd" "$subs" || return 1
  [[ -z "$SUI_CANNOT_TELL" ]] || return 0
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
  if sui_client_runs "$rest" "$subs"; then
    return 0
  fi
  ! sui_subcommands_literal "$cmd" "$subs"
}

# sui_readable_env <cmd> <subcommand-alternation>
# Can the whole command be read well enough to name the network it signs on?
# True when every piece of every line (cut at ; & | after the reduction above) is
# empty, `cd <word>`, or a call of exactly this shape, with nothing in front:
#   sui client [--client.env <alias>] <subcommand> <arguments...>
# where <alias> and <subcommand> are literal words (never a variable or a string:
# `"pub"lish` is not readable), and either no call has --client.env or all have the
# same one. Prints that alias (nothing when the active env applies). This decides
# only what the question says, never whether something runs unasked.
sui_readable_env() {
  local joined bare pieces calls others aliases first
  # "@" stands for a variable or a string: a safe character that neither an alias
  # nor a subcommand can contain.
  local start="^[[:blank:]]*sui[[:blank:]]+client"
  local pin="[[:blank:]]+--client\.env[[:blank:]]+"
  local name="[A-Za-z0-9_][A-Za-z0-9._-]*"
  local chdir="cd[[:blank:]]+[${SAFE_CHARS}]+[[:blank:]]*"
  joined=$(printf '%s\n' "$1" | join_continuations)
  bare=$(plain_sui_bare "$joined" "$2" @) || return 1
  # (Variables, not pipelines: grep -q stopping early would fail the writer under
  # pipefail and turn "found something else" into success.)
  pieces=$(tr ';&|' '\n\n\n' <<<"$bare")
  if grep -qvE "^[[:blank:]]*(${SUI_LITERAL_CALL}|${chdir})?\$" <<<"$pieces"; then
    return 1
  fi
  calls=$(grep -E "${start}" <<<"$pieces") || return 1
  # --client.env anywhere but directly after `sui client`
  others=$(sed -E "s/${start}${pin}/ /" <<<"$calls")
  if grep -qF -- '--client.env' <<<"$others"; then
    return 1
  fi
  aliases=$(sed -E -n "s/${start}${pin}(${name})([[:blank:]].*)?\$/\1/p" <<<"$calls")
  [[ -n "$aliases" ]] || return 0
  [[ $(grep -c '' <<<"$aliases") -eq $(grep -c '' <<<"$calls") ]] || return 1
  first=$(head -n 1 <<<"$aliases")
  if grep -qvxF -- "$first" <<<"$aliases"; then
    return 1
  fi
  printf '%s' "$first"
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

# Script files. A command can sign through a file it runs, so the files are looked at
# too (one level deep: what a script runs in turn is not followed).

# A script file over this size is not read.
SUI_MAX_SCRIPT_BYTES=262144
# The directories a command changes to that are followed.
SUI_MAX_SCRIPT_DIRS=20
# The `cd` and `pushd` words of one command that are followed.
SUI_MAX_SCRIPT_CDS=200

# Where a command can start: the start of the command or after an operator or a quote,
# then any wrappers, shell keywords and VAR=value words.
SUI_AT_COMMAND=$'(^|[;&|(){}`"\'\n])[[:space:]]*(((sudo|env|time|nohup|exec|command|timeout|gtimeout|nice|xargs|then|do|else|elif|if|while|until|!)[[:space:]]+(-[^[:space:]]*[[:space:]]+([^-[:space:]/.][^[:space:]/]*[[:space:]]+)?)*([0-9.$][^[:space:]/]*[[:space:]]+)?)|([A-Za-z_][A-Za-z0-9_]*\\+?=[^[:space:]]*[[:space:]]+))*'
# What a command that may run a script file holds: a shell's name anywhere, or in
# command position `source`, `.`, `eval`, or a word with "/" or a script suffix.
SUI_SHELL_WORD=$'(^|[^A-Za-z0-9_.-])([Bb][Aa]|[Zz])?[Ss][Hh]($|[[:space:]"\'<>;&|)])'
SUI_SCRIPT_WORD="${SUI_AT_COMMAND}"$'((source|eval|\\.)[[:space:]]|("[^"]*|\'[^\']*|[^[:space:];&|()<>"\']*)(/|\\.(ba|z)?sh))'

# script_possible <cmd>
# Built-ins only: false means script_candidates would find nothing, so that a command
# without a script costs no process.
script_possible() {
  [[ "$1" =~ $SUI_SHELL_WORD || "$1" =~ $SUI_SCRIPT_WORD ]]
}

# script_words
# Filter: the words of a command (continuations joined) that run a script, one line
# each: "I<word>" when a shell, `source` or `.` in command position is told to run it,
# "W<word>" otherwise, in lower case when it stands in the body of a heredoc that ends and
# is not fed to a shell; and "D<dir>" for every `cd` or `pushd`. It does not parse shell: quotes keep a word together, and where that may hide a command
# (a heredoc, an unpaired quote, `-c`, `eval`, a substitution inside quotes) the text
# is read a second time with the quotes ignored.
script_words() {
  awk '
  function emit(x, ran,   t) {
    if (x == "" || x ~ /\n/) return
    t = ran ? "I" : "W"
    if (body) t = tolower(t)
    if ((t x) in seen) return
    seen[t x] = 1
    print t x
  }
  function endword(   x, b, cmdword) {
    if (!have) return
    x = w; w = ""; have = 0
    if (redir) { redir = 0; return }
    b = x
    sub(/.*\//, "", b)
    if (cdarg) {
      if (x ~ /^-/) return
      cdarg = 0
      if (x !~ /\n/) print "D" x
      return
    }
    if (interp) {
      # (`-login` and `-norc` hold an "o" and take no value: what is taken for one may be the
      # script, so it is a candidate too. A path, or a further option, is never taken.)
      if (optval) {
        taken = (optval == 2 || x !~ /[.\/]|^[-+]/)
        if (taken && optval == 1) emit(x, ran)
        optval = 0
        if (taken) return
      }
      if (x ~ /^[-+]./) {
        if (x == "--rcfile" || x == "--init-file") optval = 2
        else if (x !~ /^--/) {
          if (x ~ /^-[A-Za-z]*c[A-Za-z]*$/) { again = 1; isc = 1 }
          if (x ~ /^[-+][A-Za-z]*[oO][A-Za-z]*$/) optval = 1
        }
        return
      }
      interp = 0
      if (!isc) { emit(x, ran); cmdpos = 0; return }
      isc = 0; cmdpos = 1; inline = 1
    }
    if (inline) {
      inline = 0
      # A whole command in one string is not a path: the second reading takes it apart.
      if (x ~ /[ \t\n]/) { cmdpos = 0; return }
    }
    cmdword = 0
    if (cmdpos) {
      if (wrapval) { wrapval = 0; return }
      if (x ~ /^[A-Za-z_][A-Za-z0-9_]*\+?=/) return
      if (wrapper != "" && x ~ /^-/) {
        if (wrapper ~ /timeout$/) wrapval = (x ~ /^(-[sk]|--signal|--kill-after)$/)
        else if (wrapper == "nice") wrapval = (x ~ /^(-n|--adjustment)$/)
        else if (wrapper == "xargs") wrapval = (x ~ /^-[nPILEsdaJR]$/)
        else wrapval = (x ~ /^-[ug]$/)
        return
      }
      if (duration) { duration = 0; return }
      if (b ~ /^(sudo|env|time|nohup|exec|command|timeout|gtimeout|nice|xargs)$/) {
        if (x ~ /\//) emit(x, 0)
        wrapper = b; duration = (b ~ /timeout$/)
        return
      }
      if (x ~ /^(then|do|else|elif|if|while|until|!|\{|\})$/) return
      cmdpos = 0; wrapper = ""; cmdword = 1
      if (x == "cd" || x == "pushd") { cdarg = 1; return }
      if (x == "." || x == "source") { interp = 1; ran = 1; isc = 0; return }
      if (x == "eval") again = 1
      if (x ~ /\// || x ~ /\.(sh|bash|zsh)$/) emit(x, 0)
    }
    if (tolower(b) ~ /^(bash|sh|zsh)$/) { interp = 1; ran = cmdword; isc = 0 }
  }
  function separator() {
    endword()
    cmdpos = 1; interp = 0; inline = 0; optval = 0; wrapper = ""; wrapval = 0; redir = 0; cdarg = 0; duration = 0
  }
  function add(c) {
    # (No path is this long, and appending without end takes quadratic time.)
    if (length(w) < 4096) w = w c
    have = 1
  }
  function read_line(text,   chars, n, i, c, d) {
    n = split(text, chars, "")
    chars[++n] = "\n"
    comment = 0
    for (i = 1; i <= n; i++) {
      c = chars[i]; d = (i < n) ? chars[i + 1] : ""
      if (comment) { if (c == "\n") { comment = 0; separator() } continue }
      if (quote != "") {
        if (c == quote) quote = ""
        else if (quote == "\"" && c == "\\" && d ~ /["\\$`]/) { add(d); i++ }
        else {
          if (quote == "\"" && (c == "`" || (c == "$" && d == "("))) again = 1
          add(c)
        }
      }
      else if (c == "\"" || c == sq) {
        sub(/\$$/, "", w)
        if (!blind) { quote = c; have = 1 }
      }
      else if (c == "\\") { if (!blind && d != "\n" && d != "") { add(d); i++ } }
      else if (c == " " || c == "\t" || c == "\r") endword()
      else if (c == "#" && !have) comment = 1
      else if (c == "<" || c == ">") {
        if (w ~ /^[0-9]+$/) { w = ""; have = 0 }
        endword()
        redir = 1
        if (c == "<" && d == "<") again = 1
        while (i < n && chars[i + 1] ~ /[<>&|]/) i++
      }
      else if (c == "&" && d == ">") endword()
      else if (c ~ /[;&|()`\n]/) separator()
      else add(c)
    }
  }
  function start() {
    w = ""; have = 0; quote = ""
    cmdpos = 1; interp = 0; inline = 0; optval = 0; wrapper = ""; wrapval = 0; redir = 0; cdarg = 0; duration = 0
  }
  function odd(text, mark) { return gsub(mark, "", text) % 2 }
  # A line with <fill> for each of its complete quoted strings, a substitution inside a double-
  # quoted one and the quotes in that included. A string that does not end stays as it is.
  # <unclosed> says whether anything was still open at the end.
  function bare(l, fill,   n, i, m, c, ctx, depth, from, out, part, text) {
    n = length(l); m = 0; depth = 0; ctx[0] = "("
    for (i = 1; i <= n; i++) {
      c = substr(l, i, 1)
      out[++m] = c
      if (ctx[depth] == sq) { if (c == sq) { m = from[depth--]; out[m] = fill } }
      else if (c == "\\") { if (i < n) out[++m] = substr(l, ++i, 1) }
      else if (c == "`") { if (ctx[depth] == c) depth--; else ctx[++depth] = c }
      else if (ctx[depth] == "\"") {
        if (c == "\"") { m = from[depth--]; out[m] = fill }
        else if (c == "$" && substr(l, i + 1, 1) == "(") { out[++m] = "("; i++; ctx[++depth] = "(" }
      }
      else if (c == "\"" || c == sq) { ctx[++depth] = c; from[depth] = m }
      else if (c == "(") ctx[++depth] = c
      else if (c == ")" && depth && ctx[depth] == "(") depth--
    }
    unclosed = depth
    # (In pieces: appending to one long text takes quadratic time.)
    text = ""; part = ""
    for (i = 1; i <= m; i++) {
      part = part out[i]
      if (i % 512 == 0) { text = text part; part = "" }
    }
    return text part
  }
  # The line that opens a heredoc, for fed_to_shell. When the "<<" stands inside a string
  # (`x="$(bash <<EOF)"`), what follows it is left as it is, so that the string does not end.
  function opener_view(l,   before) {
    match(l, /<<-?[ \t]*[\\\047"]?[A-Za-z_][A-Za-z0-9_-]*/)
    before = bare(substr(l, 1, RSTART - 1), "")
    return unclosed ? before substr(l, RSTART) : bare(l, "")
  }
  # The word that ends the heredoc a line opens; "" when the "<<" may be something else.
  function opener(l,   before, rest, s, q) {
    if (!match(l, /<<-?[ \t]*[\\\047"]?[A-Za-z_][A-Za-z0-9_-]*/)) return ""
    before = substr(l, 1, RSTART - 1)
    s = substr(l, RSTART, RLENGTH)
    rest = substr(l, RSTART + RLENGTH)
    before = bare(before, "_")
    if (before ~ /<$/ || before ~ /\(\(/ || before ~ /(^|[ \t;&|()])#/) return ""
    if (before !~ /\$\(/ && (odd(before, "\"") || odd(before, sq))) return ""
    dashed = (s ~ /^<<-/)
    sub(/^<<-?[ \t]*/, "", s)
    q = substr(s, 1, 1)
    if (q == "\"" || q == sq || q == "\\") s = substr(s, 2)
    if (q == "\"" || q == sq) {
      if (substr(rest, 1, 1) != q) return ""
      rest = substr(rest, 2)
    }
    if (rest !~ /^($|[ \t\r;&|()<>])/) return ""
    return s
  }
  # May the line that opens a heredoc hand its body to a shell?
  function fed_to_shell(l) {
    l = tolower(l)
    return l ~ /(^|[^a-z0-9_.-])((ba|z|da|k)?sh|ssh|source|eval)([^a-z0-9_.-]|$)/ || l ~ /\/dev\/stdin|\$[{]?shell|(^|[ \t;&|(])\.[ \t]|[|][ \t]*$/
  }
  # Every line, keeping track of heredoc bodies: the quoting around a body is put back
  # after it, so that an apostrophe inside does not reach the commands that follow.
  function read_all(   i, j, k, s, until, quote0, w0, have0) {
    until = 0; body = 0
    for (i = 1; i <= NR; i++) {
      if (i == until) { until = 0; body = 0; quote = quote0; w = w0; have = have0 }
      read_line(lines[i])
      if (until) continue
      s = opener(lines[i])
      # (Only a heredoc whose end is there.)
      if (s == "" || (dashed ? stripped_at[s] : at[s]) <= i) continue
      for (j = i + 1; j <= NR; j++) {
        k = lines[j]
        if (dashed) sub(/^\t+/, "", k)
        if (k == s) break
      }
      until = j; body = !fed_to_shell(opener_view(lines[i]))
      quote0 = quote; w0 = w; have0 = have
    }
  }
  BEGIN { sq = sprintf("%c", 39); start() }
  { lines[NR] = $0; at[$0] = NR; k = $0; sub(/^\t+/, "", k); stripped_at[k] = NR }
  END {
    read_all()
    if (quote != "") again = 1
    endword()
    if (!again) exit
    blind = 1
    start()
    read_all()
    endword()
  }'
}

# script_candidates <cmd> <cwd>
# Prints "<kind><absolute path>" for each word that runs a script, <kind> being the
# letter script_words gave it. A relative path is judged in <cwd> and in every directory
# the command changes to where it exists (as a missing file in <cwd> when nowhere).
# Returns 1 when a tool fails, 2 when there are too many directories to follow.
script_candidates() {
  local cwd=$2 found line word base target hit known cds=0
  local -a dirs=()
  found=$(printf '%s\n' "$1" | join_continuations | script_words) || return 1
  # The directories first: each against <cwd> and the ones before it.
  while IFS= read -r line; do
    [[ "$line" == D* ]] || continue
    cds=$((cds + 1))
    ((cds <= SUI_MAX_SCRIPT_CDS)) || return 2
    word=${line:1}
    if [[ "$word" == "~" || "$word" == "~/"* ]]; then
      word=$HOME${word:1}
    fi
    for base in "$cwd" ${dirs[@]+"${dirs[@]}"}; do
      target=$base/$word
      [[ "$word" != /* ]] || target=$word
      [[ -d "$target" ]] || continue
      for known in "$cwd" ${dirs[@]+"${dirs[@]}"}; do
        [[ ! "$known" -ef "$target" ]] || continue 2
      done
      dirs+=("$target")
      ((${#dirs[@]} <= SUI_MAX_SCRIPT_DIRS)) || return 2
    done
  done <<<"$found"
  while IFS= read -r line; do
    [[ "$line" == [WIwi]* ]] || continue
    word=${line:1}
    if [[ "$word" == "~/"* ]]; then
      word=$HOME/${word:2}
    fi
    if [[ "$word" == /* ]]; then
      printf '%s\n' "${line:0:1}$word"
      continue
    fi
    hit=0
    for base in "$cwd" ${dirs[@]+"${dirs[@]}"}; do
      if [[ -e "$base/$word" ]]; then
        printf '%s\n' "${line:0:1}$base/$word"
        hit=1
      fi
    done
    if ((hit == 0)); then
      printf '%s\n' "${line:0:1}$cwd/$word"
    fi
  done <<<"$found"
}

# script_signs <path> <subcommand-alternation> <simulation-flags> [run-by-a-shell]
# 0: a shell script with a line that signs and is not a whitelisted simulation. It is one
# by its suffix or `#!` line, or whatever it is when the fourth argument is 1.
# 1: a directory, or readable and not that. 2: missing, unreadable or over SUI_MAX_SCRIPT_BYTES.
# 3: a tool failed, so it cannot be told.
# The file is read line by line: as one line, words of different commands would meet.
script_signs() {
  local path=$1 subs=$2 flags=$3 ran=${4:-0} size first="" content plain lines line rc=0
  local suffix='\.(ba|z)?sh$' shebang='^#!(.*[/[:blank:]])?(ba|z)?sh([[:space:]]|$)'
  [[ ! -d "$path" ]] || return 1
  [[ -f "$path" && -r "$path" ]] || return 2
  size=$(wc -c <"$path") || return 3
  [[ "$size" =~ ^[[:blank:]]*[0-9]+[[:blank:]]*$ ]] || return 3
  ((size <= SUI_MAX_SCRIPT_BYTES)) || return 2
  if [[ $ran != 1 && ! "$path" =~ $suffix ]]; then
    IFS= read -r -n 256 first <"$path" || true
    [[ "$first" =~ $shebang ]] || return 1
  fi
  content=$(join_continuations <"$path") || return 3
  plain=$(shell_unquote <<<"$content") || return 3
  grep -qE "$(sui_tx_regex "$subs")" <<<"$plain" || rc=$?
  case $rc in
    0) ;;
    1) return 1 ;;
    *) return 3 ;;
  esac
  # (Too many `sui client` calls to read one by one: taken to sign.)
  if sui_too_large_to_read "$content" '[^[:space:]]+'; then
    return 0
  fi
  lines=$(sui_client_lines "$content" "$subs") || return 3
  [[ -n "$lines" ]] || return 3
  while IFS= read -r line; do
    plain_sui_calls_have_flag "$line" "$flags" "$subs" || return 0
  done <<<"$lines"
  sui_subcommands_literal "$content" "$subs" || return 0
  return 1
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

# All sui calls of one hook share this deadline (hooks.json allows 30 s). It counts
# from the start of the hook (this file is sourced first), so that reading a long
# command and waiting for sui stay within it together.
SUI_STARTED_AT=$SECONDS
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
  [[ -n "$SUI_DEADLINE_AT" ]] || SUI_DEADLINE_AT=$((SUI_STARTED_AT + 10#$secs))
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

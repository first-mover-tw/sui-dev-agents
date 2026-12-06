#!/usr/bin/env bash
set -euo pipefail

# PreToolUse hook (Bash): ask the user before a `sui client` command that signs or
# broadcasts a transaction with the CLI's active key, so the ordinary way of doing that is
# not taken without a person seeing it. The MCP wallet tools dry-run first and wait for
# approval.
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

# Every `sui client` subcommand that signs or broadcasts (sui 1.85.2).
TX_SUBCOMMANDS='publish|upgrade|call|ptb|transfer|transfer-sui|pay|pay-sui|pay-all-sui|send-funds|merge-coin|split-coin|party-transfer|serialized-tx|serialized-tx-kind|execute-signed-tx|execute-combined-signed-tx|test-publish|test-upgrade'
SIMULATION_FLAGS='--dry-run|--dev-inspect|--preview|--serialize-unsigned-transaction|--help|-h'

cmd=$(hook_input_field '.tool_input.command') || exit 1
[[ -n "$cmd" ]] || exit 0

sui_client_runs "$cmd" "$TX_SUBCOMMANDS" || exit 0

ask() {
  emit_pretool_ask "This sui client command signs and submits a transaction with the CLI's active key. For transfers, Move calls and publishing, the MCP wallet tools (sui_wallet_transfer, sui_wallet_call, sui_wallet_publish) dry-run first and wait for approval; with the CLI, add --dry-run to simulate. Approve only if running it directly is intended."
  exit 0
}

# The words only come together across lines (a newline inside a substitution or
# a quoted string): not something to read flags from.
lines=$(sui_client_lines "$cmd" "$TX_SUBCOMMANDS")
[[ -n "$lines" ]] || ask

while IFS= read -r line; do
  plain_sui_calls_have_flag "$line" "$SIMULATION_FLAGS" "$TX_SUBCOMMANDS" || ask
done <<<"$lines"

# Every line that is a transaction on its own is a simulation. The rest of the
# command must not spell another one across lines next to them
# (`sui client publish --dry-run` on one line, `sui client $(<newline>) call` below).
rest=$(sui_client_lines "$cmd" "$TX_SUBCOMMANDS" --rest)
if sui_client_runs "$rest" "$TX_SUBCOMMANDS"; then
  ask
fi

exit 0

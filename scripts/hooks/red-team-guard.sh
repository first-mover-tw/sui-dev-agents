#!/usr/bin/env bash
set -euo pipefail

# PreToolUse hook (Bash): before `sui client publish` / `sui client upgrade`, remind Claude
# that the package can be put through the sui-red-team skill first. Adds context only; it
# does not decide whether the command runs.

. "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

cmd=$(hook_input_field '.tool_input.command') || exit 1
[[ -n "$cmd" ]] || exit 0

hook_require_awk || exit 1

# (A reminder only: nothing to say when the command could not be read.)
if sui_client_runs "$cmd" 'publish|upgrade' && [[ -z "$SUI_CANNOT_TELL" ]]; then
  emit_context PreToolUse "Deploy operation detected (sui client publish/upgrade). If this package has not been through adversarial testing yet, consider running the sui-red-team skill before deploying."
fi

exit 0

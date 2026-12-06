#!/usr/bin/env bash
set -euo pipefail

# Stop hook: when .move files differ from HEAD, remind the user to run the tests.
# The reminder goes out as a systemMessage: plain stdout from a Stop hook is shown to
# nobody. It is a note for the person; it does not make Claude keep working.

. "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

hook_require_jq || exit 1
command -v git >/dev/null 2>&1 || exit 0

modified=$(git diff --name-only HEAD 2>/dev/null | grep '\.move$' | head -n 10) || true
[[ -n "$modified" ]] || exit 0

emit_system_message "Reminder: these .move files were modified; consider running 'sui move test':
$modified"

exit 0

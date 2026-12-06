#!/usr/bin/env bash
set -euo pipefail

# UserPromptSubmit hook: when the prompt pairs mainnet with publish/upgrade/deploy/migrate,
# print a checklist. Plain stdout from a UserPromptSubmit hook is added to Claude's context.

. "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

prompt=$(hook_input_field '.prompt') || exit 1
prompt=$(tr '\n' ' ' <<<"$prompt")

# Verb stems, so "deployed", "upgrading" and "migration" count too. English only.
if grep -qiE '\bmainnet\b.*(publish|upgrad|deploy|migrat)|(publish|upgrad|deploy|migrat)[a-z]*\b.*\bmainnet\b' <<<"$prompt"; then
  echo "MAINNET OPERATION DETECTED — Please double-check:"
  echo "  1. Contract has been audited"
  echo "  2. Gas budget is appropriate"
  echo "  3. You are using the correct package ID"
  echo "  4. Upgrade policy is set correctly"
fi

exit 0

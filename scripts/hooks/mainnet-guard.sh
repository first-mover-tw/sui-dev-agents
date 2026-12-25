#!/usr/bin/env bash
set -euo pipefail

# UserPromptSubmit hook: when the prompt pairs mainnet with publish/upgrade/deploy/migrate
# (English or Chinese), print a checklist. Plain stdout from a UserPromptSubmit hook is added to Claude's context.

. "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

prompt=$(hook_input_field '.prompt') || exit 1
prompt=$(tr '\n' ' ' <<<"$prompt")

# Verb stems, so "deployed", "upgrading" and "migration" count too. The Chinese words are
# plain alternatives, never inside [...]: lib/common.sh sets LC_ALL=C, so grep sees bytes.
network='\bmainnet\b|主網|主网'
verb='publish|upgrad|deploy|migrat|部署|發布|發佈|发布|升級|升级|遷移|迁移|上線|上线'
if grep -qiE "$network" <<<"$prompt" && grep -qiE "$verb" <<<"$prompt"; then
  echo "MAINNET OPERATION DETECTED — Please double-check:"
  echo "  1. Contract has been audited"
  echo "  2. Gas budget is appropriate"
  echo "  3. You are using the correct package ID"
  echo "  4. Upgrade policy is set correctly"
fi

exit 0

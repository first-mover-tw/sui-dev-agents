#!/usr/bin/env bash
set -euo pipefail

# Lint skills/ for stale @mysten/* SDK imports that drift across major bumps.
# Flags actual `import ... from '...'` lines; skips migration notes, comments,
# diff/bullet examples, table rows, and lines that explicitly say the API was
# removed / not supported.
#
# The `@mysten/sui/jsonRpc` pattern is stricter: sui 3.x ships that subpath only
# as a stub whose constructor throws (types are `any`, so it type-checks and then
# breaks at runtime). It is flagged on ANY line carrying the specifier — import,
# import type, export ... from, dynamic import(), single or double quotes — and
# a `// @check:skip` marker does not exempt it. Only structural doc lines (comment,
# bullet, blockquote, table row) or a deliberate marker word on the line
# (JSONRPC_NEGATIVE_CONTEXT) skip it.
#
# Usage: ./scripts/ci/check-skill-consistency.sh [--fix-suggest]
# Env:   SKILL_CONSISTENCY_ROOT overrides the repo root (scans <root>/skills and <root>/rules).

PLUGIN_ROOT="${SKILL_CONSISTENCY_ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}"
SCAN_DIRS=("$PLUGIN_ROOT/skills" "$PLUGIN_ROOT/rules")
ERRORS=0

# Pattern format: regex<TAB>reason<TAB>suggested_fix
PATTERNS=(
  "@mysten/sui/client'	sui 2.x removed this subpath	use '@mysten/sui/grpc' (SuiGrpcClient) or '@mysten/sui/graphql' (SuiGraphQLClient)"
  "\\{[^}]*\\b(ConnectButton|WalletProvider|SuiClientProvider|ConnectModal|AccountModal)\\b[^}]*\\}\\s+from\\s+'@mysten/dapp-kit-react'	dapp-kit-react 2.x moved UI components to /ui subpath	import from '@mysten/dapp-kit-react/ui'"
  "from '@mysten/sui\\.js	package renamed to @mysten/sui in 2025	use '@mysten/sui/...' subpath imports"
  "@mysten/sui/jsonRpc['\"]	sui 3.x: stub whose constructor throws	use '@mysten/sui/grpc' (SuiGrpcClient) or '@mysten/sui/graphql' (SuiGraphQLClient)"
)
JSONRPC_PATTERN_MARK="@mysten/sui/jsonRpc"

# Lines that look like import statements but are actually documentation:
#   //          — commented out
#   - import    — markdown bullet or diff removal
#   + import    — diff addition (skipped here; the stricter jsonRpc pattern does flag it)
#   > ...       — blockquote/callout
#   | ... |     — markdown table row
# Also skip if the line itself contains negative context words.
NEGATIVE_CONTEXT='removed|Removed|REMOVED|not supported|NOT supported|deprecated|Deprecated|legacy|migrate from|Old:|❌'

JSONRPC_NEGATIVE_CONTEXT='❌|removed|Removed|REMOVED|throws'

# is_doc_line <line> [word-regex]  (word-regex defaults to NEGATIVE_CONTEXT)
is_doc_line() {
  local line="$1"
  local words="${2:-$NEGATIVE_CONTEXT}"
  # Strip leading whitespace
  local trimmed="${line#"${line%%[![:space:]]*}"}"
  if [[ "$words" == "$JSONRPC_NEGATIVE_CONTEXT" ]]; then
    # jsonRpc pattern: only comment, bullet, blockquote, table row ('+ ' and '*' are NOT exempt)
    case "$trimmed" in
      //*|'- '*|'>'*|'|'*) return 0 ;;
    esac
  else
    case "$trimmed" in
      //*|'- '*|'+ '*|'>'*|'|'*|'*'*) return 0 ;;
    esac
  fi
  if echo "$line" | grep -qE "$words"; then
    return 0
  fi
  return 1
}

echo "=== Checking skill SDK import consistency ==="
echo ""

for entry in "${PATTERNS[@]}"; do
  IFS=$'\t' read -r pattern reason fix <<<"$entry"

  # Find candidate lines (grep -E for extended regex)
  while IFS= read -r match; do
    [[ -z "$match" ]] && continue
    file="${match%%:*}"
    rest="${match#*:}"
    lineno="${rest%%:*}"
    content="${rest#*:}"

    if [[ "$pattern" == "$JSONRPC_PATTERN_MARK"* ]]; then
      # Strict mode: no `import` keyword requirement (see header).
      if is_doc_line "$content" "$JSONRPC_NEGATIVE_CONTEXT"; then
        continue
      fi
    else
      if is_doc_line "$content"; then
        continue
      fi

      # Only flag lines that contain an actual `import` keyword or `from '...'`
      # at non-comment position
      if ! echo "$content" | grep -qE "(^|[^/])import[[:space:]]|require\\(['\"]@mysten"; then
        # Allow `from '@mysten/...'` standalone too (re-export)
        if ! echo "$content" | grep -qE "^[[:space:]]*from[[:space:]]+'@mysten"; then
          continue
        fi
      fi
    fi

    if [[ $ERRORS -eq 0 ]]; then
      echo "STALE SDK IMPORTS FOUND:"
      echo ""
    fi
    echo "  $file:$lineno"
    echo "    $(echo "$content" | sed 's/^[[:space:]]*//')"
    echo "    └─ $reason"
    echo "    └─ fix: $fix"
    echo ""
    ERRORS=$((ERRORS + 1))
  done < <(grep -rnE "$pattern" "${SCAN_DIRS[@]}" 2>/dev/null || true)
done

if [[ $ERRORS -eq 0 ]]; then
  echo "OK — no stale @mysten/* imports detected."
  exit 0
else
  echo "FAILED: $ERRORS stale import(s) found."
  echo ""
  echo "If a hit is intentional (e.g. demonstrating an old API), rewrite the line"
  echo "as a comment, table row, blockquote, or include 'removed' / 'deprecated'"
  echo "in the same line so the linter knows it's documentation."
  echo "For @mysten/sui/jsonRpc only ❌ / removed / throws on the line (or a comment/bullet/"
  echo "quote/table line) counts; // @check:skip does not."
  exit 1
fi

#!/usr/bin/env bash
set -euo pipefail

# PostToolUse hook (Edit|Write): after a .move file is edited, build the package it belongs
# to (the nearest directory above it with a Move.toml) and, if the build fails, hand the
# last 30 lines of compiler output to Claude. A successful build says nothing. Does nothing
# when the file is not inside a package or the sui CLI is not installed.
#
# Builds with --test: a plain `sui move build` does not compile tests/ or #[test_only]
# code, so an error in a test file would pass unnoticed (checked on sui 1.85.2).
# Like any build, this writes build/ and may update Move.lock in the package.
#
# Skipped when the sui client has never been configured: sui would answer its own "create
# a config?" prompt with yes on our closed stdin, generate a wallet, and print the recovery
# phrase into the output this hook hands to Claude.

. "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

f=$(hook_input_field '.tool_input.file_path') || exit 1
[[ "$f" == *.move ]] || exit 0
command -v sui >/dev/null 2>&1 || exit 0
[[ -f "${SUI_CONFIG_DIR:-$HOME/.sui/sui_config}/client.yaml" ]] || exit 0

dir=$(dirname "$f")
while [[ ! -f "$dir/Move.toml" ]]; do
  parent=$(dirname "$dir")
  [[ "$parent" != "$dir" ]] || exit 0
  dir=$parent
done

if ! output=$(sui move build --test --path "$dir" </dev/null 2>&1); then
  # Drop ANSI colour codes; the compiler emits them even when not on a terminal.
  output=$(sed -E $'s/\033\\[[0-9;]*m//g' <<<"$output")
  emit_context PostToolUse "sui move build --test failed for $dir after editing $f:
$(tail -n 30 <<<"$output")"
fi

exit 0

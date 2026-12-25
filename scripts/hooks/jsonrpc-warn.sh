#!/usr/bin/env bash
set -euo pipefail

# PostToolUse hook (Edit|Write): after a TypeScript or JavaScript file is edited, tell
# Claude if it contains raw JSON-RPC calls or the SDK's removed JSON-RPC client, with the
# matching lines.
#
# JSON-RPC method names are camelCase after the prefix (sui_getObject, suix_getBalance,
# sui_executeTransactionBlock). The pattern requires that capital so snake_case names
# such as this plugin's MCP tools (sui_get_object) do not match.

. "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

f=$(hook_input_field '.tool_input.file_path') || exit 1
case "$f" in
  *.ts | *.tsx | *.mts | *.cts | *.js | *.jsx | *.mjs | *.cjs) ;;
  *) exit 0 ;;
esac
[[ -f "$f" ]] || exit 0

hits=$(grep -m 10 -nE 'jsonrpc.*2\.0|@mysten/sui/jsonRpc|SuiJsonRpcClient|(^|[^[:alnum:]_])suix?_[a-z]+[A-Z]' "$f" | cut -c1-200) || true
if [[ -n "$hits" ]]; then
  emit_context PostToolUse "JSON-RPC usage detected in $f. JSON-RPC has been removed: public fullnodes stopped serving it on 2026-07-31 and @mysten/sui 3.x has no working JSON-RPC client. Use SuiGrpcClient (@mysten/sui/grpc) or SuiGraphQLClient (@mysten/sui/graphql) instead. Matching lines:
$hits"
fi

exit 0

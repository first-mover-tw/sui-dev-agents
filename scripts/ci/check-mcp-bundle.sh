#!/usr/bin/env bash
# The MCP server ships as a committed bundle (mcp-server/bundle/), because a
# plugin install copies the repository and runs nothing. This checks that the
# committed bundle is exactly what the committed source builds to:
#
#   1. npm ci            dependencies at the versions in package-lock.json
#   2. tsc --noEmit      the source type-checks
#   3. bundle --check    rebuild in memory and compare bytes with bundle/
#
# It fails when the code in src/ or a dependency changed without a rebuild,
# when a file in bundle/ was edited by hand or is missing, and when bundle/
# holds a file the build does not produce. (A change to comments only does
# not alter the bundle, so it passes.)
#
# MCP_SERVER_DIR points it at a copy (used to check that it does fail).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "${MCP_SERVER_DIR:-$ROOT/mcp-server}"

npm ci --no-audit --no-fund --loglevel=error
npx --no-install tsc --noEmit
node scripts/bundle.mjs --check

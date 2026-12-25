#!/bin/bash
# Fast mode quality check

echo "🚀 Fast Mode Quality Check"
echo ""

# Without a config, sui would create a wallet here and print its recovery phrase
# (Enter or an empty stdin counts as yes). Answer no and stop instead.
if ! echo n 2>/dev/null | sui client active-address > /dev/null 2>&1; then
    echo "❌ Could not read a Sui wallet config. Run 'sui client' yourself in a private" >&2
    echo "   terminal: it reports what is wrong, or offers to create one." >&2
    exit 1
fi

# Check 1: Compilation
echo "1️⃣ Checking compilation..."
# pipefail: without it the test sees tee's exit status, and a failed build passes.
set -o pipefail
if ! sui move build 2>&1 | tee build.log; then
    echo "❌ Compilation failed"
    exit 1
fi
echo "✅ Compilation successful"
echo ""

# Check 2: Basic linter
echo "2️⃣ Running linter..."
if ! sui move lint 2>&1; then
    echo "⚠️  Linter warnings (non-blocking)"
fi
echo ""

echo "✅ Fast mode checks passed!"
echo "⏱️  Time: ~5 seconds"

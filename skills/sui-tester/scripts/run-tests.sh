#!/bin/bash
echo "🧪 Running test suite..."

# Without a config, sui would create a wallet here and print its recovery phrase
# (Enter or an empty stdin counts as yes). Answer no and stop instead.
if ! echo n 2>/dev/null | sui client active-address > /dev/null 2>&1; then
    echo "❌ Could not read a Sui wallet config. Run 'sui client' yourself in a private" >&2
    echo "   terminal: it reports what is wrong, or offers to create one." >&2
    exit 1
fi

echo "1️⃣ Unit tests..."
sui move test

echo "2️⃣ Coverage..."
sui move test --coverage
sui move coverage summary

echo "✅ Tests complete"

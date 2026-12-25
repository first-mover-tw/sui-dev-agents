#!/bin/bash
# Compare the protocol version of a Sui network with the one README.md declares.
#
# usage: protocol-version-check.sh [mainnet|testnet|devnet]
#        (default: `sui client active-env`)
# exit:  0 chain matches, or is newer (warning)
#        1 chain is older
#        2 could not determine

set -e

die() {
    echo "❌ ERROR: $1" >&2
    exit 2
}

echo "=== Sui Protocol Version Check ==="
echo ""

if [ $# -gt 0 ]; then
    NETWORK="$1"
else
    command -v sui > /dev/null 2>&1 ||
        die "sui CLI not found; pass a network: mainnet|testnet|devnet"
    # Without a client config sui asks whether to create one, and takes EOF as
    # yes: it writes a keystore and prints its recovery phrase. Answer no. A
    # here-string rather than a pipe: no SIGPIPE if sui never reads it.
    NETWORK=$(sui client active-env 2> /dev/null <<< n) ||
        die "'sui client active-env' failed; pass a network: mainnet|testnet|devnet"
fi

# Only these fixed URLs are ever requested; the name is never built into one.
case "$NETWORK" in
    mainnet) URL="https://graphql.mainnet.sui.io/graphql" ;;
    testnet) URL="https://graphql.testnet.sui.io/graphql" ;;
    devnet) URL="https://graphql.devnet.sui.io/graphql" ;;
    *)
        # NETWORK may be whatever sui printed; repeat only a plain short name
        [[ "$NETWORK" =~ ^[A-Za-z0-9._-]{1,32}$ ]] ||
            die "unrecognised output; expected mainnet|testnet|devnet"
        die "unknown environment '$NETWORK'; expected mainnet|testnet|devnet"
        ;;
esac

# The expected version is the `Protocol N` on line 3 of the repo README.
# PROTOCOL_CHECK_README is for the tests.
README="${PROTOCOL_CHECK_README:-$(dirname "${BASH_SOURCE[0]}")/../README.md}"
EXPECTED=$(sed -n '3p' "$README" 2> /dev/null | grep -oE 'Protocol [0-9]+' | head -n 1 | sed 's/^Protocol //')
[ -n "$EXPECTED" ] || die "no 'Protocol <number>' on line 3 of $README"

echo "Network: $NETWORK ($URL)"

REPLY=$(curl -sS --max-time 15 \
    -H "Content-Type: application/json" \
    -d '{"query":"{ protocolConfigs { protocolVersion } }"}' \
    "$URL") || die "request to $URL failed"

CURRENT=$(printf '%s' "$REPLY" | grep -oE '"protocolVersion":[0-9]+[},]' | head -n 1 | sed 's/[^0-9]//g')
# more than 9 digits is not a version, and 2^63 and up would break the comparison
[ -n "$CURRENT" ] && [ ${#CURRENT} -le 9 ] || die "no protocol version in the reply from $URL"

echo "Current Protocol Version: $CURRENT"
echo "Expected Protocol Version: $EXPECTED"
if command -v sui > /dev/null 2>&1; then
    echo "Sui CLI Version: $(sui --version 2> /dev/null | head -n 1)"
fi
echo ""

if [ "$CURRENT" -eq "$EXPECTED" ]; then
    echo "✓ Protocol version matches the expected version ($EXPECTED)"
elif [ "$CURRENT" -gt "$EXPECTED" ]; then
    echo "⚠️  WARNING: Protocol version ($CURRENT) is NEWER than expected ($EXPECTED)"
    echo "  Skills and agents may not cover the latest features; check for a plugin update."
else
    echo "❌ ERROR: Protocol version ($CURRENT) is OLDER than expected ($EXPECTED)"
    echo "  $NETWORK has not reached the protocol this plugin targets."
    echo "  Update the CLI for it: suiup install sui@$NETWORK"
    exit 1
fi

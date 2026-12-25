#!/bin/bash
echo "📦 Deploying to devnet..."
# Without a config, sui would create a wallet here and print its recovery phrase
# (Enter or an empty stdin counts as yes). Answer no and stop instead.
if ! echo n 2>/dev/null | sui client active-address > /dev/null 2>&1; then
    echo "❌ Could not read a Sui wallet config. Run 'sui client' yourself in a private" >&2
    echo "   terminal: it reports what is wrong, or offers to create one." >&2
    exit 1
fi

# `sui client publish` goes to whatever environment is active, mainnet included.
ACTIVE_ENV=$(echo n 2>/dev/null | sui client active-env 2>/dev/null)
if [ "$ACTIVE_ENV" != "devnet" ]; then
    echo "❌ The active environment is '$ACTIVE_ENV', not 'devnet'. Nothing was published." >&2
    echo "   Switch first: sui client switch --env devnet" >&2
    echo "   If there is no such environment yet, add it before that:" >&2
    echo "   sui client new-env --alias devnet --rpc https://fullnode.devnet.sui.io:443" >&2
    exit 1
fi

# That name is only an alias for a URL, so ask the node which chain it serves. Devnet gets a
# new chain id at every reset, so refuse mainnet (35834a8a) and testnet (4c78adac) instead.
CHAIN=$(echo n 2>/dev/null | sui client chain-identifier 2>/dev/null)
case "$CHAIN" in
    "" | *35834a8a* | *4c78adac*)
        echo "❌ The 'devnet' environment does not answer as Sui devnet (got chain" >&2
        echo "   '${CHAIN:-no answer}'). Nothing was published. Check its URL: sui client envs" >&2
        exit 1
        ;;
esac

sui client publish --gas-budget 2000000000

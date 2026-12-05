#!/bin/bash
echo "🧪 Deploying to testnet..."
sui client publish --gas-budget 2000000000 --verify-dependencies

---
name: wallet-status
description: Show the agent wallet address, network and SUI balance
---

# wallet-status

Show the current agent wallet status.

## Instructions

1. Call the `sui_wallet_status` MCP tool
2. Display the result in a clear format:
   - Active address
   - Network (CLI env + MCP network)
   - SUI balance
3. If wallet is not configured, ask the user to run `sui client` in their own terminal. Do not run it for them: it creates a wallet and prints the recovery phrase into this conversation

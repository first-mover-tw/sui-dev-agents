# Sui Bridge (native Sui ↔ Ethereum bridge)

> Part of the **sui-docs-query** skill. Sources: the `bridge` package and the Solidity contracts at `mainnet-v1.86.1`, [docs.sui.io](https://docs.sui.io/onchain-finance/fungible-tokens/sui-bridging), and the live state of both chains read on **2027-01-02**. A committee vote can change limits, prices and the token list: give the date with the figure, and re-read the chain when it matters.

Run by the Sui validators as a bridge committee. User interface: bridge.sui.io. Other bridges (Wormhole, Circle CCTP, …) are separate systems with their own assets and rules.

## Assets

| On Ethereum | Coin type on Sui | Bridge token id | Decimals on the bridge | Price used for limits |
|---|---|---|---|---|
| ETH and WETH | `0xd0e89b2af5e4910726fbcd8b8dd37bb79b29e5f83f7491bca830e94f7f226d29::eth::ETH` | 2 | 8 | $3,300 |
| WBTC | `0xaafb102dd0902f5055cadecd687fb5b71ca82ef0e0285d90afde828ec58ca96b::btc::BTC` | 1 | 8 | $101,000 |
| LBTC | `0xc6d1cb347faf61fb743d09cf91be7280960052374a3e894342ce947b2de3e56f::wlbtc::WLBTC` | 6 | 8 | $90,000 |
| USDT | `0x375f70cf2ae4c00bf37117d0c85a2c71545e6ee05c4a5c7d282cd66a4504b068::usdt::USDT` | 4 | 6 | $1 |

So five assets on the Ethereum side: WBTC, LBTC, ETH, WETH, USDT. **SUI and USDC are not bridged here.** The Solidity library declares ids for both (`BridgeUtils.sol:66-70`), but neither has a token registered.

The prices are fixed numbers set by the committee, not a market feed.

## IDs

| What | Value |
|---|---|
| Package on Sui | `0xb` |
| Bridge object on Sui (shared) | `0x9` |
| Bridge contract on Ethereum (proxy) | `0xda3bD1fE1973470312db04551B65f401Bc8a92fD` |
| Chain ids inside the bridge | Sui mainnet `0`, testnet `1`; Ethereum mainnet `10`, Sepolia `11` |

## Limits

| Direction | Limit per rolling 24 hours | Where it is enforced |
|---|---|---|
| Ethereum → Sui | $25,000,000 | On Sui, when the transfer is claimed |
| Sui → Ethereum | $20,000,000 | On Ethereum, when the tokens are released |

- Each limit is **global for its direction**: the USD value of all transfers by all users across all tokens. It is not per user, per transfer or per token.
- A transfer over the limit is not lost. It stays approved and can be claimed when the window has room.
- On Sui the limiter is skipped for a version-2 transfer message more than 48 hours after the deposit (`bridge.move:545-555`). The Solidity source has the same kind of rule (`SuiBridgeV2.sol:214-226`); whether the deployed Ethereum contract runs that version was not checked.
- **There is no minimum transfer** set as policy. The smallest amount that can be represented is one unit at the bridge's decimals: 0.00000001 for ETH, WETH, WBTC and LBTC, 0.000001 for USDT. A deposit on Ethereum that rounds to zero reverts.

Read the current values: the Ethereum → Sui limit is in `BridgeInner.limiter.transfer_limits` (USD with 8 decimals, route `10 → 0`), a dynamic field under the `inner` UID of object `0x9`; the other direction is `chainLimits(0)` on the contract that `limiter()` returns on the Ethereum bridge.

## A transfer, step by step

```
Ethereum → Sui                              Sui → Ethereum
1 deposit on Ethereum                       1 send_token / send_token_v2 on Sui
2 wait: deposit block is FINALIZED          2 wait: Sui transaction finality
3 committee signs (≥ 3334 / 10000 stake)    3 committee signs (≥ 3334 / 10000 stake)
4 approve_token_transfer on Sui             4 submit the signatures on Ethereum
5 claim: limiter check, tokens minted       5 limiter check, tokens released from the vault
```

**The transfer is complete only when the destination chain confirms step 5.** A successful source transaction means the deposit happened, nothing more: the transfer can still wait for finality, for signatures, for the limiter, or for an unpause. Do not credit a user before the destination transaction is confirmed.

On Sui, `claim_token<T>` can be called only by the recipient and aborts when the limit is hit (`ETokenAlreadyClaimedOrHitLimit`). `claim_and_transfer_token<T>` can be called by anyone, always pays the recipient, and **returns without an error when the limit is hit**, so a successful transaction is not proof of a claim. Check for the `TokenTransferClaimed` event.

## Governance

Voting power is counted out of 10,000 (`message.move:622-647`):

| Action | Voting power needed |
|---|---|
| Approve a token transfer | 3334 |
| Pause in an emergency | 450 |
| Unpause | 5001 |
| Change a limit, change a price, add a token, block a committee member | 5001 |

An integration has to handle a paused bridge: on Sui the send, approve and claim calls abort with `EBridgeUnavailable`.

Audited by OtterSec and Zellic (per docs.sui.io). Official counterpart: `MystenLabs/skills@e0b80b8d` `sui-bridge/`.

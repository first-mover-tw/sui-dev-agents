# DeepBook V3 from Move

> Part of the **sui-deepbook** skill. Read this when a Move package calls DeepBook: orders, swaps, flash loans, delegated trading. Signatures from `MystenLabs/deepbookv3` at `v9.0.0`. The dependency line (`deepbook = { r.mvr = "@deepbook/core" }`) is explained in SKILL.md.

## Type parameter order

Every pool function is generic over `<BaseAsset, QuoteAsset>`, in the order the pool was created with. `Pool<SUI, USDC>` and `Pool<USDC, SUI>` are different types. Swapping them is a compile error inside one module, and a type mismatch at run time when a PTB or the SDK passes the type arguments. Read the order from the pool object's type, do not guess it from the pair's name.

## Placing orders

```move
public fun place_limit_order<BaseAsset, QuoteAsset>(
    self: &mut Pool<BaseAsset, QuoteAsset>,
    balance_manager: &mut BalanceManager,
    trade_proof: &TradeProof,
    client_order_id: u64,
    order_type: u8,
    self_matching_option: u8,
    price: u64,
    quantity: u64,
    is_bid: bool,
    pay_with_deep: bool,
    expire_timestamp: u64,
    clock: &Clock,
    ctx: &TxContext,
): OrderInfo
```

`place_market_order` is the same without `order_type`, `price` and `expire_timestamp`.

| `order_type` | Constant | Meaning |
|---|---|---|
| `0` | `no_restriction()` | Fill what crosses, rest the remainder |
| `1` | `immediate_or_cancel()` | Fill what crosses, cancel the remainder |
| `2` | `fill_or_kill()` | Fill completely or abort |
| `3` | `post_only()` | Rest only; aborts if it would cross |

| `self_matching_option` | Constant |
|---|---|
| `0` | `self_matching_allowed()` |
| `1` | `cancel_taker()` |
| `2` | `cancel_maker()` |

The functions are in `deepbook::constants`; prefer them to the bare numbers.

`price` must be a multiple of the pool's tick size (`EOrderInvalidPrice`); `quantity` must be at least the minimum size (`EOrderBelowMinimumSize`) and a multiple of the lot size (`EOrderInvalidLotSize`). Read them with `pool::pool_book_params(pool)`, which returns `(tick_size, lot_size, min_size)`.

## Authorization

Every order and cancel needs a `TradeProof`, made in the same transaction:

- `balance_manager.generate_proof_as_owner(ctx)` works only when the sender is the owner.
- `balance_manager.generate_proof_as_trader(&trade_cap, ctx)` is for a delegate holding a `TradeCap`.

A `TradeCap` can trade but not deposit or withdraw; `DepositCap` and `WithdrawCap` each do only the one thing. All three count toward one limit of **1,000 capabilities per `BalanceManager`**. The owner revokes one by ID with `revoke_trade_cap(&mut bm, &cap_id, ctx)`, without needing the object back.

## Swaps without a BalanceManager

```move
public fun swap_exact_base_for_quote<BaseAsset, QuoteAsset>(
    self: &mut Pool<BaseAsset, QuoteAsset>,
    base_in: Coin<BaseAsset>,
    deep_in: Coin<DEEP>,
    min_quote_out: u64,
    clock: &Clock,
    ctx: &mut TxContext,
): (Coin<BaseAsset>, Coin<QuoteAsset>, Coin<DEEP>)
```

`swap_exact_quote_for_base` mirrors it.

**Simulate first** with `pool.get_quantity_out(base_quantity, quote_quantity, clock)`, which returns `(base_out, quote_out, deep_required)`. Exactly one of the two quantities must be non-zero. It assumes the fee is paid in DEEP; `get_quantity_out_input_fee` is the version for a zero-value `deep_in`. Derive `min_quote_out` from the result.

Three things to handle:

- **All three returned coins.** `Coin` has no `drop`, so an unused one fails the transaction. Transfer, merge or `destroy_zero` each of them, in a PTB too.
- **A zero-value `deep_in`** pays the fee from the input coin at 1.25x the rate.
- **Too small an input swaps nothing.** After rounding down to the lot size, a quantity under the pool's minimum returns the input coins untouched, before `min_out` is checked (`pool.move:442-445`). Check the output amount yourself.

## Flash loans

```move
let (coin, loan) = pool.borrow_flashloan_base(amount, ctx);
// … use `coin` somewhere else …
pool.return_flashloan_base(coin, loan);
```

`borrow_flashloan_quote` / `return_flashloan_quote` do the same for the quote asset. From `vault.move`:

- `FlashLoan` is a hot potato: it has no abilities, so the same transaction must pass it to the matching `return_*` function or the transaction fails.
- **The most you can borrow is what the pool's vault holds of that asset now** (`ENotEnoughBaseForLoan`, `ENotEnoughQuoteForLoan`). There is no fee.
- Return **exactly** the borrowed amount (`EIncorrectQuantityReturned` fires for too much as well as too little), in the same asset (`EIncorrectTypeReturned`), to the same pool (`EIncorrectLoanPool`). Split the profit off first.
- **Do not trade in the pool you borrowed from before repaying.** The loan came out of the vault that settles trades, so a fill that owes you that asset can abort for lack of balance. Use another pool or venue for the trade.

From TypeScript: `dbClient.flashLoans.borrowBaseAsset(poolKey, amount)` and `returnBaseAsset(poolKey, amount, coin, loan)`; `returnBaseAsset` splits the amount off and returns the rest as a coin, which you must then use.

## Common mistakes

1. Base and quote types swapped.
2. A flash loan not returned, returned with the profit still inside, or traded in the pool it came from.
3. `generate_proof_as_owner` called by a delegate, or a missing `ctx` on `generate_proof_as_trader`.
4. A price or quantity off the tick, lot or minimum size. Move takes **scaled** units; only the SDK takes human ones.
5. Returned coins ignored after a swap.
6. Calling a stub: `new_with_owner`, `new_with_custom_owner_and_caps`, `new_with_custom_owner_caps` and `register_manager` in `balance_manager` only `abort 1337`. Use `new_with_custom_owner`, or `new_with_custom_owner_caps_v2` if your app's witness type has been authorized in the DeepBook `Registry` by its admin.
7. A new `BalanceManager` on every run or for every pool. Create one, store its ID, use it for all pools.

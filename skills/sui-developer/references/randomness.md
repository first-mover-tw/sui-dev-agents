# On-chain randomness (`sui::random`)

> Part of the **sui-developer** skill. Checked against `mainnet-v1.86.1` source and a build with `sui` 1.86.1 (2027-01-02).

## The rules

1. Take `r: &Random` — the shared object at `0x8` — in a **private `entry`** function, never a `public` one.
2. Create the generator inside that function: `let mut g = r.new_generator(ctx);`. Never accept a `RandomGenerator` from outside the package; passing it on to a private or `public(package)` helper is fine.
3. Make the unfavorable path cost no more gas than the favorable one (see "Gas" below).
4. In a PTB, only `TransferObjects` and `MergeCoins` may come after the command that uses `Random`. Anything else is rejected with `PostRandomCommandRestrictions` (`sui-types/src/transaction.rs:1774-1799`).

From TypeScript: `tx.moveCall({ target, arguments: [tx.object.random()] })`.

## "The compiler rejects my `public` function" — it does not

A `public` function that takes `Random` or `RandomGenerator` **compiles**. It raises the lint `public_random` (`warning[WSL05007]: risky use of 'sui::random'`), which covers both types, by value or by reference. The build succeeds and the package can be published, so nothing stops you from shipping the hole. Two consequences:

- Do not tell a user the code "won't compile". If their build really failed, the cause is elsewhere (or their `Move.toml` sets this lint to `deny`).
- Treat the warning as a blocker anyway. Change `public fun` to `entry fun`; do not silence it with `#[allow(lint(public_random))]`.

`public entry` is still `public`: the lint fires and the attack works.

## Attacks

| Attack | How it works | Defense |
|---|---|---|
| Abort filtering | Another module calls your `public` function, looks at the result and aborts unless it won. The attacker pays gas for the losses and keeps the wins. | Private `entry`: other modules cannot call it |
| PTB chaining | A later command in the same PTB inspects the result and aborts | Enforced by the protocol (rule 4) |
| Generator state leak | Whoever holds a `RandomGenerator` can read its state with `bcs::to_bytes(&g)` and compute every later output | Create it in the function; no `public` function takes or returns one |
| Gas-budget abort | If losing costs more gas than winning, the caller sets a budget that only the winning path fits. Losing draws run out of gas and revert. | Losing path costs the same or less, compute and storage both |

## Two steps: draw now, act later

One transaction is enough when every outcome does the same work, for example writing a number to an object. Split it in two when outcomes lead to different work: rarity tiers, a lottery payout, an airdrop with a few valuable prizes. Transaction 1 draws and stores the raw value, with no branch on it, so there is no cheaper outcome to filter for. Transaction 2 reads the stored value and branches. It can be `public` because it uses no randomness: the result is already fixed, and aborting changes nothing.

```move
module airdrop::rarity;

use sui::random::Random;

/// The right to draw once. Consumed by `commit`, so nobody can draw again.
public struct ClaimPass has key { id: UID }

/// The committed draw. No `store`: it stays with the address that drew it.
public struct Ticket has key { id: UID, value: u8 }

public struct Prize has key, store { id: UID, tier: u8 }

const GOLD: u8 = 2;
const SILVER: u8 = 1;
const BRONZE: u8 = 0;

/// Transaction 1. Private `entry`, no branch on `value`.
entry fun commit(pass: ClaimPass, r: &Random, ctx: &mut TxContext) {
    let ClaimPass { id } = pass;
    id.delete();
    let mut generator = r.new_generator(ctx);
    let value = generator.generate_u8_in_range(0, 99);
    transfer::transfer(Ticket { id: object::new(ctx), value }, ctx.sender());
}

/// Transaction 2. `public` is safe: the value was fixed in transaction 1.
public fun reveal(ticket: Ticket, ctx: &mut TxContext): Prize {
    let Ticket { id, value } = ticket;
    id.delete();
    let tier = if (value < 5) GOLD else if (value < 30) SILVER else BRONZE;
    Prize { id: object::new(ctx), tier }
}
```

What this does and does not give you:

- The pass (or the payment) **must** be consumed in transaction 1. If it is taken in `reveal`, users redraw until they like the ticket.
- `value` is not secret. Anyone can read the ticket on chain after transaction 1; "committed" means it can no longer change. A user may also never reveal a bad ticket, so no other user's progress should wait on a reveal.
- This is not the hash-based commit-reveal used for sealed bids, where the *user* hides an input.

## Gas

If you keep a single transaction, make the favorable path cost at least as much as the unfavorable one: create an object of the same size on both paths, or only record the result and let the winner claim it in a second call. Measure both paths (`sui move test -s`, then a dry run) after each change to the function and on each network you publish to.

## API

`r.new_generator(ctx)` → `RandomGenerator`, then on the generator: `generate_bytes(n)`, `generate_u8` / `u16` / `u32` / `u64` / `u128` / `u256`, `generate_bool`, `generate_u8_in_range(min, max)` (also `u16` … `u128`; **both ends are inclusive**), `shuffle(&mut vector)`.

In tests use `random::create_for_testing` and `update_randomness_state_for_testing`, or call a `public(package)` helper with `random::new_generator_for_testing()` / `new_generator_from_seed_for_testing(seed)`.

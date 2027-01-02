# Capabilities: who holds them, how to revoke them, how to rotate them

> Part of the **sui-security-guard** skill. Use it when designing or auditing `AdminCap`-style access, when choosing between a capability and an address list, and when a capability has leaked.

**Decide how a capability is revoked before the first publish.** If nothing in the package can invalidate a leaked capability, it stays valid. Publishing an upgrade that adds a check is not enough on its own: the old package version remains callable, and the thief calls that one. An upgrade helps only if the shared objects already carry a version that the old code checks (`PAT-VM-1`).

## Capability or address list

Default to a capability object. It can be held by a multisig, a custody service or another contract. A `ctx.sender()` check ties the function to one signer.

An address list is reasonable when one admin action must add and remove many parties. Then:

- keep the list in one well-defined object, and let only a privileged function change it;
- emit an event on every change;
- check the list inside every function it protects.

With either one, **sharing an object restricts nothing**: anyone can pass a shared object to any `public` or `entry` function. The check inside the function is the only barrier, so look for it in every function that takes `&mut` of a shared object.

## Three ways to revoke

| Mechanism | How it works | Needs the holder's cooperation? | Cost |
|---|---|---|---|
| Registry of valid capability IDs | A shared object lists the valid IDs; each privileged function checks `object::id(cap)` against it; revoking removes the ID | No | One lookup per call; revokes one capability at a time |
| Version or epoch field | The capability stores the version it was issued at; functions reject any other version; bumping invalidates **all** earlier ones | No | One comparison; every honest holder needs a new capability |
| Destruction function | The holder passes the capability by value and it is deleted | **Yes** | Free, and useless against a thief; use it to retire a capability you still hold |

For a leaked capability only the first two work. Use the registry when several parties hold capabilities, the version when there are one or two.

## Example: registry, rotation, events

The authority that revokes has to be different from the one being revoked, and stored elsewhere. If an `AdminCap` could revoke other `AdminCap`s, a thief would revoke yours first. Here `RootCap` sits in cold multisig custody and is used only to issue and revoke; `AdminCap` does the daily work.

**`RootCap` is still full authority**: whoever holds it can issue themselves an `AdminCap` and withdraw. Nothing here can revoke it, because every chain of authority ends somewhere. What this design buys is that the key used every day is replaceable and the irreplaceable one is almost never online. Hold the root in a multisig, so that one stolen key is not enough.

```move
module treasury::vault;

use sui::balance::Balance;
use sui::coin::Coin;
use sui::event;
use sui::sui::SUI;
use sui::vec_set::{Self, VecSet};

#[error]
const ENotAuthorized: vector<u8> = b"This AdminCap is not valid for this vault";
#[error]
const EWrongRoot: vector<u8> = b"This RootCap belongs to another vault";

/// Shared. `valid_caps` holds the IDs of the AdminCaps that work.
public struct Vault has key {
    id: UID,
    balance: Balance<SUI>,
    valid_caps: VecSet<ID>,
}

/// Cold custody (multisig). Issues and revokes AdminCaps, so it is full authority.
public struct RootCap has key, store { id: UID, vault_id: ID }

/// Daily operations.
public struct AdminCap has key, store { id: UID }

public struct CapIssued has copy, drop { vault_id: ID, cap_id: ID }
public struct CapRevoked has copy, drop { vault_id: ID, cap_id: ID }
public struct Withdrawn has copy, drop { vault_id: ID, cap_id: ID, amount: u64 }

public fun withdraw(vault: &mut Vault, cap: &AdminCap, amount: u64, ctx: &mut TxContext): Coin<SUI> {
    let cap_id = object::id(cap);
    assert!(vault.valid_caps.contains(&cap_id), ENotAuthorized);
    event::emit(Withdrawn { vault_id: object::id(vault), cap_id, amount });
    vault.balance.split(amount).into_coin(ctx)
}

/// Anyone can deposit.
public fun deposit(vault: &mut Vault, coin: Coin<SUI>) {
    vault.balance.join(coin.into_balance());
}

public fun issue(vault: &mut Vault, root: &RootCap, ctx: &mut TxContext): AdminCap {
    assert!(root.vault_id == object::id(vault), EWrongRoot);
    let cap = AdminCap { id: object::new(ctx) };
    let cap_id = object::id(&cap);
    vault.valid_caps.insert(cap_id);
    event::emit(CapIssued { vault_id: object::id(vault), cap_id });
    cap
}

/// Takes the ID, not the capability: works while a thief holds the object.
public fun revoke(vault: &mut Vault, root: &RootCap, cap_id: ID) {
    assert!(root.vault_id == object::id(vault), EWrongRoot);
    vault.valid_caps.remove(&cap_id);
    event::emit(CapRevoked { vault_id: object::id(vault), cap_id });
}

/// Retires a capability you still hold. Not a defense against theft.
public fun destroy(vault: &mut Vault, cap: AdminCap) {
    let AdminCap { id } = cap;
    let cap_id = id.to_inner();
    if (vault.valid_caps.contains(&cap_id)) vault.valid_caps.remove(&cap_id);
    id.delete();
    event::emit(CapRevoked { vault_id: object::id(vault), cap_id });
}

fun init(ctx: &mut TxContext) {
    let vault = Vault {
        id: object::new(ctx),
        balance: sui::balance::zero(),
        valid_caps: vec_set::empty(),
    };
    transfer::transfer(RootCap { id: object::new(ctx), vault_id: object::id(&vault) }, ctx.sender());
    transfer::share_object(vault);
}
```

A capability that is *not* looked up in a registry must carry the ID of the object it governs and assert it, as `RootCap` does here. Otherwise the capability of one vault opens every vault.

## Rotation

Write this down and rehearse it on testnet **before publishing**, because it cannot be added afterwards:

1. Issue the replacement to its new custody address.
2. Prove that it works with a harmless privileged call.
3. Revoke the old ID (or bump the version).
4. Check that the old capability now aborts, and that the event reached your monitoring.

If the old capability has **leaked**, revoke first and issue second: a gap in operations costs less than the time a thief has.

## Custody

- `RootCap`, `UpgradeCap` and `TreasuryCap` go to a multisig or hardware-backed address, never a single hot wallet. Whoever holds `UpgradeCap` can publish new behavior, so it ranks with the root.
- Use different keys for deploying, administering and operating.
- `init` sends capabilities to the deployer's address. Moving them to custody is part of the deployment, not a later task.
- Giving the capability `store` lets its holder transfer or wrap it freely. Leave `store` off if only your module should be able to move it.

## Audit questions

- Which function invalidates a stolen `AdminCap`? Who can call it, and is that key stored elsewhere?
- Does every function that takes `&mut` of a shared object check authorization inside?
- Is each capability tied to its object, by a registry entry or a stored ID?
- Does every issue, revoke, list change, pause and withdrawal emit an event?
- Do the shared objects carry a version, so that old package versions can be switched off?

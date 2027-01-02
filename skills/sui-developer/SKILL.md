---
name: sui-developer
description: Use when writing or modifying SUI Move smart contracts, generating Move code, or following Move development patterns. Triggers on "write a Move module", "implement contract", "add function", "Move code", on-chain randomness ("random number", "lottery", "random rarity", `sui::random`, "compiler warns about Random"), or any hands-on Move development task. Also use when the user pastes Move code and asks for help. For code review/audit, use move-code-quality instead. For contract architecture design, use sui-architect.
---

# SUI Developer

**High-quality SUI Move smart contract development with multi-level quality assurance.**

## Overview

This skill assists with writing production-ready SUI Move code through:
- Code generation from specifications
- Multi-level quality checks (Fast/Standard/Strict)
- Real-time development suggestions
- Frontend-friendly contract design (see sui-move-ts-bridge for TS type generation)

## Quick Start

```bash
# Generate code from spec
sui-developer generate --spec docs/specs/project-spec.md

# Run quality checks
sui-developer check --mode fast      # Development iteration
sui-developer check --mode standard  # Feature complete
sui-developer check --mode strict    # Pre-deployment (default)

# Watch mode for continuous checking
sui-developer watch
```

## Quality Check Levels

### Fast Mode (Development Iteration)

**Use when:** Rapidly prototyping and iterating

**Checks:**
- ✓ Syntax correctness
- ✓ Compilation (`sui move build`)
- ✓ Basic linter warnings

**Speed:** ~5 seconds

**Wallet check first.** Without a client config, `sui move …` creates a wallet and prints its recovery phrase, and an empty stdin counts as consent. Run `echo n | sui client active-address`; if it fails, stop and have the user run `sui client` in their own terminal.

```bash
sui move build
```

### Standard Mode (Feature Complete)

**Use when:** Feature is complete and ready for review

**Checks:**
- ✓ All Fast mode checks
- ✓ Move analyzer deep analysis
- ✓ Basic security patterns:
  - Integer overflow risks
  - Access control verification
  - Capability leak detection
- ✓ Gas usage analysis (basic)
- ✓ Naming convention compliance

**Speed:** ~30 seconds

```bash
sui move build
sui move test
# Custom security checks
```

### Strict Mode (Pre-deployment, Default)

**Use when:** Preparing for deployment, especially mainnet

**Checks:**
- ✓ All Standard mode checks
- ✓ Deep security audit:
  - Reentrancy attack patterns
  - Shared object race conditions
  - Capability escape analysis
  - Integer arithmetic logic errors
  - Authorization bypass attempts
- ✓ Gas optimization analysis (detailed)
- ✓ Move idioms and best practices
- ✓ Documentation completeness (all public functions)
- ✓ Formal verification suggestions (critical logic)
- ✓ Comparison with official security checklist

**Speed:** ~2 minutes

**Cross-reference:** For deep Move semantics review (enum correctness, ability constraints, borrow safety), invoke the `move-code-quality` skill after Strict mode passes.

See [scripts/](scripts/) for implementation details.

## Current rules (mainnet v1.86.1 / Protocol 147)

What to write today, in short form. The per-version record — what changed at each protocol version, where it is gated, the source lines it was checked against — is in **[references/protocol-changes.md](references/protocol-changes.md)**. Read the matching section there before relying on a limit, a gas figure or an error code.

**Framework APIs to use**

- **Regulated coins (P146):** `currency.make_compliance_regulated(...)` and `sui::coin_regulation` (`ComplianceCap<T>`, the shared `FreezeList` at `0xcf`); `coin_registry::make_regulated` is `#[deprecated]`. `freeze_address` newly freezes at most 8 addresses per transaction. Moving an existing `DenyCapV2<T>` over with `migrate_to_compliance_cap` cannot be repeated, and the old deny list is ignored for `T` afterwards — read the migration notes first.
- **Time (P142):** `sui::clock::borrow(): &Clock` in new code instead of a `Clock` parameter. In tests use `test_scenario::set_clock_timestamp` / `increment_clock_timestamp` (see sui-tester); the `clock::*_for_testing` functions are `#[deprecated]`.
- **Display V2:** use `sui::display_registry` (Display Registry, system object `0xd`, live on all networks). The legacy `sui::display::new` / `new_with_fields` / `create_and_keep` only abort `ENoLongerSupported`. Create with `display_registry::new_with_publisher<T>(registry, &mut publisher, ctx)` or `display_registry::new<T>(registry, internal::permit<T>(), ctx)` → both return `(Display<T>, DisplayCap<T>)`; update with `display_registry::set(&mut d, &cap, name, value)` then `display_registry::share(d)`.
- **Vectors (P140):** `keep_range`, `truncate`, `remove_range`, `copy_range`, `replace_range` instead of pop-loops.
- **Dynamic fields and integer math:** the helpers in the next section (`borrow_or_add`, `remove_opt`, `mul_div`, `div_ceil`, …).
- **Address balances and delegated spending:** address-held balances are an additional path next to `Coin<T>` — functions that take `Coin<T>` still need coin objects. `sui::allowance` (live on mainnet since P138) gives bounded, revocable spending from the funder's address balance: created by `entry fun new` (so not from another module), it needs a lifetime cap or a rate limit, and an expiration or a rate limit; the spender calls `balance_spend`.
- **Randomness:** `sui::random` with `r: &Random` (`0x8`) in a private `entry` function, generator created inside. A `public` function taking `Random` or `RandomGenerator` still **compiles**: the `public_random` lint only warns, but the hole is real. Outcomes that lead to different work (rarity tiers, payouts) need two transactions → [references/randomness.md](references/randomness.md).
- **Per-transaction scratch data (P130):** `sui::scratch` — no storage fee, access gated by `scratch::Permit<K>`, 16,384 entries per transaction → [references/scratch.md](references/scratch.md).
- **Upgrades (P135):** `sui::package::original_package_id(cap: &UpgradeCap): ID` instead of a hand-kept original package id.
- **Range proofs (devnet and testnet only — switched off on mainnet):** `verify_bulletproofs_with_dst_ristretto255(proof, bits, commitments, dst, version)`; `verify_bulletproofs_ristretto255` always aborts.
- **ZK and signatures:** `sui::poseidon::poseidon_bn254` is available on all networks. `groth16::verify_groth16_proof` aborts `EInvalidVerifyingKey` (it does not return false) when the prepared verifying key length does not match the public inputs. `ecdsa_r1::secp256r1_verify` returns `false` for a SEC1 compact key (prefix `0x05`) — pass a 33-byte compressed or 65-byte uncompressed key.
- **Errors:** annotate error constants with `#[error]`; the CLI decodes them at runtime.

**PTB and entry-function constraints**

- A Move call inside a PTB may take at most one `&mut TxContext`, or any number of `&TxContext` — never both, never `TxContext` by value, never in return position. A violating command fails before execution with `CommandArgumentError::InvalidTxContext`; dev-inspect too (P136).
- Arguments to a non-`public` `entry` function cannot be entangled with a hot potato from an earlier PTB command.
- Reference limits (P136): 64 live references, 16 returned references per command, 256 returned in total, with a cubic per-command charge. Exceeding the live or per-command limit surfaces as `InsufficientGas` — raising the budget will not help, split the PTB.
- PTB argument indices are validated at signing time (`UserInputError::InvalidArgumentIndex`, P137). Move functions called in PTBs may return references (P140).

**Gas and fees**

- Publish and upgrade cost a flat 1 SUI + 0.01 SUI per module + 0.01 SUI per dependency, up front (P143): budgets of 0.1-0.5 SUI no longer work → **sui-deployer**.
- Each *mutably* taken shared input of `FreezeList` (`0xcf`) costs 0.25 SUI up front (P146): budget for it on every freeze, unfreeze, pause and seize-auth transaction, and take `&FreezeList` for reads.
- Both charges are owed even when an executed transaction fails before the VM runs (P147).
- Re-baseline gas assertions after: type-instantiation gas for nested generics (P147), `bcs::to_bytes` charged by input size (P143), the non-refundable storage fee dropping from 1% to 0.01% (P138 mainnet), `LdConst` charged by abstract value size (P137). `sui move test` uses the Sui gas meter.

**Tooling**

- `Move.toml` takes `[lints]` and `[warnings]` tables (`allow` / `warn` / `deny` per diagnostic filter; an unknown name fails the build). `sui move lint` runs the linters; `sui move format` needs `npm i -g prettier @mysten/prettier-plugin-move` once.
- `sui move test "regex_pattern"` filters by regex. `#[mode(name,...)]` generalizes `#[test_only]`; a build with `--mode <name>` is not publishable. DeepBook is not an implicit dependency — add it in `Move.toml`.
- Reads go through gRPC or GraphQL only: JSON-RPC is shut off on public fullnodes and removed from `@mysten/sui` 3.0 (`@mysten/sui/jsonRpc` is a stub whose constructor throws).

**Not usable on mainnet — do not write code that depends on them:** forwarding addresses (`ForwardingAddressRegistry`, `0xfa`), timestamp-based transaction expiration, Ristretto255 group operations, and Bulletproof range-proof verification (`sui::rangeproofs`). The feature flags for the last two are set only when `chain != Chain::Mainnet`.

**Move 2024 language features** (positional structs, macro functions, `std::internal::Permit<T>`, `extend module`, `std::type_name::with_defining_ids` / `with_original_ids`): one line each under "Move Language Updates" in [references/protocol-changes.md](references/protocol-changes.md); idioms in [references/move-idioms.md](references/move-idioms.md).

## Move 1.70–1.71 APIs (mainnet v1.71.1)

### Dynamic field ergonomics (1.71)

`sui::dynamic_field` and `sui::dynamic_object_field` gained these helpers — use them instead of hand-rolling existence checks:

- `borrow_or_add(parent, key, default)` / `borrow_mut_or_add` — get or insert.
- `get_do(parent, key, |v| ...)` / `get_mut_do` — apply a closure if present.
- `get_fold(parent, key, init, |acc, v| ...)` / `get_mut_fold` — fold pattern over optional value.
- `replace(parent, key, new)` — swap value, return old.
- `remove_opt(parent, key)` — returns `Option<V>` (use this; `remove_if_exists` is deprecated).
- `exists(parent, key)` — replaces deprecated `exists_`.

### Overflow-safe integer math (1.70)

`std::u{8,16,32,64,128,256}` gained `mul_div(a, b, c)` and `mul_div_ceil(a, b, c)` — computes `(a * b) / c` without intermediate overflow. Prefer over manual widening.

`div_ceil(a, b)` replaces deprecated `divide_and_round_up`.

### Deprecations to clean up

| Deprecated | Replacement |
|---|---|
| `vector::empty<T>()` | `vector[]` literal |
| `vector::singleton(x)` | `vector[x]` |
| `dynamic_field::exists_` | `dynamic_field::exists` |
| `dynamic_field::remove_if_exists` | `dynamic_field::remove_opt` |
| `dynamic_object_field::exists_` | `dynamic_object_field::exists` |
| `std::u*::divide_and_round_up` | `std::u*::div_ceil` |

## Core Features

### 1. Code Generation from Specification

Generate complete module structure from architecture spec:

```typescript
// @check:skip
// Read specification
const spec = readSpec("docs/specs/project-spec.md")

// Query latest Move patterns first — invoke the `sui-docs-query` skill
// with "Move module structure best practices"

// Generate modules
for (const module of spec.modules) {
  await generateModule(module, patterns)
}
```

**Generated structure:**
- Error codes
- Structs with proper abilities
- Public functions with doc comments
- Internal helper functions
- Events for state changes
- Test module skeleton

See [examples.md](references/examples.md) for complete generated code examples.

### 2. Real-time Development Suggestions

Auto-suggest better patterns while coding:

```move
// Detect hardcoded address
const ADMIN_KEY: address = @0x123;

// Suggest improvement:
// Warning: Use capability instead:
public struct AdminCap has key { id: UID }
```

To detect deprecations, check current API/version behavior via the **sui-docs-query** skill before flagging functions as deprecated.

### 3. Frontend Integration

For TypeScript type generation from Move ABI, event design for frontends, and contract API wrappers, use the **sui-move-ts-bridge** skill.

### 4. Best Practices Enforcement

Query and apply latest Move best practices via the **sui-docs-query** skill, then check code against them:

```text
// Check code against practices
// - Proper error handling
// - Event emissions
// - Capability usage
// - Safe math operations
```

## Development Workflow

```
1. Generate code from spec
   ↓
2. Developer writes/modifies Move code
   ↓
3. Run Fast mode checks (while developing)
   ↓
4. Feature complete → Run Standard mode
   ↓
5. Fix any issues
   ↓
6. Before commit → Run Strict mode (auto via git hook)
   ↓
7. Generate TypeScript types
   ↓
8. Ready for frontend integration
```

## Configuration

`.sui-developer.json`:

```json
{
  "quality_mode": "strict",
  "auto_format": true,
  "generate_types": true,
  "frontend_integration": {
    "enabled": true,
    "output_dir": "frontend/src/types"
  },
  "checks": {
    "security": true,
    "gas_optimization": true,
    "documentation": true,
    "naming_conventions": true
  },
  "patterns": {
    "use_capabilities": true,
    "emit_events": true,
    "validate_inputs": true
  }
}
```

**Configuration options:**
- `quality_mode` - Default check level (fast/standard/strict)
- `auto_format` - Auto-format code on save
- `generate_types` - Auto-generate TypeScript types after build
- `frontend_integration.output_dir` - Where to output TS types
- `checks` - Enable/disable specific checks
- `patterns` - Enforce specific coding patterns

## Integration

### Called By
- `sui-full-stack` (Phase 2: Development)
- `sui-architect` (after spec generation)

### Calls
- `sui-docs-query` - Query latest Move APIs and best practices

### Next Step
After development complete, suggest:
```
✅ Move development complete!
Next: Ready for testing with sui-tester?
```

## Watch Mode

Continuous checking during development:

```bash
sui-developer watch
```

Automatically runs Fast mode checks on file changes.

## Common Mistakes

❌ **Skipping quality checks during rapid iteration**
- **Problem:** Bugs accumulate, major refactor needed before deployment
- **Fix:** Use Fast mode during development, Standard mode before commits

❌ **Ignoring Move analyzer warnings**
- **Problem:** Subtle bugs (dead code, unused variables) slip through
- **Fix:** Treat warnings as errors, fix all before committing

❌ **Using Strict mode during prototyping**
- **Problem:** Slow iteration, premature optimization
- **Fix:** Fast mode for prototyping, Strict mode for production code

❌ **Not testing with realistic gas budgets**
- **Problem:** Works in dev, fails in production due to gas limits
- **Fix:** Test with mainnet-equivalent gas budgets (--gas-budget)

❌ **Hardcoding addresses in Move code**
- **Problem:** Cannot deploy to multiple networks
- **Fix:** Use capabilities instead of address checks

❌ **Missing doc comments on public functions**
- **Problem:** Strict mode fails, poor developer experience
- **Fix:** Add /// comments to all public functions before Standard mode

❌ **Not querying latest Move patterns**
- **Problem:** Using deprecated APIs, outdated patterns
- **Fix:** Use the `sui-docs-query` skill before implementing complex features

## See Also

- [reference.md](references/reference.md) - Common patterns library, complete security checklist
- [examples.md](references/examples.md) - Complete generated code examples, TypeScript integration
- [scripts/](scripts/) - Quality check implementation scripts
- [protocol-changes.md](references/protocol-changes.md) — Read before relying on a protocol limit, gas figure or error code: what changed at each protocol version (P127–P147) with source cites, plus platform, runtime, tooling and language notes
- [randomness.md](references/randomness.md) — Read when anything in the contract is random: rules, attacks, the two-step draw, gas balance
- [object-model.md](references/object-model.md) — Read when deciding derived objects vs dynamic fields, implementing transfer-to-object (`Receiving<T>`), or reasoning about why a PTB went hot
- [move-idioms.md](references/move-idioms.md) — Read when writing Move 2024 code: method (dot) syntax, naming conventions (Cap/event/getter/hot-potato/field-key), and PTB-composable function design (no `public entry`, return-don't-transfer, param order). Audit counterpart: the `move-code-quality` skill.

---

**Write Move code with confidence - comprehensive quality checks ensure production-ready smart contracts!**

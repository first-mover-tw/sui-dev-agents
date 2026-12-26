---
name: sui-tester
description: Use when writing Move tests, setting up test suites, running gas benchmarks, or planning test strategy for SUI contracts. Triggers on "write tests", "test this module", "#[test]", "test coverage", "gas benchmark", "property-based test", or any Move testing task. Use even for simple "how do I test this function" questions.
---

# SUI Tester

**Complete testing solution for SUI Move contracts and frontend applications.**

## Overview

This skill provides comprehensive testing across all layers:
- **Unit Tests** - Test individual Move functions
- **Integration Tests** - Test module interactions
- **E2E Tests** - Test complete user journeys (frontend + contract)
- **Property-Based Tests** - Test invariants with random inputs
- **Gas Benchmarks** - Measure and track gas consumption

## SUI Protocol 127 Testing Updates (shipped testnet v1.74.0; mainnet is now v1.86.1 / P147)

**Key changes affecting testing (June 2026):**
- **Move Linter (P128 / v1.74.1+):** `sui move lint` runs Move linters on the package. Lints also run in `sui move build`/`test` by default — `--no-lint` to skip, `--lint` for extra linters. Wire into CI alongside `sui move test`. At 1.85.2 lint/warning levels can also be pinned in `Move.toml` (`[lints]`, `[warnings]`, with `.build` / `.test` sub-tables; an unknown name fails the build, `external-crates/move/crates/move-package/src/schema/manifest.rs:59-60,112-114,158-177` @ `mainnet-v1.85.2`), e.g. `[lints.test]` to `deny` something only for tests. The optional lint `mutation_in_match_guard` (`move-compiler/src/linters/mod.rs:244,319`) flags `match` guards that may mutate state — guards can run more than once — and is worth turning on in CI: `[lints] mutation_in_match_guard = "deny"`.
- **Clock in tests (Protocol 142+):** `sui::clock::borrow()` returns the shared `Clock` (`clock.move:46`), and `test_scenario` sets its time through the transaction-context builder: `scenario.ctx_builder().set_clock_timestamp(ms)` then `next_with_context` (`test_scenario.move:234,344`; `set_clock_timestamp` aborts `EClockTimestampNotIncreased` unless `ms` is later than the current time). Each new test transaction also advances the Clock by 1 ms (`test_scenario.move:229-232`). `clock::create_for_testing` / `set_for_testing` / `increment_for_testing` / `destroy_for_testing` are `#[deprecated]` (`clock.move:76-118`). See `rules/sui-move/testing.md`.
- **gRPC `SimulateTransaction` gasless tier (P127):** now accepts `gas_price=0` for gasless-tier-eligible transactions instead of erroring — useful for sponsored-tx dry runs.
- **Regex Test Filtering:** Test filtering uses regex. Use `sui move test "regex_pattern"` for precise test selection.
- **poseidon_bn254:** Available on all networks. Add tests for ZK-related functions using `sui::poseidon::poseidon_bn254`.
- **TxContext Flexible Positioning:** `TxContext` can be in any argument position. Update integration tests if they assume last-position TxContext.
- **gRPC Data Access:** Integration tests **must** use gRPC client — JSON-RPC Quorum Driver is disabled and public-fullnode JSON-RPC is shut off (since 2026-07-31). JSON-RPC was removed in `@mysten/sui` 3.0: `@mysten/sui/jsonRpc` survives only as a stub whose constructor throws (its types are `any`, so an import type-checks and then fails at runtime), and the JSON-RPC server code is gone from `MystenLabs/sui` as of `mainnet-v1.85.2`; use `SuiGrpcClient` (`@mysten/sui/grpc`) or `SuiGraphQLClient` (`@mysten/sui/graphql`).
- **`#[error]` Annotation:** Use `#[error]` on error constants for human-readable abort messages. Update `#[expected_failure]` tests to reference constant names, not hardcoded values.
- **GraphQL Simulation:** `events` field removed from `simulateResult`. Access events via `effects.events()` in dry-run tests.
- **Gas Re-benchmarking:** The New Move VM on testnet may produce different gas profiles compared to Protocol 118. If your tests assert specific gas values, re-run `sui move test --gas-limit` and update expected values.
- **Decoded Object Inspection:** `sui client object` now shows decoded struct fields — useful for manual verification during integration tests.

### Sender impersonation on a forked network (`sui-fork` + `--skip-signing`)

The `sui-fork` tool spins up a local network forked from mainnet/testnet/devnet state, then you submit transactions **unsigned** under any sender — useful for reproducing user-reported bugs without their keys. `sui-fork` is a separate crate in `MystenLabs/sui` (`crates/sui-fork`, subcommands `start` / `status` / `advance-clock` / `advance-checkpoint`); it's not shipped via `suiup`, build it with `cargo build -p sui-fork`.

```bash
# 1. Start a local fork from testnet state
sui-fork start --network testnet            # optional: --checkpoint <n> --data-dir <path>

# 2. Point the CLI at the fork
sui client new-env --alias local-fork --rpc http://127.0.0.1:9000
sui client switch --env local-fork

# 3. Submit a tx as an impersonated sender, unsigned
sui client call --package <pkg> --module <mod> --function <fn> \
  --sender 0x<address> \
  --skip-signing                            # renamed from --forking-mode in v1.74.1
```

`--skip-signing` (a `sui client` tx flag, *not* a `sui replay` flag): "Submit the transaction without signatures for forked networks that support sender impersonation. Only intended for local forked-network testing." Use this when an integration test needs to mimic real on-chain state under a specific signer.

Run the `call` from the main conversation: the plugin's `tx-approval-guard` hook cannot tell a local fork from a live network, so it asks the user before it there and refuses it in a subagent. The `switch` is asked about (and refused in a subagent) only when the hook reads the env as mainnet or cannot read it; otherwise it passes without a question. Either way it persists for every terminal and session: switch back when the test is done.

## Quick Start

**Wallet check first.** Without a client config, `sui move …` creates a wallet and prints its recovery phrase, and an empty stdin counts as consent. Run `echo n | sui client active-address`; if it fails, stop and have the user run `sui client` in their own terminal.

```bash
# Run all tests
sui move test

# Run with coverage
sui move test --coverage

# Generate coverage report
sui move coverage summary

# Run specific test (now uses regex!)
sui move test "test_create_listing"

# Run all tests matching pattern
sui move test "test_.*listing"
```

## Test Types

Aim for a test pyramid — most coverage cheap and fast at the bottom, a few expensive checks at the top:

```
          E2E Tests (5%)
         /            \
    Integration (15%)
       /                \
   Unit Tests (80%)
```

### 1. Move Unit Tests

```move
#[test]
fun test_create_listing() {
    let seller = @0xA;
    let mut scenario = test_scenario::begin(seller);

    // Reusable helpers keep setup DRY across tests
    let nft = create_test_nft(&mut scenario);
    let listing = create_listing(nft, 1000, scenario.ctx());

    assert!(price(&listing) == 1000, 0);
    assert!(seller(&listing) == seller, 1);

    test_scenario::end(scenario);
}
```

### 2. Integration Tests

Test cross-module interactions (marketplace + royalty).

### 3. Frontend E2E Tests

```typescript
// @check:skip
test('complete buy flow', async ({ page }) => {
    await page.goto('http://localhost:5173');
    await page.click('button:has-text("Connect Wallet")');
    await page.click('button:has-text("Buy Now")');
    await expect(page.locator('text=Purchase successful')).toBeVisible();
});
```

### 4. Property-Based Tests

```move
#[test]
fun property_price_distribution() {
    // Test invariant: total = seller + royalty + fee
    let iterations = 100;
    // ... verify invariant holds
}
```

### 5. Gas Benchmarks

```bash
sui move test --statistics        # table: time and Gas Used per test
sui move test --statistics csv    # same data as CSV (name,nanos,gas)
```

`Gas Used` is the unit-test VM's meter, not an on-chain fee. On sui 1.85.2 every row carries the same large base value (a one-line test reported `49999995000001`, a 500-iteration loop `49999995000029`), so compare the differences between tests, not the absolute numbers. For what a transaction will actually cost, dry-run it (`sui client call ... --dry-run`, or the `sui_dry_run` MCP tool).

## Test Coverage

**Target:** >90% code coverage for core modules

### Quick Coverage Check

```bash
sui move test --coverage
sui move coverage summary
```

### Automated Coverage Analysis Tools

This skill includes Python scripts in `scripts/` for detailed coverage analysis:

```bash
# Location (relative to plugin install path)
SCRIPTS=<plugin_path>/skills/sui-tester/scripts

# Step 1: Run tests with coverage
cd /path/to/move/package
sui move test --coverage --trace

# Step 2: Source-level analysis (primary tool)
# Uses PTY to capture colored output, identifies exact uncovered segments
python3 $SCRIPTS/analyze_source.py -m <module_name>
python3 $SCRIPTS/analyze_source.py -m <module_name> -o coverage.md        # Markdown report
python3 $SCRIPTS/analyze_source.py -m <module_name> --json                # JSON output

# Step 3: LCOV statistics (function/line/branch breakdown)
sui move coverage lcov
python3 $SCRIPTS/analyze_lcov.py lcov.info -s sources/ --issues-only

# Step 4: Low-level bytecode analysis (optional)
sui move coverage bytecode --module <name> | python3 $SCRIPTS/parse_bytecode.py

# Step 5: Piped source analysis (alternative to analyze_source.py)
script -q /dev/null sui move coverage source --module <name> | python3 $SCRIPTS/parse_source.py
```

### Coverage Improvement Workflow

1. **Analyze** — Run `analyze_source.py` to get uncovered segments
2. **Identify gaps:**
   - Uncalled functions → write tests that call them
   - Uncovered assertions → write `#[expected_failure]` tests
   - Untaken branches → write tests for both if/else paths
3. **Write tests** for each gap (see patterns below)
4. **Verify** — Re-run analysis to confirm improvement
5. **Repeat** until >90% coverage

### Coverage Test Patterns

**A. Uncalled function:**
```move
#[test]
fun test_<function_name>() {
    let mut ctx = tx_context::dummy();
    <function_name>(&mut ctx);
    // Assert expected behavior
}
```

**B. Assertion failure path:**
```move
#[test]
#[expected_failure(abort_code = <ERROR_CONST>)]
fun test_<function>_fails_when_<condition>() {
    let mut ctx = tx_context::dummy();
    // Setup state that triggers the assertion failure
    <function_call_that_should_fail>();
}
```

**C. Branch coverage (if/else):**
```move
#[test]
fun test_<function>_when_true() { /* condition = true path */ }

#[test]
fun test_<function>_when_false() { /* condition = false path */ }
```

## Common Mistakes

❌ **Not using test_scenario properly**
- **Problem:** Tests fail with "object not found" errors
- **Fix:** Always call `test_scenario::next_tx` between transactions, clean up with `test_scenario::end`

❌ **Testing with unrealistic gas budgets**
- **Problem:** Tests pass but fail in production due to gas limits
- **Fix:** Set realistic gas budgets in tests, use `--gas-limit` flag

❌ **Ignoring test cleanup**
- **Problem:** Objects leak between tests, intermittent failures
- **Fix:** Delete all created objects or use `#[expected_failure]` for abort tests

❌ **Not testing error cases**
- **Problem:** Production failures from unexpected inputs
- **Fix:** Test all `assert!` and `abort` paths with `#[expected_failure(abort_code = X)]`

❌ **Skipping property-based tests for math**
- **Problem:** Edge cases cause overflow/underflow in production
- **Fix:** Test invariants with 100+ random inputs (prices, quantities, percentages)

❌ **Not benchmarking gas costs**
- **Problem:** Expensive operations drain user funds
- **Fix:** Run `sui move test --statistics` and compare gas between tests; dry-run real transactions for the actual cost

❌ **E2E tests without proper wallet setup**
- **Problem:** Tests fail on wallet connection
- **Fix:** Use Playwright with wallet mock or testnet faucet automation

Official counterpart (`MystenLabs/skills@e0b80b8d`): `move-unit-testing/` (`assert_ref_eq!`, `std::unit_test::destroy`) and `sui-build-test/` (`sui move test --build-env <ENV>`, present in CLI 1.85.2; Move Analyzer VS Code extension `mysten.move`).

## Configuration

Test execution targets:
- Unit tests: <30 seconds
- Integration tests: <2 minutes
- E2E tests: <10 minutes
- Full suite: <15 minutes

For installing the CLI, localnet setup, or faucet tokens, see the **sui-install** skill.

# SUI gRPC API Reference

> **Status:** GA (Generally Available) as of SUI v1.67+, current v1.86+ (Protocol 147, mainnet v1.86.1); filtered `List*` / subscription APIs stable since Protocol 130
> **JSON-RPC:** Shut off on public fullnodes (permanent deactivation landed 2026-07-31); JSON-RPC was removed in `@mysten/sui` 3.0: `@mysten/sui/jsonRpc` survives only as a stub whose constructor throws (its types are `any`, so an import type-checks and then fails at runtime), and the JSON-RPC server code is gone from `MystenLabs/sui` as of `mainnet-v1.85.2`; use `SuiGrpcClient` (`@mysten/sui/grpc`) or `SuiGraphQLClient` (`@mysten/sui/graphql`). Quorum Driver disabled
> **Service/method names verified against `@mysten/sui@3.2.0` shipped protos (`sui.rpc.v2`) on 2026-12-25**: the method names are unchanged from 3.1.1; 3.2.0 adds `FundsWithdrawal.seized_from` = 6 / `seize_auth` = 7 and the enum values `Source.FROZEN_ADDRESS` = 4, `SignatureScheme.SECP384R1` = 9 and `FREEZE_LIST_CREATE` = 15. Earlier check (2026-12-05), kept as history: a script extraction of the method names in `*_service.ts` (24 names) is identical between 2.33.2 and 3.1.1, so no listed service/method was added, removed or renamed; request/response message fields did change (e.g. `GetPackageRequest` gained a required `selector` oneof, `INSUFFICIENT_GAS_BALANCE` error reason) and were not audited line-by-line. Earlier 2.x verification (2026-09-30), kept as history: packed 2.29.0 and 2.33.2 and diffed `src/grpc/proto/sui/rpc/v2` — all 24 listed methods re-resolve; the 7 services / 27 methods are identical in 2.29.0 and 2.33.2 (the only proto diff is `input.ts`: `FundsWithdrawal` gains optional `funder` = 4 and `allowance` = 5 (both `string`) and enum value `Source.SENDER_ALLOWANCE = 3`; no service or method added, removed or renamed — 2.30–2.33 are proto-neutral otherwise); 2.23.x adds `SubscribeTransactions` / `SubscribeEvents` to SubscriptionService and new `filter` / `query_options` proto types; 2.25.0 lifts `getCurrentSystemState` / `getProtocolConfig` / `getChainIdentifier` / `getDynamicObjectField` from `client.core.*` to top-level `SuiGrpcClient` methods (`client.core.*` still works); 2.29.0 changes no proto, but `@mysten/sui/grpc` now ships a `GrpcWebFetchTransport` **subclass** that decodes status messages (previously percent-encoded) and codes an aborted call from its reason (`DEADLINE_EXCEEDED` / `CANCELLED` instead of `INTERNAL`), re-exports `RpcError` + `GrpcStatusCode`, and finally forwards the rest of `GrpcWebOptions` (`timeout`, `meta`, `interceptors`, …) that ≤2.28.0 accepted and ignored
> **Default port:** 8443 (TLS) or 8080 (plaintext)

## Overview

SUI full nodes now expose gRPC as the primary API interface, replacing the deprecated JSON-RPC. The gRPC API provides 7 services covering all blockchain interaction needs.

> **SDK v2 Breaking Change:** `SuiClient` from `@mysten/sui/client` is **removed**. Use `SuiGrpcClient` from `@mysten/sui/grpc` instead. See [TypeScript section](#typescript-via-mystensui) below.

## gRPC Services

### 1. TransactionExecutionService
Execute and submit transactions to the network.

```protobuf
service TransactionExecutionService {
  rpc ExecuteTransaction(ExecuteTransactionRequest) returns (ExecuteTransactionResponse);
  rpc SimulateTransaction(SimulateTransactionRequest) returns (SimulateTransactionResponse);
}
```

**Replaces:** `sui_executeTransactionBlock`, `sui_dryRunTransactionBlock`

> **Protocol 137 and later (mainnet is now v1.86.1 / P147) — `VALIDITY` expiration is possible on mainnet:** `SimulateTransaction` returns `VALIDITY` (carrying the allowed consensus proposers) instead of `VALID_DURING` **only where the `allowed_proposers` protocol flag is on**. P136 had it on for every chain except mainnet/testnet (devnet, localnet, self-hosted) (`sui-protocol-config/src/lib.rs:4736-4738` @ `mainnet-v1.80.1`); **P137 turns it on for mainnet and testnet too** (`lib.rs:4760`). It additionally needs the fullnode's `enable_simulate_allowed_proposers` config, which defaults to **true** since 1.86 (`crates/sui-config/src/node.rs:201-204` @ `mainnet-v1.86.1`), and a proposer selector that yields a set for the current epoch (`crates/sui-rpc-api/src/grpc/v2/transaction_execution_service/simulate/mod.rs:540-559`), A default node offers `VALIDITY` only to a client that sends the `x-sui-client-protocol-version` header with a value of 136 or higher, and answers `VALID_DURING` without it (`simulate/mod.rs:596-618`, `crates/sui-rpc-api/src/client_protocol_version.rs:8-22` @ `mainnet-v1.86.1`); `@mysten/sui` 3.2.0 sends it (`dist/grpc/transport.mjs:100,155`, value 141 in `dist/client/protocol-version.mjs:8`). Handle both. `@mysten/sui` ≥2.28.0 already ships the matching `AllowedProposers` message and `VALIDITY = 4` enum value. Where it does apply: if your client **rebuilds** the expiration from the simulation result instead of using it verbatim, dropping `allowed_proposers` changes the signed bytes and the **digest will not match** — copy the returned expiration through unmodified.

### 2. LedgerService
Query blockchain ledger data (checkpoints, transactions, epochs).

```protobuf
service LedgerService {
  rpc GetServiceInfo(GetServiceInfoRequest) returns (GetServiceInfoResponse);
  rpc GetObject(GetObjectRequest) returns (GetObjectResponse);
  rpc BatchGetObjects(BatchGetObjectsRequest) returns (BatchGetObjectsResponse);
  rpc GetTransaction(GetTransactionRequest) returns (GetTransactionResponse);
  rpc BatchGetTransactions(BatchGetTransactionsRequest) returns (BatchGetTransactionsResponse);
  rpc GetCheckpoint(GetCheckpointRequest) returns (GetCheckpointResponse);
  rpc GetEpoch(GetEpochRequest) returns (GetEpochResponse);
}
```

**Replaces:** `sui_getObject`, `sui_multiGetObjects`, `sui_getTransactionBlock`, `sui_getCheckpoint`. Note: object reads live here, **not** on StateService.

> **Server-side additions at `mainnet-v1.86.1`:** the node implements `LedgerService.GetProtocolConfig` and a streaming `LedgerService.ListObjectVersions` (`crates/sui-rpc-api/src/grpc/v2/ledger_service/mod.rs:90,143`), and `MovePackageService.ListSystemPackages` (`move_package_service/mod.rs:72`). They are **not** in the `@mysten/sui` 3.2.0 shipped protos (`ledger_service.client.d.mts` has no `ProtocolConfig` / `ObjectVersions` entry), so the SDK cannot call these three RPCs yet — use `grpcurl` or a newer client. (`SuiGrpcClient.getProtocolConfig()` does exist in 3.2.0, `dist/grpc/client.d.mts:104`, but it reads `LedgerService.GetEpoch` with `protocol_config` in the read mask, `dist/grpc/core.mjs:282-283`, not the new `GetProtocolConfig` RPC.) The StateService additions are listed under StateService below; other field-level additions (`max_version`, new error reasons) were not verified.

### 3. StateService
Query on-chain state (objects, balances, coins, dynamic fields).

```protobuf
service StateService {
  rpc ListOwnedObjects(ListOwnedObjectsRequest) returns (ListOwnedObjectsResponse);
  rpc GetCoinInfo(GetCoinInfoRequest) returns (GetCoinInfoResponse);
  rpc GetBalance(GetBalanceRequest) returns (GetBalanceResponse);
  rpc ListBalances(ListBalancesRequest) returns (ListBalancesResponse);
  rpc ListDynamicFields(ListDynamicFieldsRequest) returns (ListDynamicFieldsResponse);
  rpc ListObjects(ListObjectsRequest) returns (stream ListObjectsResponse);        // 1.86
  rpc BatchGetBalances(BatchGetBalancesRequest) returns (BatchGetBalancesResponse); // 1.86
}
```

> **New at `mainnet-v1.86.1` (server side; `crates/sui-rpc-api/src/grpc/v2/state_service/`):** streaming `ListObjects` (`mod.rs:68-78`) and `BatchGetBalances`, up to 1,000 lookups per call (`mod.rs:98-110`, `get_balance.rs:28-29`). Balance, `List*` and dynamic-field reads take `at_checkpoint` to read a pinned checkpoint (`get_balance.rs:96-99,136-149`, `list_objects.rs:99,119`, `list_balances.rs:72,96`, `list_dynamic_fields.rs:102,126`); `List*` also take `options` for cursor paging, which cannot be combined with `page_size` / `page_token` (`list_balances.rs:68-69`). `ListOwnedObjects` takes `filter` (not together with `object_type`) and `owner_kind` (`list_owned_objects.rs:57,72-90`). A node serves pinned reads only for the checkpoints its RPC store retains (default 15,000, about an hour, `crates/sui-config/src/node.rs:1403-1457`) and answers `UNIMPLEMENTED` / `NOT_SERVED_HERE` when they are disabled (`checkpoint.rs:129-133`). `@mysten/sui` 3.2.0's shipped protos have none of `ListObjects`, `BatchGetBalances` or `at_checkpoint` (`dist/grpc/proto/sui/rpc/v2/state_service.client.d.mts`), and public fullnodes were not probed.

**Replaces:** `suix_getOwnedObjects`, `suix_getCoins` (via `ListOwnedObjects` with a coin `type` filter), `suix_getBalance`, `suix_getAllBalances`, `suix_getDynamicFields`

### 4. SubscriptionService
Real-time streaming. Checkpoint streaming has been joined by filtered transaction and event streams (stable since Protocol 130, shipped in `@mysten/sui` 2.23.x protos).

```protobuf
service SubscriptionService {
  rpc SubscribeCheckpoints(SubscribeCheckpointsRequest) returns (stream SubscribeCheckpointsResponse);
  rpc SubscribeTransactions(SubscribeTransactionsRequest) returns (stream SubscribeTransactionsResponse);
  rpc SubscribeEvents(SubscribeEventsRequest) returns (stream SubscribeEventsResponse);
}
```

**Replaces:** WebSocket `suix_subscribeEvent` / `suix_subscribeTransaction` — use `SubscribeEvents` / `SubscribeTransactions` (server-side filters via the new `filter` proto types), or derive from the checkpoint stream / an indexer on older nodes.

### 5. MovePackageService
Query Move packages, modules, and ABIs.

```protobuf
service MovePackageService {
  rpc GetPackage(GetPackageRequest) returns (GetPackageResponse);
  rpc GetDatatype(GetDatatypeRequest) returns (GetDatatypeResponse);
  rpc GetFunction(GetFunctionRequest) returns (GetFunctionResponse);
  rpc ListPackageVersions(ListPackageVersionsRequest) returns (ListPackageVersionsResponse);
}
```

**Replaces:** `sui_getNormalizedMoveModule` (module contents come back inside `GetPackage`), `sui_getNormalizedMoveFunction` (`GetFunction`)

### 6. SignatureVerificationService
Verify transaction signatures off-chain.

```protobuf
service SignatureVerificationService {
  rpc VerifySignature(VerifySignatureRequest) returns (VerifySignatureResponse);
}
```

### 7. NameService
Resolve SuiNS names.

```protobuf
service NameService {
  rpc LookupName(LookupNameRequest) returns (LookupNameResponse);
  rpc ReverseLookupName(ReverseLookupNameRequest) returns (ReverseLookupNameResponse);
}
```

**Replaces:** `suix_resolveNameServiceAddress` (`LookupName`), `suix_resolveNameServiceNames` (`ReverseLookupName`)

SDK layer: `@mysten/sui` ≥2.24.0 exposes `client.core.resolveNameServiceAddress(...)` as a transport-agnostic Core API method (gRPC and GraphQL clients implement it; JSON-RPC was removed in sui 3.0), instead of hand-calling `NameService.LookupName` directly.

## Connection

### Endpoint URLs

| Network | gRPC Endpoint |
|---------|--------------|
| Mainnet | `fullnode.mainnet.sui.io:443` |
| Testnet | `fullnode.testnet.sui.io:443` |
| Devnet  | `fullnode.devnet.sui.io:443` |
| Local   | `localhost:8080` (plaintext) |

### grpcurl Examples

```bash
# List services
grpcurl fullnode.testnet.sui.io:443 list

# Node/service info
grpcurl fullnode.testnet.sui.io:443 sui.rpc.v2.LedgerService/GetServiceInfo

# Get object (object reads are on LedgerService)
grpcurl -d '{"object_id": "0x..."}' fullnode.testnet.sui.io:443 sui.rpc.v2.LedgerService/GetObject

# Subscribe to checkpoints (see also SubscribeEvents / SubscribeTransactions, stable since P130)
grpcurl -d '{}' fullnode.testnet.sui.io:443 sui.rpc.v2.SubscriptionService/SubscribeCheckpoints
```

### TypeScript (via @mysten/sui)

In SDK v2, `SuiClient` from `@mysten/sui/client` is **removed**. Use `SuiGrpcClient` from `@mysten/sui/grpc`:

```typescript
// ❌ v1 (removed)
// import { SuiClient } from '@mysten/sui/client';
// const client = new SuiClient({ url: getFullnodeUrl('testnet') });

// ✅ v2
import { SuiGrpcClient } from '@mysten/sui/grpc';

const client = new SuiGrpcClient({
  network: 'testnet',
  baseUrl: 'https://fullnode.testnet.sui.io:443',
});

// Methods are under .core namespace
const object = await client.core.getObject({ objectId: '0x...', include: { content: true } });
const coins = await client.core.listCoins({ owner: '0x...' });
```

> **Note:** All client methods now live under `client.core.*`. The `options` parameter is renamed to `include` (e.g., `include: { content: true }` instead of `options: { showContent: true }`).

### Chain ID Header (Protocol 119+)

The gRPC `chain-id` response header now returns the full 32-byte, Base58-encoded chain identifier. Previously, some endpoints returned a truncated format.

**New format example:**
```
chain-id: 4btiuiMPvEENsttpZC7CZ53DruC3MAgfGZsMSMz6GRbi
```

**Impact:** If your code compares chain IDs from gRPC headers, update the comparison to handle the full 32-byte Base58 string. The `SuiGrpcClient` handles this transparently — this mainly affects custom gRPC clients.

## Migration: JSON-RPC → gRPC

JSON-RPC was removed in `@mysten/sui` 3.0: `@mysten/sui/jsonRpc` survives only as a stub whose constructor throws (its types are `any`, so an import type-checks and then fails at runtime), and the JSON-RPC server code is gone from `MystenLabs/sui` as of `mainnet-v1.85.2`; use `SuiGrpcClient` (`@mysten/sui/grpc`) or `SuiGraphQLClient` (`@mysten/sui/graphql`).

### Quick Reference

| JSON-RPC Method (removed in 3.0) | gRPC Service.Method |
|----------------|-------------------|
| `sui_getObject` | `LedgerService.GetObject` |
| `sui_multiGetObjects` | `LedgerService.BatchGetObjects` |
| `suix_getOwnedObjects` | `StateService.ListOwnedObjects` |
| `suix_getCoins` | `StateService.ListOwnedObjects` (coin `type` filter) |
| `suix_getBalance` | `StateService.GetBalance` |
| `suix_getDynamicFields` | `StateService.ListDynamicFields` |
| `sui_executeTransactionBlock` | `TransactionExecutionService.ExecuteTransaction` |
| `sui_dryRunTransactionBlock` | `TransactionExecutionService.SimulateTransaction` |
| `sui_getTransactionBlock` | `LedgerService.GetTransaction` |
| `sui_getCheckpoint` | `LedgerService.GetCheckpoint` |
| `sui_getNormalizedMoveModule` | `MovePackageService.GetPackage` (modules inside) |
| `suix_subscribeEvent` (WS) | `SubscriptionService.SubscribeEvents` (stable since P130) |
| `suix_subscribeTransaction` (WS) | `SubscriptionService.SubscribeTransactions` (stable since P130) |
| `suix_resolveNameServiceAddress` | `NameService.LookupName` (SDK: `client.core.resolveNameServiceAddress`, ≥2.24.0) |

### Key Differences

1. **gRPC streams replace WebSocket:** WS subscriptions are gone. Use `SubscribeEvents` / `SubscribeTransactions` (filtered, stable since P130), or stream whole checkpoints (`SubscribeCheckpoints`) and filter client-side.
2. **Binary encoding:** gRPC uses protobuf (smaller, faster) vs the removed JSON-RPC's JSON encoding.
3. **Multiplexing:** Multiple gRPC calls share one HTTP/2 connection.
4. **Type safety:** Protobuf definitions provide strong typing.

### SDK Users

If you use `@mysten/sui` SDK v3 (3.x):

- **Import changed:** `SuiGrpcClient` from `@mysten/sui/grpc` (not `SuiClient` from `@mysten/sui/client`)
- **Methods under `.core`:** `client.core.getObject(...)` instead of `client.getObject(...)`
- **`options` → `include`:** `include: { content: true }` instead of `options: { showContent: true }`
- **`subscribeEvent` via WebSocket** is removed — for live events use the gRPC stream `client.subscriptionService.subscribeEvents(...)` (`@mysten/sui` ≥2.23, stable since P130), or an indexer / GraphQL.
- **Custom RPC middleware** that intercepts JSON-RPC payloads will need updating.
- **Direct `fetch()` calls** to JSON-RPC must be migrated.

## Data Access Architecture (v1.69+)

```
┌─────────────┐     ┌──────────────┐     ┌──────────────┐
│   gRPC      │     │  GraphQL     │     │  Indexer      │
│  (Primary)  │     │  (GA)        │     │  (Custom)     │
├─────────────┤     ├──────────────┤     ├──────────────┤
│ Full node   │     │ Frontend     │     │ Analytics     │
│ Direct      │     │ Relay-style  │     │ Historical    │
│ Streaming   │     │ Flexible     │     │ Aggregation   │
│ Low-latency │     │ queries      │     │ Custom views  │
└─────────────┘     └──────────────┘     └──────────────┘
```

**Choose:**
- **gRPC** — Backend services, real-time subscriptions, transaction execution
- **GraphQL** — Frontend queries, complex object graphs, Relay integration
- **Indexer** — Historical analytics, custom aggregations, complex filters

## Indexing Changes (v1.69)

- Checkpoint data encoding changed from BCS to **zstd-compressed protobuf**
- Custom indexers using raw checkpoint data must update their deserialization
- Official indexer framework handles this automatically
- **Adaptive Concurrency Control (v1.68.0):** `Processor::FANOUT` removed — use `fanout` field with `ConcurrencyConfig` enum. `ingest_concurrency` changed from integer to `ConcurrencyConfig` type.
- **Ingestion client** now enforces single source configuration (`v1.71.1+`)

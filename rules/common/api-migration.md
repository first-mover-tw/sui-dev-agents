---
paths: "**/*.{ts,tsx,js,jsx}"
---

# API Migration Rules (SUI v1.67+)

## JSON-RPC Deprecation

**JSON-RPC was removed in `@mysten/sui` 3.0: `@mysten/sui/jsonRpc` survives only as a stub whose constructor throws (its types are `any`, so an import type-checks and then fails at runtime), and the JSON-RPC server code is gone from `MystenLabs/sui` as of `mainnet-v1.85.2`; use `SuiGrpcClient` (`@mysten/sui/grpc`) or `SuiGraphQLClient` (`@mysten/sui/graphql`).** History: public fullnodes permanently deactivated JSON-RPC on 2026-07-31 (public endpoints returned "Method not found").

### Rules

1. **New projects MUST NOT use JSON-RPC directly.** Use gRPC or GraphQL instead.
2. **Existing projects still using JSON-RPC** are broken: public endpoints no longer serve it and the 3.x SDK client throws — migrate to gRPC/GraphQL now (no JSON-RPC stopgap remains).
3. **SDK users (`@mysten/sui`)** must migrate too: JSON-RPC was removed in `@mysten/sui` 3.0: `@mysten/sui/jsonRpc` survives only as a stub whose constructor throws (its types are `any`, so an import type-checks and then fails at runtime), and the JSON-RPC server code is gone from `MystenLabs/sui` as of `mainnet-v1.85.2`; use `SuiGrpcClient` (`@mysten/sui/grpc`) or `SuiGraphQLClient` (`@mysten/sui/graphql`).
4. **Direct `fetch()` calls** to JSON-RPC endpoints must be migrated to gRPC or SDK methods.
5. **WebSocket subscriptions** (`subscribeEvent`) are replaced by gRPC streaming.

### Data Access Selection Guide

| Use Case | Recommended API | Reason |
|----------|----------------|--------|
| Transaction execution | gRPC | Low-latency, type-safe |
| Backend services | gRPC | Streaming, multiplexing |
| Real-time events | gRPC (streaming) | Replaces WebSocket |
| Frontend queries | GraphQL | Flexible, Relay-compatible |
| Complex object graphs | GraphQL | Single request, nested data |
| Historical analytics | Indexer | Custom aggregation |
| Simple object fetch | SDK (auto) | SDK chooses best transport |

### Code Patterns

```typescript
// BAD: Direct JSON-RPC call (removed)
const response = await fetch(rpcUrl, {
  method: 'POST',
  body: JSON.stringify({
    jsonrpc: '2.0', // removed
    method: 'sui_getObject',
    params: [objectId],
  }),
});

// GOOD (SDK v2): Use gRPC client
import { SuiGrpcClient } from '@mysten/sui/grpc';
const client = new SuiGrpcClient({
  network: 'testnet',
  baseUrl: 'https://fullnode.testnet.sui.io:443',
});
const object = await client.core.getObject({ objectId });
```

### SDK v2 Migration (v1.x to v2.x)

In SDK v2:
- `SuiClient` and `getFullnodeUrl` from `@mysten/sui/client` are **removed**
- Use `SuiGrpcClient` from `@mysten/sui/grpc` (recommended) or `SuiGraphQLClient` from `@mysten/sui/graphql`; there is no JSON-RPC fallback (removed in 3.0)
- Core methods move to `client.core.*` namespace
- ESM-only: requires `"type": "module"` in `package.json`
- `network` parameter is required on all client constructors
- Ecosystem SDKs integrate via `$extend()` pattern

```typescript
// v1.x (deprecated)
import { SuiClient, getFullnodeUrl } from '@mysten/sui/client'; // removed in v2
const client = new SuiClient({ url: getFullnodeUrl('testnet') });

// v2.x (gRPC — recommended)
import { SuiGrpcClient } from '@mysten/sui/grpc';
const client = new SuiGrpcClient({
  network: 'testnet',
  baseUrl: 'https://fullnode.testnet.sui.io:443',
});

// ❌ v2.x JSON-RPC client: removed in 3.0, the constructor throws — there is no JSON-RPC fallback
// import { SuiJsonRpcClient } from '@mysten/sui/jsonRpc';
```

### Key Method Renames (v1 to v2)

| v1 JSON-RPC (removed in 3.0) | v2 Core API |
|-------------|-------------|
| `client.getObject()` | `client.core.getObject()` |
| `client.getOwnedObjects()` | `client.core.listOwnedObjects()` |
| `client.multiGetObjects()` | `client.core.getObjects()` |
| `client.getCoins()` | `client.core.listCoins()` |
| `client.getAllBalances()` | `client.core.listBalances()` |
| `client.getDynamicFields()` | `client.core.listDynamicFields()` |
| `client.getDynamicFieldObject()` | `client.core.getDynamicField()` |
| `client.getTransactionBlock()` | `client.core.getTransaction()` |
| `client.devInspectTransactionBlock()` | `client.core.simulateTransaction()` |
| `client.executeTransactionBlock()` | `client.core.executeTransaction()` |

### dApp Kit Migration

| Old (`@mysten/dapp-kit`) | New (`@mysten/dapp-kit-react` or `@mysten/dapp-kit-core`) |
|--------------------------|-----------------------------------------------------------|
| `SuiClientProvider` + `WalletProvider` | `createDAppKit()` + `DAppKitProvider` |
| `useSuiClient()` | `useCurrentClient()` |
| `useSuiClientQuery()` | `useCurrentClient()` + `useQuery()` from `@tanstack/react-query` |
| `useSignAndExecuteTransaction()` | `useDAppKit().signAndExecuteTransaction()` |
| `result.digest` | `result.Transaction.digest` or `result.FailedTransaction` |

### Detection

If code contains any of these patterns, flag for migration:
- `"jsonrpc": "2.0"` in fetch calls (JSON-RPC is removed)
- Direct `curl` calls with `sui_*` or `suix_*` methods
- WebSocket connections to SUI RPC for event subscriptions
- `SUI_RPC_URL` environment variables pointing to JSON-RPC endpoints (removed)
- `import { SuiClient } from '@mysten/sui/client'`
- `import { ... } from '@mysten/dapp-kit'` (deprecated package)
- `getFullnodeUrl()` calls
- `options: { showContent: true }` patterns (should be `include: { content: true }`)

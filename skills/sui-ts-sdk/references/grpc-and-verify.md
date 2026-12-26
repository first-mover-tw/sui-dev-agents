# gRPC transport and signature verification

Transport options, error codes and the `@mysten/sui/verify` helpers, moved out of [../SKILL.md](../SKILL.md). Targets `@mysten/sui` 3.2.0, like the skill.

## gRPC transport, options and error codes (sui ≥2.29)

`@mysten/sui/grpc`'s `GrpcWebFetchTransport` is a **subclass** of the identically named transport from `@protobuf-ts/grpcweb-transport` (`dist/grpc/transport.d.mts`); through 2.28.0 it was a plain re-export of the upstream one. `SuiGrpcClient` builds one by default, so the fixes apply automatically; a transport you construct yourself by importing from `@protobuf-ts/grpcweb-transport` keeps the upstream behaviour.

Three things changed at 2.29.0:

- **Status messages are decoded.** Before, they arrived percent-encoded (`Object%20not%20found:%200x1`).
- **An aborted call takes its status from the reason** — `DEADLINE_EXCEEDED` for `AbortSignal.timeout`, the carried status for a reason that has one, `CANCELLED` for anything else. Upstream reports everything except a standard `AbortError` as `INTERNAL`.
- **`SuiGrpcClient` now forwards the rest of `GrpcWebOptions`** to the transport: `fetch`, `format`, `meta`, `timeout`, `interceptors`, `jsonOptions`, `binaryOptions`. ≤2.28.0 typed them (the options type already extended `GrpcWebOptions`) but the constructor only ever passed `baseUrl` and `fetchInit` — everything else was **accepted and silently ignored** (2.28.0 `dist/grpc/client.mjs:30-33` vs 2.29.0 `:30-31`). If you set `timeout` or `meta` on an older pin and wondered why nothing happened, this is why.

`@mysten/sui/grpc` also re-exports `RpcError` and the `GrpcStatusCode` enum, so calls can be narrowed without depending on `@protobuf-ts/*` directly. **`RpcError.code` is a `string`, not a number** — compare against the enum's *name*:

```typescript
import { GrpcStatusCode, RpcError, SuiGrpcClient } from '@mysten/sui/grpc';

const client = new SuiGrpcClient({
  network: 'testnet',
  baseUrl: 'https://fullnode.testnet.sui.io:443',
  timeout: 10_000, // forwarded to the transport from 2.29.0; ignored on ≤2.28.0
  meta: { 'x-request-id': 'req-1' },
});

try {
  await client.getChainIdentifier();
} catch (err) {
  if (err instanceof RpcError && err.code === GrpcStatusCode[GrpcStatusCode.DEADLINE_EXCEEDED]) {
    // AbortSignal.timeout now lands here instead of INTERNAL
  }
}
```

**sui 3.x transport changes** (`sui@3.2.0`):

- **Binary is the default wire format.** The SDK's `GrpcWebFetchTransport` now does `format: options.format ?? "binary"` (`dist/grpc/transport.mjs:98`; it was text before 3.0). Pass `format: 'text'` only if a proxy in front of the node cannot carry binary gRPC-web.
- **`baseUrl` is validated.** It must be an absolute `http(s)` URL or a path starting with `/`, otherwise the constructor throws (`dist/grpc/transport.mjs:95`, `dist/client/utils.mjs:500-504`). `SuiGraphQLClient` applies the same check to `url` and `subscriptionUrl` (`dist/graphql/client.mjs:46-47`).
- **Network failures are `UNAVAILABLE`**, not `INTERNAL`: a fetch `TypeError` is mapped by `toNetworkRpcError` (`dist/grpc/network-error.mjs:7-11`). Retry logic keyed on `INTERNAL` must also handle `UNAVAILABLE`.

```typescript
import { SuiGrpcClient } from '@mysten/sui/grpc';

const client = new SuiGrpcClient({
  network: 'testnet',
  baseUrl: 'https://fullnode.testnet.sui.io:443', // absolute http(s) or "/path"
  format: 'text', // opt out of the binary default (only for text-only proxies)
});
```

## Verifying signatures (`@mysten/sui/verify`, sui 3.x options)

Since sui 3.0 the `options` argument of `verifyTransactionSignature`, `isValidTransactionSignature`, `verifyPersonalMessageSignature` and `isValidPersonalMessageSignature` is **required** and is a `VerifyOptions` union: `{ client, address?, checkAddressAliases? }` (a node verifies and, when `address` is given, also accepts the account's current address aliases) or `{ offline: true, address? }` (local check; signer must be `address` itself, zkLogin signatures throw). `{ address }` alone no longer type-checks (`sui@3.2.0` `dist/verify/verify.d.mts:22-30,47,53,70,77`; without either option the helpers fall back to offline and log a warning, `:20`). Use `address`, not `publicKey.toSuiAddress()`, as the account identity: the returned key may belong to an alias.

```typescript
import { SuiGrpcClient } from '@mysten/sui/grpc';
import {
  isValidPersonalMessageSignature,
  isValidSignature,
  verifyTransactionSignature,
} from '@mysten/sui/verify';

// placeholders: take these from your app (signed bytes, base64 signature, claimed sender)
const txBytes = new Uint8Array();
const signature = '<base64 signature>';
const senderAddress = '0x...';

const client = new SuiGrpcClient({
  network: 'testnet',
  baseUrl: 'https://fullnode.testnet.sui.io:443',
});

// Node-backed (also checks address aliases): throws on invalid, returns the PublicKey
const pubkey = await verifyTransactionSignature(txBytes, signature, {
  client,
  address: senderAddress,
});

// Offline: no network, no alias check, no zkLogin
const publicKey = await verifyTransactionSignature(txBytes, signature, {
  offline: true,
  address: senderAddress,
});

// Boolean form: false for invalid / not authorized for `address`; network errors still throw
const ok = await isValidPersonalMessageSignature('hello', signature, {
  client,
  address: senderAddress,
});

// Local-only sibling keeps the old shape (no client option)
const okLocal = await isValidSignature(txBytes, signature, { address: senderAddress });
```

`client.verifySignature({ signature, address, personalMessage | transaction })` returns `{ valid, reason? }` without throwing on a bad signature (`dist/client/types.d.mts:958-969`, `dist/client/core.d.mts:58`).

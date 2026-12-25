---
name: sui-walrus
description: Use when storing or retrieving files using Walrus — SUI's decentralized blob storage. Triggers on "Walrus", "blob storage", "upload file to chain", "decentralized storage", "store NFT image", "IPFS alternative on SUI", "where to store NFT metadata", "host a site on-chain", or any off-chain data storage needs on SUI. Also use for Walrus Sites (decentralized web hosting), storing game assets, media files, or when the user asks "where do I put large files on SUI". Also covers Walrus Memory (the @mysten-incubation/memwal beta SDK) — trigger on "Walrus Memory", "portable agent memory", "AI agent memory", "agent memory layer", "store agent memories", or giving an AI agent durable cross-session memory.
---

# SUI Walrus Integration

**Decentralized blob storage for NFTs, media, and large files.**

## SDK Versions

Targets: `@mysten/walrus` 2.0.6 (^2.0.6), `@mysten/sui` 3.2.0 (^3.2.0). Tested: 2026-12-25.

**Compatibility notes:** `@mysten/walrus@2.x` declares `@mysten/sui` as a peer dependency (`^3.2.0` at walrus 2.0.6). Do not install on top of a sui 1.x project — npm will pull a second sui copy and you will get dual-`SuiClient` type errors. The walrus JS SDK takes any `ClientWithCoreApi` (`suiClient`, `@mysten/walrus@2.0.6` `dist/types.d.mts:8,67`) — use `SuiGrpcClient` or `SuiGraphQLClient` from sui 3.x; `SuiJsonRpcClient` is not usable (JSON-RPC was removed in sui 3.0 and its constructor throws). Run `npm ls @mysten/sui` first — if 1.x is present, decide before installing: upgrade the project to sui 3.x, or stay on legacy walrus tooling (CLI only). `client.walrus.readBlobAttributes({ blobObjectId })` returns `null` (instead of throwing) when the blob has no attributes or the metadata was removed (`dist/client.mjs:834-846`, `dist/client.d.mts:478-482`). On the Rust side, Walrus `testnet-v1.59.0` removed its own JSON-RPC fallback and no longer reads `WALRUS_GRPC_MIGRATION_LEVEL` (the CLI and daemons always use Sui gRPC; release notes / upstream docs, `testnet-v1.61.0`).

## Overview

Walrus provides:
- Decentralized blob storage (images, videos, metadata)
- Content-addressable storage (immutable blob IDs)
- High availability through erasure coding
- Integration with SUI Move contracts

## Use Cases

- NFT metadata and images
- Game assets and textures
- Document storage
- Media CDN
- DApp static assets

## Quick Start

There are two integration paths. Use the **JS SDK** for in-app uploads (browser/Node) where the user pays for their own storage. Use **publishers/aggregators** (HTTP) when you want the lightest client — most apps should start there. The CLI is for local tooling and ops.

### JS SDK (recommended for apps)

```bash
npm install @mysten/walrus @mysten/sui
```

Setup — extend a sui 3.x client with the walrus plugin:

```typescript
import { SuiGrpcClient } from '@mysten/sui/grpc';
import { walrus } from '@mysten/walrus';

const client = new SuiGrpcClient({
  network: 'testnet',
  baseUrl: 'https://fullnode.testnet.sui.io:443',
}).$extend(walrus());
```

Read a blob:

```typescript
// @check:skip
const bytes = await client.walrus.readBlob({ blobId });
```

Write a blob (requires a `Signer` and SUI for gas + WAL for storage fees):

```typescript
// @check:skip
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';

const signer = Ed25519Keypair.fromSecretKey(/* ... */);

const { blobId } = await client.walrus.writeBlob({
  blob: new Uint8Array(/* ... */),
  deletable: false,
  epochs: 3,
  signer,
});
```

For crash-recoverable uploads use `writeBlobFlow` / `writeFilesFlow` (see the package README — the flow API exposes `register` / `upload` / `certify` steps with `onStep` and `resume` hooks). Catch `RetryableWalrusClientError` to reset cached state on epoch changes.

> Reading/writing raw blobs through the SDK requires hundreds to thousands of node requests per blob. For high-traffic apps, prefer the upload-relay or publishers/aggregators path.

### Install Walrus CLI

Needs `suiup` and a Sui wallet config first; the `sui-install` skill covers both.

```bash
# Install Walrus CLI (official releases, via suiup)
suiup install walrus

# Download the client config (contexts: testnet = default, mainnet)
# Overwrites an existing client_config.yaml: back yours up if you edited it.
curl -fsS --create-dirs https://docs.wal.app/setup/client_config.yaml \
  -o ~/.config/walrus/client_config.yaml
```

### Upload Blob

```bash
# The active Sui wallet needs testnet SUI first (https://faucet.sui.io).
# Exchange some of it for testnet WAL, which pays for storage:
walrus get-wal --context testnet

# Upload file to Walrus (--epochs is how long it is stored: a number or `max`)
walrus store myimage.png --epochs 3 --context testnet

# Prints the blob ID, 43 characters of URL-safe base64, e.g.
# lpaKP5mQir2fr9ZUbXcDMf1y0yQCQZnM4G0ILZetveY
```

A blob ID is a u256 shown as URL-safe base64, not an IPFS CID.

### Store Blob ID in Move

```move
module nft::metadata {
    use sui::object::{Self, UID};
    use std::string::{Self, String};

    public struct NFT has key, store {
        id: UID,
        name: String,
        walrus_blob_id: String,  // 43-char base64url blob ID, stored as a string
    }

    public fun create_nft(
        name: String,
        walrus_blob_id: String,
        ctx: &mut TxContext
    ): NFT {
        NFT {
            id: object::new(ctx),
            name,
            walrus_blob_id,
        }
    }

    /// `aggregator` is the base URL, e.g.
    /// "https://aggregator.walrus-testnet.walrus.space". Passed in so that
    /// no gateway host is fixed in the package.
    public fun metadata_url(nft: &NFT, aggregator: String): String {
        // `append` mutates in place and returns (), so build the string in a
        // local and return that.
        let mut url = aggregator;
        url.append(string::utf8(b"/v1/blobs/"));
        url.append(nft.walrus_blob_id);
        url
    }
}
```

## Frontend Integration

### Upload from Browser

Use the real `@mysten/walrus` extension on a sui 3.x client (see the `$extend(walrus())` examples earlier in this file). There is no separate `@walrus-sdk/client` package — that name is fabricated. A minimal upload + Move-call pattern looks like:

```typescript
import type { Signer } from '@mysten/sui/cryptography';
import { SuiGrpcClient } from '@mysten/sui/grpc';
import { walrus } from '@mysten/walrus';
import { Transaction } from '@mysten/sui/transactions';

const PACKAGE_ID = '0xYOUR_PACKAGE_ID'; // your published `nft` package

const client = new SuiGrpcClient({
  network: 'testnet',
  baseUrl: 'https://fullnode.testnet.sui.io:443',
}).$extend(walrus());

async function uploadNFTMetadata(file: File, signer: Signer) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const { blobId } = await client.walrus.writeBlob({
    blob: bytes,
    deletable: false,
    epochs: 5,
    signer,
  });

  const tx = new Transaction();
  const nft = tx.moveCall({
    target: `${PACKAGE_ID}::metadata::create_nft`,
    arguments: [tx.pure.string('My NFT'), tx.pure.string(blobId)],
  });
  // `NFT` has no `drop`, so the PTB must consume the returned object.
  tx.transferObjects([nft], signer.toSuiAddress());

  const result = await client.signAndExecuteTransaction({ signer, transaction: tx });
  // A finalized transaction can still fail (Move abort, gas).
  if (result.$kind === 'FailedTransaction') {
    throw new Error(`Transaction failed: ${result.FailedTransaction.status.error?.message}`);
  }
  await client.waitForTransaction({ digest: result.Transaction.digest });

  return blobId;
}
```

### Retrieve and Display

```tsx
function NFTImage({ blobId }: { blobId: string }) {
  const url = `https://aggregator.walrus-testnet.walrus.space/v1/blobs/${blobId}`;

  return <img src={url} alt="NFT" />;
}
```

## Best Practices

- Store the blob ID (43-character base64url string) in Move, not full URL
- Upload metadata and images separately
- Implement retry logic for uploads
- Cache blob IDs for quick access

## Common Mistakes

❌ **Storing full URL in Move contract**
- **Problem:** URLs change, wastes storage (200+ bytes vs 43 bytes)
- **Fix:** Store only blob ID, construct URL in frontend

❌ **No retry logic on upload failure**
- **Problem:** Network failures break user experience
- **Fix:** Implement exponential backoff retry (3-5 attempts)

❌ **Uploading without checksum verification**
- **Problem:** Silent corruption, blob ID mismatch
- **Fix:** Verify blob ID matches uploaded content hash

❌ **Hardcoding Walrus gateway URLs**
- **Problem:** Gateway changes break all URLs
- **Fix:** Use environment variables for gateway URLs

❌ **Not handling large file uploads**
- **Problem:** Browser memory issues, upload timeout
- **Fix:** Implement chunked upload for files >10MB

Query latest Walrus docs via the in-repo `sui-docs-query` skill (not an SDK function — invoke the skill from Claude Code with args like `type=docs target=walrus query="blob upload API and storage patterns"`).

Walrus Sites (`site-builder`) are not covered here; see `MystenLabs/skills@e0b80b8d` `walrus-sites/` and the 12 Walrus skills in `MystenLabs/walrus-skills`.

## See Also

- [advanced-apis.md](references/advanced-apis.md) — Read when working with WalrusFile/WalrusBlob, batching small files via quilts (`encodeQuilt`), converting blob IDs (int ↔ string), or needing network package-config constants (walrus ≥1.1.7)
- [memory.md](references/memory.md) — Read when the user wants Walrus Memory / portable agent memory / AI agent memory (the `@mysten-incubation/memwal` beta SDK): an agent memory layer (store + SEAL-encrypt + onchain ownership + semantic recall) built on top of raw Walrus blob storage. Points at upstream's canonical `SKILL.md` and official Claude Code plugin, and carries what those omit — errata against upstream's own docs, the deployed-vs-`dev` contract gap, and `.d.ts`-verified TypeScript detail
- On-chain **encrypted messaging** (the `@mysten/messaging` SDK) uses Walrus for attachment storage — documented under [sui-seal/references/messaging.md](../sui-seal/references/messaging.md)

---

**Decentralized, programmable blob storage for your SUI NFTs and dApps. Storage is time-bound: blobs can be stored at most 53 epochs ahead (about 2 years on Mainnet at 2-week epochs; Walrus docs `system-overview/view-system-info.mdx`, `production-readiness.mdx`, checked 2026-12-05; the cap is a network parameter, so re-check it) and must be extended to keep them.**

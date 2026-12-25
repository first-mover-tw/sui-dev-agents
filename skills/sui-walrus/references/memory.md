# Walrus Memory (MemWal) — portable agent memory

**Beta.** `@mysten-incubation/memwal@0.1.15` (npm `latest`; `dev` is `0.1.15-dev.1`, `rc` `0.1.9-rc.1`). Peer
deps are ranges, not pins. The relayer reports a runtime compatibility contract on `/health`
(`minSupportedSdk`, below).

**Checked 2026-12-25 against relayer build `7cdfa5dece409796968585b35be5cebe385abde3`** (what
`https://relayer.memory.walrus.xyz/health` returned that day; it equals upstream `MystenLabs/walrus-memory`
`main` HEAD; the repo was `MystenLabs/MemWal` until it was renamed, and the npm package and plugin keep the `memwal` name). Server-side claims below were read from source at that commit unless a bullet says otherwise;
`*.rs` paths are relative to `services/server/`.

## Memories expire — read this before storing anything you need to keep

- **The hosted relayer buys storage for 15 epochs per Walrus write**, about 30 weeks at about 14 days per Mainnet
  epoch. This is an **on-chain sample dated 2026-12-24** of the Blobs written by its uploader wallets
  (`end_epoch - registered_epoch = 15`; same result on a 48-Blob re-sample 2026-12-25), **not an upstream
  commitment**. Self-hosted: `WALRUS_STORAGE_EPOCHS` defaults to 3 on mainnet (about 6 weeks), 5 on
  testnet, maximum 15; a larger value is ignored in favour of the default (`src/types.rs:43,57-83`).
- **The relayer does not renew them.** There is no Blob-extend call in upstream `services/`, `packages/`,
  `apps/` or `tools/` (`tools/internal-renewal` is an operator CLI run by hand, and it
  uploads a **new** `Blob` instead of extending the old one, so an owner can hold several for one `blob_id`:
  extend the one with the latest end epoch). Upstream's
  `docs/guides/manage-your-memory.md` says console uploads renew automatically; no code for that was found,
  so treat it as unverified.
- **Expiry loses the memory.** When a recall gets a Walrus 404 the relayer drops the hit and **deletes the
  index row** (`src/engine/walrus_seal.rs:108,240-243`). A lapsed blob cannot be recovered or extended.

What you can do:

1. **Watch it.** `listMemories()` returns `end_epoch`, `expires_at` and `status` per memory. A null
   `expires_at` still reports `status: "active"` (`src/routes/memory_read.rs:1185-1188`): that means
   unknown, not safe. These values come from a sweep (100 rows per 5 minutes, a row due again after 24h;
   `src/main.rs:3927,3964`, `src/storage/db.rs:4283-4295`), so after extending they can read old or
   `expired` for a day or more: check the `Blob` on chain instead of paying again.
2. **Extend the `Blob` object before it expires.** The relayer transfers each Blob to the **account owner's
   address** (`src/routes/remember.rs:1136`,
   `scripts/sidecar/routes/walrus-upload.ts:344-352`, `scripts/sidecar/blob-metadata.ts:202`), so the owner wallet
   has to sign and pay WAL; a delegate key cannot. With `@mysten/walrus` 2.0.6:
   `executeExtendBlobTransaction({ blobObjectId, epochs, signer })` (`dist/client.d.mts:469`).
   `listMemories()` gives a string `blob_id`, not the object id: among the owner's `Blob` objects, convert
   each on-chain u256 `blob_id` with `blobIdFromInt` from `@mysten/walrus` and compare. Read from
   source only; no extension was executed (end-to-end unverified).

**This file does not replace upstream's own docs.** MemWal ships canonical, agent-facing material of its
own, and it is more complete than anything this repo can keep current by hand. Read *this* file for the
three things upstream does not give you: (1) **errata**, where upstream's own docs contradict upstream's
source or the live relayer; (2) **which contract the deployed relayer actually runs**, which no upstream
doc states; and (3) **TypeScript detail verified against the published `.d.ts`** that the upstream
`SKILL.md` omits.

| Canonical upstream source | Read it for |
| --- | --- |
| `MystenLabs/walrus-memory` → `SKILL.md` (repo root) | The agent-facing API reference: entry points, response shapes, namespace + restore semantics, config, troubleshooting |
| `MystenLabs/walrus-memory` → `.claude-plugin/marketplace.json` | The **official Claude Code plugin** (`memwal` — MemWal MCP + lifecycle hooks). Prefer installing it over hand-wiring proactive recall/save. `.agents/plugins/` is the Codex equivalent |
| <https://docs.wal.app/walrus-memory/llms.txt> | Machine-readable docs index (`llms-full.txt` for the expanded corpus) |
| <https://memory.walrus.xyz> | Docs site and account dashboard |

**Maturity (checked 2026-12-25).** The relayer reports `apiVersion 1.0.0`, a `minSupportedSdk` floor
(ts `0.0.4` / py `0.1.0` / mcp `0.0.1`), runtime `featureFlags`, and a `deprecations[]` list carrying
`removalApiVersion` plus migration guidance — the **HTTP surface has a stated compatibility contract**,
even while the TypeScript SDK stays `0.1.x` and incubation-scoped. Sibling packages:
`@mysten-incubation/memwal-mcp` 0.2.1, `memwal` 0.2.4 on PyPI (upstream's source dir is
`packages/python-sdk-memwal`; there is no `memwal-python` package to install),
`@mysten-incubation/oc-memwal` (OpenClaw) 0.0.10. The npm names are scoped — unscoped `memwal-mcp` /
`oc-memwal` do not exist on npm.

## Errata — where upstream's own docs disagree with source or the live relayer

**One open erratum (2026-12-25):** `MemWalManualConfig.walrusEpochs` is documented as "default: 50"
(`types.d.ts:683-684` in 0.1.15, `docs/sdk/usage/memwal-manual.md`, `docs/reference/configuration.md:96`)
but no `.js` file in the 0.1.15 tarball reads it. Setting it does nothing; the relayer's own setting
(max 15) decides the lease. The earlier errata are fixed upstream: `SKILL.md` now states the
namespace length cap and documents `truncated`, `failed` and `source_capped` in "Restore Semantics", and
`docs/relayer/api-reference.md` now says (lines 73, 256) a cold key without `x-account-id` gets 401 and the
relayer does not search `AccountRegistry`. Upstream docs on `main` and `dev` matched the deployed build for the files this
repo tracks (`SKILL.md`, `.claude-plugin/marketplace.json`; plugin `memwal` `version` is `0.2.1` at `7cdfa5de`). Read upstream
first; the bullets below add only what it omits.

> **Note:** these examples are NOT type-checked by this repo's snippet gate (the package is not installed
> in the CI snippet env, so the fences are `// @check:skip`). Symbols below were checked by hand against
> the published `0.1.15` `.d.ts`. Re-verify against the installed `.d.ts` before relying on them.

## What it is — and when to reach for it

Walrus Memory is a **high-level agent memory layer**: it stores memories as blobs on Walrus, encrypts
them with SEAL, enforces ownership onchain via Sui smart contracts, and retrieves them by **semantic
(vector) search**. Memory is scoped by `owner + namespace` and is portable across apps/agents/sessions.

| You want… | Use |
| --- | --- |
| Store / fetch a file or blob yourself | raw `@mysten/walrus` (the rest of this skill) |
| Give an AI agent durable, semantically-searchable memory | **Walrus Memory (this file)** |

Reach for MemWal when an agent needs memory that survives the context window, moves across runtimes, is
owner-controlled, and is retrievable by meaning. Do NOT use it for transient session context or large
file storage — that is raw Walrus.

## Three modes (pick the entry point)

| Mode | Import | Who stores (SEAL + Walrus) | Needs `@mysten/sui` + `@mysten/seal` at runtime |
| --- | --- | --- | --- |
| **Relayer** (default, simplest) | `@mysten-incubation/memwal` | Server-side TEE | **Yes** — dynamically imported to build the SEAL session (see below) |
| **Manual** (client-side encrypt) | `@mysten-incubation/memwal/manual` (`MemWalManual`) | Client embeds + SEAL-encrypts; relayer relays the Walrus upload (never pass client-side ciphertext to default `remember(text)` — the relayer embeds `text`, so recall silently breaks; upstream `SKILL.md`) | Yes — as your own deps; configured via `suiPrivateKey` *or* a dapp-kit-style `walletSigner`, plus `packageId`; no delegate-key session |
| **Account** (account mgmt) | `@mysten-incubation/memwal/account` | n/a | Yes (`@mysten/sui`) |
| **AI middleware** (≥0.1.x) | `@mysten-incubation/memwal/ai` (`withMemWal`) | Server-side TEE (wraps Relayer mode) | Yes — same as Relayer, plus the `ai` peer dep |

**Trust boundary (Relayer mode):** the raw delegate private key is **never** transmitted. The SDK builds
a SEAL `SessionKey` client-side — ephemeral (5-min TTL), scoped to the relayer's `packageId`, signed by
the delegate key — and sends only the exported session bytes via the `x-seal-session` header, so the
server's TEE can SEAL-decrypt on recall with a bounded blast radius. Building that session **dynamically
imports `@mysten/seal` + `@mysten/sui` at runtime**, so both must be installed even though the default
`.` entry has no static import of them. In **Manual mode** (`MemWalManual`)
no delegate-key SEAL session is sent: the client embeds and SEAL-encrypts locally with its own
`suiPrivateKey`, then ships `{ encrypted_data, vector }` to the relayer, which relays the Walrus upload.
(A still-lower-level variant exists on the default client — `MemWal.rememberManual({ encryptedData, vector, namespace? })` —
where *you* SEAL-encrypt and embed, pass the ciphertext as base64 `encryptedData`, and the **relayer uploads
it to Walrus** and stores the `blobId ↔ vector` mapping. **Breaking in 0.1.5:** the option was `blobId` (you
uploaded first) in ≤0.1.4.)

## Quickstart (Relayer mode)

```typescript
// @check:skip
import { MemWal } from "@mysten-incubation/memwal";

const memwal = MemWal.create({
  key: process.env.MEMWAL_PRIVATE_KEY!, // Ed25519 delegate key: hex (0x optional), suiprivkey1... bech32, or Uint8Array
  accountId: process.env.MEMWAL_ACCOUNT_ID!, // Walrus Memory account object ID
  // serverUrl defaults to https://relayer.memory.walrus.xyz — usually omit it
  namespace: "demo",
});

// remember() returns an ACCEPTED job (202), not the final result.
const accepted = await memwal.remember("User is allergic to peanuts.");
await memwal.waitForRememberJob(accepted.job_id);

// recall() — object form is preferred; positional form is @deprecated.
const result = await memwal.recall({ query: "food allergies", limit: 5 });
console.log(result.results[0]?.text, result.results[0]?.distance);

memwal.destroy(); // zeroes the SDK's key buffers + drops cached session material
// (in production wrap the calls above in try/finally so destroy() runs even on error)
```

## Gotchas

- **`remember` returns a job, not a memory.** It resolves with `{ job_id }` (202 Accepted). Await
  `waitForRememberJob(job_id)` for the terminal state, or use `rememberAndWait(text)`. Drive your own
  polling/UI with `getRememberStatus(jobId)` (`pending|running|uploaded|done|failed|not_found`).
  Whitespace-only `text` is rejected `400 Text cannot be empty` (`src/routes/remember.rs:1124`, `src/routes/analyze.rs:332`).
- **Use the object form of `recall`.** `recall({ query, limit?, namespace?, maxDistance?, topK?, maxTokens?, truncationStrategy?, countTokens?, scoringWeights?, sort?, onDropped? })`.
  The positional `recall(query, limit, namespace)` is `@deprecated` (easy to misread as
  `recall(query, namespace)`, which throws `TypeError` in 0.1.15). `topK` and `limit` are aliases; `topK` wins if both are set.
  `timeoutMs` overrides the client's `recallTimeoutMs` for one call.
- **`recall` query is capped at 16,384 bytes (relayer-side).** The relayer's embedder rejects any
  query whose UTF-8 length exceeds `MAX_EMBED_INPUT_BYTES = 16384` with HTTP **400**
  `input is over the embedding input limit of 16384 bytes`. This is relayer behavior, not an SDK
  check — it applies whatever the SDK version, and no client-side option (`maxTokens`, `truncationStrategy`)
  affects it, since those trim *results*, not the query. Truncate long queries yourself.
- **Token budget on `recall` (≥0.1.3).** Pass `maxTokens` and the SDK trims hits client-side per
  `truncationStrategy` (`"high-relevance-only"` default — drop lowest-relevance hits whole;
  `"drop-tail"` — cut the end of the concatenated payload; `"per-hit-cap"` — each hit gets
  `floor(maxTokens / n)`). Counting is a `CHARS_PER_TOKEN` estimate unless you supply
  `countTokens: (text) => number`. When `maxTokens` was set the result carries
  `meta: { tokenEstimate, truncated }` (assert `meta.tokenEstimate <= maxTokens`). `memwal.countTokens(text)`
  exposes the same estimator; `estimateTokens` / `truncateToTokenBudget` / `applyTokenBudget` are exported
  pure helpers.
- **`RecallResult.dropped_count?` (≥0.1.5) and `degraded?`:** `dropped_count` is the number of hits the
  relayer skipped because the blob could not be downloaded/decrypted — non-zero means the answer is
  incomplete. The relayer also sets `degraded: true` whenever `dropped_count > 0` (omitted when healthy;
  `src/types.rs` `RecallResponse`), and an all-dropped recall returns `results: []`, `total: 0`,
  `degraded: true`. `onDropped` (`"ignore"` default | `"throw"`, 0.1.15 `types.d.ts`) chooses between
  returning that degraded result and throwing; check `degraded` before treating `[]` as "no memories".
- **`serverUrl` is built-in.** Default `https://relayer.memory.walrus.xyz` (changed from
  `relayer.memwal.ai` in 0.1.3) — only set it for a self-hosted relayer. (The GitHub repo README's `your-relayer-url.com` is a placeholder, not a required value.)
- **Peer deps are version ranges:** `@mysten/sui >=2.5.0`, `@mysten/seal >=1.1.0`,
  `@mysten/walrus >=1.0.3`, `ai >=4.0.0`, `zod ^3.23.0 || ^4.0.0`. `ai`/`zod` (only needed by the
  `/ai` middleware) and `@mysten/walrus` (only needed by Manual mode) are marked *optional* peers
  since 0.1.x. Note the default `.` entry has no *static*
  import of `@mysten/sui`/`@mysten/seal`, but Relayer-mode recall *dynamically* imports both to build
  the SEAL session — install them regardless (recall throws without them).
- **Delegate-key hygiene.** The key is an Ed25519 secret. `destroy()` zeroes the SDK's own key
  buffers (the `Uint8Array` copies it holds) and drops cached session material — it does NOT erase the
  original hex string / env var you passed in (JS can't reliably wipe those), so don't treat it as a
  full-memory scrub. The key never leaves the client (only its public key, a per-request signature, and the ephemeral
  `x-seal-session` bytes go on the wire) — but it can still sign Sui transactions from the delegate
  address, so keep it server-side and never ship it to a browser.
- **Other useful calls:** `rememberBulk(items)` (≤20/call), `analyze(text)` (extract facts from
  conversation — also takes an options form `analyze({ namespace, occurredAt })` where
  `occurredAt?: string | Date` is sent as `occurred_at` via `Date.toISOString()`, omitted when
  absent, and throws on an invalid Date; the server resolves relative dates like "yesterday"),
  `restore(namespace, limit?=10)` (rebuild the local vector index from Walrus; the relayer clamps `limit`
  to 1–100),
  `embed(text)`, `health()` (`HealthResult.write_ready?: boolean` since 0.1.5 — `false` = relayer not
  accepting writes, absent = not reported), `compatibility()`, `listMemories({ cursor?, limit?, namespace? })`.
  When a `listMemories` page has `must_resync: true`, restart without a cursor: its `has_more: false` does
  not mean done (`src/routes/memory_read.rs:853-860`).
- **Rate limits (source defaults; production may differ).** Weighted: 30/min per delegate key, 60/min and
  500/h per account (`src/rate_limit.rs:71-73`), and 2000/min and 8000/h per IP before auth on signed
  routes (`src/types.rs:1696-1697`), so agents behind one server share that. Weights: bulk 10,
  `remember` and `analyze` 5, manual and `restore` 3 (`rate_limit.rs:155-172`). The delegate-key charge
  for a write is refunded when it fails for relayer or upstream reasons (`src/routes/remember.rs:72-76`).
- **`namespace` is relayer-validated on every path, reads included** (relayer build 7cdfa5de,
  2026-12-25; unchanged since the 2026-09-30 build). The rules — empty, over 255 **bytes**, or containing NUL (`\0`) → HTTP 400; `\t` / `\n` /
  `\r` stay legal — are in upstream `SKILL.md` ("Namespace Semantics → Validation"). What upstream does
  not flag is that the **read side changed**: `recall`, `recallManual` and `ask` now call the same
  `validate_namespace()` (`services/server/src/types.rs`; `MAX_NAMESPACE_BYTES = 255` at `types.rs:22`), so an explicit `namespace: ""` that used to
  return `200` with an empty result set now returns `400`. A client that sends `""` to mean "unset" must
  omit the field instead and let the server default to `"default"`.
- **Namespaces are flat and opaque — there is no hierarchy.** Slashes and dots carry no meaning:
  `"chat/user-42"` is one label, not a path. Every read is exact-equality (`WHERE namespace = $1`) —
  no prefix match, no wildcard, no parent/child traversal. Build hierarchy in your own layer by
  recalling across known namespaces and merging client-side. There is also **no normalisation**:
  `"my-app"`, `" my-app"`, `"My-App"` and `"my-app/"` are four different namespaces. Omitting the
  namespace falls back to the literal string `"default"`.
- **`remember()` is append by default; dedupe is opt-in on the wire, partly automatic in the SDK.** The
  namespace is a filter, not a dedup key. Relayer (`routes/remember.rs`, `effective_idempotency_key`): with
  no `idempotency_key` and no `dedupe`, identical text to the same `(owner, namespace)` creates a new
  entry each time, so raw-HTTP callers get duplicates. `dedupe: true` derives the key from
  `(owner, namespace, text)` and overrides any caller key, collapsing onto the first job/blob. SDK users:
  since 0.1.8 the generated idempotency key is content-derived (30-minute bucket + namespace + text,
  `packages/sdk/src/utils.ts` `IDEMPOTENCY_BUCKET_MS`), so identical text inside one window already
  collapses to the same job; outside it, or with a differing explicit `idempotencyKey`, it appends. Pass
  `{ dedupe: true }` (SDK ≥0.1.11, `CHANGELOG.md`) for window-free collapsing.
- **Isolation is enforced in SQL, not by filtering.** Cross-namespace and cross-owner rows are excluded
  by the `WHERE` clause, so they are never decrypted or transferred — same owner + same namespace is the
  only combination a recall can see.
- **`restore()` latency scales linearly with `limit`.** The relayer caps itself at 10 concurrent Walrus
  aggregator downloads and 3 concurrent SEAL decrypts (CPU-bound, intentional), with embedding requests
  bounded by its own pool. Budget **seconds per blob** on a cold cache: keep `limit` small (≤50) for
  interactive flows and run bigger restores out-of-band. `limit` caps the *inspected* blob set
  (in unspecified order — upstream `SKILL.md`; the gRPC candidate path does not return newest-first), not `restored` — if all inspected blobs are already indexed you get `restored: 0`,
  `skipped: limit`.
- **Which contract is live: read `/health`, never infer it from a branch.** The deployed build is
  whatever `https://relayer.memory.walrus.xyz/health` reports as `build.commit`. It has been `main` HEAD
  (2026-09-04 `559531fe`; 2026-12-05 `45d16ba8`; 2026-12-25 `7cdfa5de`) and, on 2026-09-30, a
  PR-branch build (PR #997; merged 2026-10-01, so that build is now an ancestor of `main`, `staging`
  and `dev`). `dev` is not necessarily what runs: on 2026-12-05 it was 10 commits ahead of the deployed
  build; on 2026-12-25 it has nothing on top (ancestor of `main`, same tree). `relayerVersion` /
  `version` stay at constant `0.1.0` — not a freshness signal. Resolve a new `build.commit` with
  `gh api repos/MystenLabs/walrus-memory/commits/<sha>/branches-where-head` and
  `gh api repos/MystenLabs/walrus-memory/compare/<branch>...<sha>`.
- **A cold delegate key without `x-account-id` gets `401`** (build 7cdfa5de, 2026-12-25; behaviour unchanged
  since 2026-09-30, now merged and documented upstream). The relayer does not scan `AccountRegistry`: it
  resolves from its delegate-key cache, the signed `x-account-id` header, or a server-side
  `MEMWAL_ACCOUNT_ID`, and rejects otherwise (`services/server/src/auth.rs:570-575,616-621`). Official SDKs always send
  `x-account-id` (TS `MemWalConfig.accountId` is non-optional in `types.ts`; Python `memwal`
  `MemWal.create(account_id: str, ...)` is required, `client.py` at `7cdfa5de`), so SDK users are
  unaffected; raw-HTTP clients and any "recover a lost account id" flow are not. `GET /config` also
  returns `registryId` (AccountRegistry object) next to `packageId`.
- **`restore()` reports `failed` and `truncated`** (build 7cdfa5de, 2026-12-25). Restored rows keep the
  Blob's on-chain creation time as `created_at` (restore time if unavailable;
  `src/routes/admin.rs:1450,1483`). Semantics
  are in upstream `SKILL.md` ("Restore Semantics"). The practical consequence: permanent decrypt /
  UTF-8 failures now land in `failed` (SDK `RestoreResult.failed: number`, defaulted to `0` on older
  relayers) instead of vanishing; only transient errors stay uncounted. `source_capped` (snake_case on the wire; SDK `RestoreResult.source_capped`, defaulted `false` on older
  relayers) is true when the sidecar's owner-wide candidate fetch hit its cap; it is independent of
  `truncated`. Rule from upstream `SKILL.md`: `truncated=true` → call again; `source_capped=true` with
  `truncated=false` → blobs past the cap are unreachable, and raising `limit` only helps while `limit < 20`.
  There is still no pagination cursor. `truncated` is also true for an all-transient-error page (retry).
- **New in 0.1.x (present in the `0.1.15` `.d.ts`):** `MemWalMock` (deterministic, dependency-free
  in-memory stand-in for the core API — never opens a socket or touches keys; token-overlap distance;
  plus test-only `forget(blobId)` / `clear(namespace?)`); `withMemWal(model, options)` AI SDK
  middleware via `@mysten-incubation/memwal/ai` (auto-recalls memories into the prompt before each
  LLM call, fire-and-forget `analyze`-saves after); batch/polling completions `rememberBulkAndWait`,
  `waitForRememberJobs`, `getRememberBulkStatus`, `analyzeAndWait`; `recallManual({ vector, limit?,
  namespace?, scoringWeights? })` on the default client (vector search returning `blob_id` +
  `distance`, no decryption; `MemWalManual.recallManual` returns decrypted memories instead); optional `ScoringWeights` (semantic / recency / importance composite
  ranking); a per-request `idempotencyKey` on `remember` / `rememberAsync` / `rememberAndWait`
  (transport-timeout retries collapse onto the original paid job; the bulk calls take it too, as
  `rememberBulk(items, { idempotencyKey })`);
  `getPublicKeyHex()`; and `MemWalConfig.key` now also accepts `Uint8Array` and a `suiprivkey1...`
  bech32 string (0.1.4; decoding is internal — `decodeSuiPrivateKey` / `normalizePrivateKey` are not part of the package `exports`). Relayer
  clock-drift 401s surface as a readable `ERR_TIMESTAMP_OUT_OF_BOUNDS` error (mapped internally; no public helper).
- **New since 0.1.6:**
  `RecallOptions.sort?: "relevance" | "recent"` — `"recent"` over-fetches semantic candidates
  server-side (5× `limit`, capped at 50, never below `limit`) and orders them newest-first; setting
  `sort` at all, `"relevance"` included, makes the relayer ignore `scoringWeights`, which object-form
  `recall` now also accepts. Each hit carries `created_at?: string` (write time, not any event time in
  the text; omitted by older relayers). `listNamespaces({ cursor?, limit? })` →
  `{ namespaces, next_cursor, has_more, snapshot_version }` (page size defaults to 100, clamped to 500
  server-side). `MemWalConfig.requestTimeoutMs?` (default 30000) is a per-request deadline; recall uses its own
  `recallTimeoutMs` (default 15000), after a `preflightTimeoutMs` (default 5000);
  `restore` / `analyze` carry their own larger one. Plus `RestoreResult.failed` (see the restore bullet).
  (`sort` / `scoringWeights` are now in upstream `SKILL.md` too; the 5× / 50 figures are
  `src/types.rs:2136-2141`.)

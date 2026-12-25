# SUI SDK Compat Matrix

Canonical source-of-truth for `@mysten/*` versions across in-scope skills. See `skills/sui-compat-matrix/SKILL.md` for the banner spec and bump SOP.

| Skill | Package | Kind | Tested | Accepted | Last verified | Notes-tag |
|---|---|---|---|---|---|---|
| skills/sui-ts-sdk/SKILL.md | @mysten/sui | primary | 3.2.0 | ^3.2.0 | 2026-12-25 | — |
| skills/sui-frontend/SKILL.md | @mysten/sui | primary | 3.2.0 | ^3.2.0 | 2026-12-25 | — |
| skills/sui-frontend/SKILL.md | @mysten/dapp-kit-react | primary | 3.0.6 | ^3.0.6 | 2026-12-25 | ui-subpath |
| skills/sui-frontend/SKILL.md | @mysten/dapp-kit-core | primary | 2.0.6 | ^2.0.6 | 2026-12-25 | — |
| skills/sui-deepbook/SKILL.md | @mysten/deepbook-v3 | primary | 3.5.0 | ^3.5.0 | 2026-12-25 | pyth-token |
| skills/sui-deepbook/SKILL.md | @mysten/sui | primary | 3.2.0 | ^3.2.0 | 2026-12-25 | — |
| skills/sui-kiosk/SKILL.md | @mysten/kiosk | primary | 2.0.6 | ^2.0.6 | 2026-12-25 | — |
| skills/sui-kiosk/SKILL.md | @mysten/sui | primary | 3.2.0 | ^3.2.0 | 2026-12-25 | — |
| skills/sui-seal/SKILL.md | @mysten/seal | primary | 2.0.6 | ^2.0.6 | 2026-12-25 | — |
| skills/sui-seal/SKILL.md | @mysten/sui | peer | 3.2.0 | ^3.2.0 | 2026-12-25 | — |
| skills/sui-walrus/SKILL.md | @mysten/walrus | primary | 2.0.6 | ^2.0.6 | 2026-12-25 | — |
| skills/sui-walrus/SKILL.md | @mysten/sui | peer | 3.2.0 | ^3.2.0 | 2026-12-25 | — |
| skills/sui-suins/SKILL.md | @mysten/suins | primary | 3.0.6 | ^3.0.6 | 2026-12-25 | pyth-token |
| skills/sui-suins/SKILL.md | @mysten/sui | peer | 3.2.0 | ^3.2.0 | 2026-12-25 | — |
| skills/sui-passkey/SKILL.md | @mysten/sui | primary | 3.2.0 | ^3.2.0 | 2026-12-25 | sub-export:passkey |
| skills/sui-zklogin/SKILL.md | @mysten/sui | primary | 3.2.0 | ^3.2.0 | 2026-12-25 | sub-export:zklogin |
| skills/sui-move-ts-bridge/SKILL.md | @mysten/sui | primary | 3.2.0 | ^3.2.0 | 2026-12-25 | — |
| skills/sui-move-ts-bridge/SKILL.md | @mysten/kiosk | primary | 2.0.6 | ^2.0.6 | 2026-12-25 | — |
| skills/sui-enoki/SKILL.md | @mysten/enoki | primary | 2.0.6 | ^2.0.6 | 2026-12-25 | — |
| skills/sui-enoki/SKILL.md | @mysten/sui | peer | 3.2.0 | ^3.2.0 | 2026-12-25 | — |

## Notes-tag glossary

- `ui-subpath` — UI components moved to `/ui` subpath (e.g. `@mysten/dapp-kit-react/ui`)
- `pyth-token` — SDK ≥2.0 pushes Pyth price updates through the keyed Pyth Pro Hermes endpoint (`https://pyth.dourolabs.app/hermes`, HTTP 401 without a bearer token): construct the client with `pythAccessToken` (deepbook-v3: any margin flow that refreshes prices; suins: `getPriceInfoObject`, i.e. non-USDC `register`/`renew`). Read-only / USDC paths need no token.
- `sub-export:<name>` — API lives at `@mysten/sui/<name>`, not a separate package

## Peer ranges

- `@mysten/sui` rows in skills that pair it with a sibling package (deepbook, kiosk, seal, walrus, suins, move-ts-bridge, enoki) carry the sibling's peer range as Accepted; standalone `@mysten/sui` rows (ts-sdk, passkey, zklogin) carry `^3.2.0` too, the version verified here. **sui-frontend is not standalone** — it installs `@mysten/dapp-kit-core`, whose peer is `^3.2.0`, so a looser accepted range there is a lie (an older `@mysten/sui` fails ERESOLVE against dapp-kit-core). Its `@mysten/sui` row carries the sibling peer range like the other paired skills.
- every 3.x-generation sibling (`dapp-kit-core`, `enoki`, `kiosk`, `seal`, `suins`, `walrus`, `zksend`, `deepbook-v3`) declares `peerDependencies: { "@mysten/sui": "^3.2.0" }` (`@mysten/wallet-standard` 0.23.0 still peers `^3.0.0`; `@mysten/dapp-kit-react` 3.0.6 has no `@mysten/sui` peer, only `react` and `@types/react`; `@mysten/messaging` excepted: 0.3.0 hard-depends on sui `^1.45.2`, nested). Verified 2026-12-25 from each installed `package.json`. Bump `@mysten/sui` and the siblings together — a lone sibling bump against an older `@mysten/sui` fails peer resolution. **`@mysten/dapp-kit-react` bumped alone does not fail**: 3.0.6 next to sui 3.1.1 installs without an error and silently nests a second `@mysten/sui` 3.2.0 under `dapp-kit-react` (checked 2026-12-25); run `npm ls @mysten/sui`.
- **deepbook-v3 accepted range**: `^3.5.0` (= Tested). The 2.x-era cross-version `dist/` diff (2.0.1 vs 2.6.4) does not carry over to 3.x and has not been redone for 3.5.0. Historical 2.x floors: the `/account`, `/sessions`, `/predict` subpaths exist only from 2.1.3 onward; Predict content needs ≥2.6.1. DeepBook's hardcoded ids did change between 2.6.4 and 3.1.2 (`dist/utils/constants.mjs` core/margin/liquidation package ids and the Predict `packages.*` ids rotated; diffed 2026-12-05), so Predict trading code pinned to 2.6.4 targets retired packages. The Predict, predictOrders and sessions ids rotated again between 3.1.2 and 3.5.0 (`dist/deployments/{testnet,mainnet}.mjs`; compared 2026-12-25).
- `grpc-needs-1-4` — `KioskCompatibleClient` only widened to `ClientWithCoreApi` (gRPC accepted) in kiosk 1.4.0; the 1.2.x–1.3.x tail of the accepted range still rejects `SuiGrpcClient`

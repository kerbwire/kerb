# Kerb releases

## v0.3.0 · 2026-12-21 · Live trading & hardening

- Added social preview and crawl assets (`og-image.png`, `robots.txt`, `sitemap.xml`, Open Graph and Twitter card metadata) and updated package version to `0.3.0`.

- Activated live non-custodial trading on [`https://trade.kerbfi.com`](https://trade.kerbfi.com) (`mode: "trade"`, `routingEnabled: true`, `fee.bps: 0`, `rulesVersion: "kerb-geo-2026-12-21"`) behind Cloudflare WAF/origin authentication with isolated least-privilege Neon roles (`scripts/trade-roles.sql`), idle monitoring (`scripts/monitor.ts`), and the isolated Cloudflare Worker receipt signer (`0x037595694273771780a245b85E746738109735c2`).
- Added main-dashboard trading integration (`CUSTOMER_ORIGIN_ENABLED`) allowing `https://kerbfi.com` and `https://www.kerbfi.com` to call scoped customer trade and receipt recovery endpoints on `https://trade.kerbfi.com` with strict two-origin CORS and no credentials or redirects.
- Refreshed the Robinhood Chain registry (`src/config/registry.rhc.json` and `docs/DEPLOYMENTS.md`) at block `143,539,857` (`2026-12-21T18:51:57.641Z`).
- Added reproducible `GET /v1/stats` trade counters (`recentTxHashes` and `recentReceipts`) and enabled `tx_hash` lookup on `GET /v1/receipts/:id`.
- Completed security hardening across oracle reference fail-closed checks, Ondo Ethereum pause propagation, submission backoff/expiry, IPv6 `/64` LRU rate limits, MCP hardening, HTTP security headers (`CSP`/`HSTS`/`X-Frame-Options`), SHA-256 constant-time admin and monitor auth, randomized math/DB invariant tests, and dependency CVE audits.

## v0.2.0 · 2026-12-21 · Comparison release

- Added [reference prices](docs/MARKETS.md#additional-share-prices) to search, market filters and watchlists. These prices show the underlying share. They do not add issuer listings or trading routes. A shared feed request covers the whole directory.
- Added an optional [browser release check](https://kerbfi.com/docs#verify). A visitor can compare the public GitHub record with the serving revision and entry assets locally. The release job checks a separate hash of all compiled files.
- Home, help, receipts, metadata and the mobile footer now describe the view-only service consistently. The public dashboard does not request a wallet to compare prices.
- Added [release powers and anonymous role counts](docs/CONTROLS.md), a [source verification ledger](docs/evidence/README.md) and a [regression map](docs/evidence/regressions-v0.1.0.md). The reviews are internal.
- Identified Kerb as independent of the issuers and clarified Stock Token terminology. The read-only MCP server now reports the release package version.
- Restricted numeric operator settings to documented ranges. Kept the public service in data mode, with routing off, no fee recipient and no receipt signer.
- Matched the browser notice inventory to the locked dependency versions and added an offline consistency check.

## [v0.1.0](https://github.com/kerbwire/kerb/releases/tag/v0.1.0) · 21 December 2026 UTC

- First tagged comparison release. Added an external integration address index and linked the public source tree to the active service using the build stamp and server input digest.
- Added release checks for the tested export and a downloadable record with the public revision, host image digest and browser entry files.
- Improved stale offer handling and explicit issuer selection. Local tests cover interrupted wallet requests and receipt reconciliation. Public trading remained disabled.
- Updated the cross-spawn and ws dependencies. No claim of end-to-end trading approval or independent security certification accompanies this release.

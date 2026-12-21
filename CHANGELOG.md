# Kerb releases

## v0.2.0 · Comparison release

- Added [reference prices](docs/MARKETS.md#additional-share-prices) to search, market filters and watchlists. These prices show the underlying share. They do not add issuer listings or trading routes. A shared feed request covers the whole directory.
- Added an optional [browser release check](https://kerb-production-b740.up.railway.app/docs#verify). A visitor can compare the public GitHub record with the serving revision and entry assets locally. The release job checks a separate hash of all compiled files.
- Home, help, receipts, metadata and the mobile footer now describe the view-only service consistently. The public dashboard does not request a wallet to compare prices.
- Added [release powers and anonymous role counts](docs/CONTROLS.md), a [source verification ledger](docs/evidence/README.md) and a [regression map](docs/evidence/regressions-v0.1.0.md). The reviews are internal.
- Identified Kerb as independent of the issuers and clarified Stock Token terminology. The read-only MCP server now reports the release package version.
- Restricted numeric operator settings to documented ranges. Kept the public service in data mode, with routing off, no fee recipient and no receipt signer.
- Matched the browser notice inventory to the locked dependency versions and added an offline consistency check.

## [v0.1.0](https://github.com/kerbwire/kerb-audit/releases/tag/v0.1.0) · 21 December 2026 UTC

- First tagged comparison release. Added an external integration address index and linked the public source tree to the active service using the build stamp and server input digest.
- Added release checks for the tested export and a downloadable record with the public revision, host image digest and browser entry files.
- Improved stale offer handling and explicit issuer selection. Local tests cover interrupted wallet requests and receipt reconciliation. Public trading remained disabled.
- Updated the cross-spawn and ws dependencies. No claim of end-to-end trading approval or independent security certification accompanies this release.

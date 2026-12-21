# Release evidence

## First public comparison release

The [v0.1.0 release](https://github.com/kerbwire/kerb-audit/releases/tag/v0.1.0) links to the [source](https://github.com/kerbwire/kerb-audit/tree/1e7cfc1ec81fa9073d09ffbf83ce43067552a98f), notes and a downloadable verification record. The operator compared a clean rebuild with the running image on 21 December 2026 UTC.

| Check | Result for v0.1.0 |
| --- | --- |
| Repository and build | All 421 exported files matched the published snapshot. The CI run recorded 353 backend and 79 frontend checks passing. Counting the two unloaded backend files as missed gives 3,920 of 4,255 backend lines covered. |
| Shipped application | The server input digest covered 72 files. All 63 paths and file hashes under the hosted browser build matched the clean rebuild, including deferred scripts, fonts, images and media. |
| Runtime inventory | The platform was Linux x64 with Bun 1.4.5. The installed Debian package manifest matched the digest-pinned runtime base. The sample covered 80 OS packages and 137 visible npm package directories, representing 134 distinct package versions. All were present in the lockfile. |
| Operational status | Data mode, routing off, no configured receipt signer or execution fee. All 26 native listings had prices in one board sample. Some Ondo quotes disappeared when conversion checks failed and returned on a later read. This is not an uptime guarantee. |

The image and package observations above are operator reports. Package names and versions alone do not establish file integrity or the absence of security advisories. The [regression map](regressions-v0.1.0.md) links reported fixes to release tests and explains where evidence is partial.

## External integrations

The [address ledger](external-sources-2026-12-21.csv) preserves a 21 December 2026 review of the [v0.1.0 integration inventory](https://github.com/kerbwire/kerb-audit/blob/v0.1.0/docs/DEPLOYMENTS.md). It has a row per unique network and address, with supplemental implementation records kept separate. The source links let reviewers check current records. Current results can differ from the snapshot.

| Network | Direct entries | Exact runtime or executable | Partial runtime | No record returned | Mint accounts |
| --- | ---: | ---: | ---: | ---: | ---: |
| Robinhood Chain | 80 | 8 | 42 | 30 | 0 |
| Ethereum | 20 | 2 | 18 | 0 | 0 |
| BNB Smart Chain | 15 | 0 | 15 | 0 | 0 |
| Solana | 17 | 1 | 0 | 0 | 16 |
| Total | 132 | 11 | 75 | 30 | 16 |

- [Sourcify](https://docs.sourcify.dev/docs/exact-match-vs-match/) reported ten exact EVM runtimes, nine with an exact creation match. The 30 entries with no record returned were reference feeds, pool addresses and token contracts on Robinhood Chain. Some explorer checks were blocked. No record does not establish that the source is unavailable everywhere.
- The [Token-2022 verification record](https://verify.osec.io/status/TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb) returned equal deployed and built executable hashes. A mint is an account, separate from the program that operates it. No credit for a program match is attributed to the individual mints.
- The captured records reported 40 proxy links to 10 distinct targets. Two links had exact results at both ends. Another 11 contract names indicated possible proxies with unresolved targets. The results do not confirm the current proxy state, ownership or control of each address.

This was an internal review. No outside auditor, paid customer, executed customer transaction or affiliation with an issuer is claimed.

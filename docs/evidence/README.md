# Release evidence

## Mainnet trading

**Observed 21 December 2026 at 20:41:07 UTC.** The main dashboard enabled access to the trading service. The trading API reported routing enabled for eligible users on Robinhood Chain mainnet. The public counters showed **0 settled trades and 0 distinct wallets** at that time. This observation establishes the reported configuration. It does not establish an executed customer trade, independent adoption or continuous uptime.

[Check current status](../AUDIT.md#check-live-trading) · [Public source for this observation](https://github.com/kerbwire/kerb/tree/4c899e6766268a75945350dd2d64594410fff0e8) · [Trading statistics](https://trade.kerbfi.com/v1/stats)

| Service | Publicly reported settings |
| --- | --- |
| [Website](https://kerbfi.com/v1/config) and [www](https://www.kerbfi.com/v1/config) | `mode=data`, `customerTrading=true`, `routingEnabled=false`. The browser uses the trading host. |
| [Trading API](https://trade.kerbfi.com/v1/config) | `mode=trade`, `chainId=4663`, `routingEnabled=true`, `testerMode=false`, `fee.bps=0`. Network costs can still apply. |
| Receipt signer | [`0x037595694273771780a245b85E746738109735c2`](https://robin.etherscan.io/address/0x037595694273771780a245b85E746738109735c2) as reported by the trading API. This key signs receipts. Users authorize wallet transactions. |

### Match the running source

The [website](https://kerbfi.com/v1/health) and [trading API](https://trade.kerbfi.com/v1/health) both reported version `v0.3.0`. The historical [v0.2.0 comparison tag](https://github.com/kerbwire/kerb/releases/tag/v0.2.0) predates the trading integration. Use the commit links below for the observed release. The website carried the published commit stamp and the API carried the build stamp from before publication. The mirror replaces author metadata, so commit IDs can differ. Both services reported the same server and browser digests.

| Evidence | Recorded value |
| --- | --- |
| [Website build](https://github.com/kerbwire/kerb/commit/4c899e6766268a75945350dd2d64594410fff0e8) | `4c899e6766268a75945350dd2d64594410fff0e8` · 20:39:23 UTC |
| Trading API build stamp | `f58dddc0cc58cf815d6dc89aabf775b40c9403d4` · 20:39:27 UTC |
| Server inputs · 84 files | `ac07a13bef9d0e2003e6e2b20d369c76092243dc5faa41b90d30bec773722753` |
| Browser assets · 69 files | `651722527290a942f4616081da9e64353e763adc981e8777098be658cd735e12` |

The server input digest matched the public source. Both health responses returned `imageDigest: null`, so this record cannot independently identify the running container images. A later deployment can supersede this observation. If a service reports a different digest, record a new observation before drawing conclusions about its code.

### Reproduce the server digest

Run this in a clone of the [public repository](https://github.com/kerbwire/kerb) with Git and Python 3. It reads the recorded revision from Git without switching branches, running the application or contacting a wallet.

```sh
python3 - <<'PY'
from hashlib import sha256
from subprocess import check_output

revision = '4c899e6766268a75945350dd2d64594410fff0e8'
roots = ['bun.lock', 'bunfig.toml', 'package.json', 'tsconfig.json', 'src', 'scripts', 'migrations']
paths = check_output(['git', 'ls-tree', '-r', '--name-only', '-z', revision, '--', *roots]).decode().split('\0')
manifest = sha256()
files = sorted(filter(None, paths))
for path in files:
    body = check_output(['git', 'cat-file', 'blob', revision + ':' + path])
    manifest.update((sha256(body).hexdigest() + '  ' + path + '\n').encode())
print(len(files), manifest.hexdigest())
PY
```

The [manifest implementation](https://github.com/kerbwire/kerb/blob/4c899e6766268a75945350dd2d64594410fff0e8/src/api/release-commit.ts) also describes the separate browser digest. The following sections preserve historical comparison releases.

## First public comparison release

The [v0.1.0 release](https://github.com/kerbwire/kerb/releases/tag/v0.1.0) links to the [source](https://github.com/kerbwire/kerb/tree/1e7cfc1ec81fa9073d09ffbf83ce43067552a98f), notes and a downloadable verification record. The operator compared a clean rebuild with the running image on 21 December 2026 UTC.

| Check | Result for v0.1.0 |
| --- | --- |
| Repository and build | All 421 exported files matched the published snapshot. The CI run recorded 353 backend and 79 frontend checks passing. Counting the two unloaded backend files as missed gives 3,920 of 4,255 backend lines covered. |
| Shipped application | The server input digest covered 72 files. All 63 paths and file hashes under the hosted browser build matched the clean rebuild, including deferred scripts, fonts, images and media. |
| Runtime inventory | The platform was Linux x64 with Bun 1.4.5. The installed Debian package manifest matched the digest-pinned runtime base. The sample covered 80 OS packages and 137 visible npm package directories, representing 134 distinct package versions. All were present in the lockfile. |
| Operational status | Data mode, routing off, no configured receipt signer or execution fee. All 26 native listings had prices in one board sample. Some Ondo quotes disappeared when conversion checks failed and returned on a later read. This is not an uptime guarantee. |

The image and package observations above are operator reports. Package names and versions alone do not establish file integrity or the absence of security advisories. The [regression map](regressions-v0.1.0.md) links reported fixes to release tests and explains where evidence is partial.

## External integrations

The [address ledger](external-sources-2026-12-21.csv) preserves a 21 December 2026 review of the [v0.1.0 integration inventory](https://github.com/kerbwire/kerb/blob/v0.1.0/docs/DEPLOYMENTS.md). It has a row per unique network and address, with supplemental implementation records kept separate. The source links let reviewers check current records. Current results can differ from the snapshot.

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

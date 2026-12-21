# Who controls Kerb?

The [comparison service](https://kerbfi.com/dashboard) compares prices without a wallet; it cannot sign receipts or move a visitor's funds. Non-custodial Robinhood Chain trading runs on the separate [trading service](https://trade.kerbfi.com) (`mode: "trade"`, `routingEnabled: true`, `0` Kerb execution fee, region-gated under `kerb-geo-2026-12-21`), and can be accessed directly from `kerbfi.com` / `www.kerbfi.com` when `CUSTOMER_ORIGIN_ENABLED=true`. Anyone can check live [service mode](https://trade.kerbfi.com/v1/health), [configuration and receipt signer](https://trade.kerbfi.com/v1/config), and [reproducible trade counters](https://trade.kerbfi.com/v1/stats).

## Release authority

This is an operator disclosure based on the GitHub and Railway membership records checked on 21 December 2026 UTC. The counts describe accounts. They must not be added together to estimate the number of people. The same person can hold roles across services. We do not publish individual developer identities.

| Role | Observed holders | Authority and limits |
| --- | --- | --- |
| GitHub organization owners | 2 accounts | The same two accounts administer the source repository and the public mirror. They can change code, workflows and permissions. |
| Mirror publisher | 1 GitHub App, Kerbwire Press | Mirrors checked public files and their history. Tagged releases and release records require approval from two enrolled owners. The installation has content and administration access on the selected mirror. The publishing jobs request short-lived content-write tokens. The bot is not an additional human reviewer. |
| Hosting workspace administrator | 1 account | Manages the production project and membership. |
| Hosting workspace members | 2 accounts | Can deploy and change service configuration under the [Railway workspace permissions](https://docs.railway.com/projects/workspaces). No additional direct project members were listed. |
| Public comparison service (`kerbfi.com`) | No signing key or fee wallet | [The comparison entry point](../scripts/information-server.ts) runs `DATA_ONLY=true` with no Kerb fee wallet or signing key. Served directly on Railway (`behindProxy=false`, extracting the rightmost valid `X-Forwarded-For` IP for rate limiting; placing Cloudflare in front requires `behindProxy=true` and `EDGE_ORIGIN_TOKEN` to read `cf-connecting-ip`). When `CUSTOMER_ORIGIN_ENABLED=true`, browser trade preparation and receipt recovery target `https://trade.kerbfi.com` directly. |
| Edge DNS, WAF & Worker receipt signer (`trade.kerbfi.com`) | 2 Cloudflare accounts (Domain Admin + Workers Admin) | Manage DNS, Cloudflare WAF, edge origin authentication, and the isolated receipt Worker (`RECEIPT_SIGNER=worker`, unfunded receipt-only EOA [`0x037595694273771780a245b85E746738109735c2`](https://robin.etherscan.io/address/0x037595694273771780a245b85E746738109735c2)). Fee is `0 bps` (no active fee recipient). Anyone with Workers deploy access could rotate or extract the unfunded receipt key, which cannot sign user swaps or move funds. |
| User signing authority | The user only | Kerb never receives a wallet’s recovery phrase or private key. Every approval, Permit2 signature, and swap is signed in the user’s wallet. |

**Can one person change what I see?** Yes. An authorized operator can replace the hosted application or change a setting. GitHub and hosting are separate. A green software check cannot establish that two people approved a change. Kerb does not claim a multisignature administrator, a mandatory deployment delay or protection against a privileged operator changing the code.

The counts exclude automated credentials and the providers’ own staff. Hosting group details could not be independently verified. The domain operator manages DNS and edge policy separately. Its complete membership was not part of this check. These observations describe the checked service and the stated date.

## Source and releases

After checks pass on the main branch, Kerbwire Press syncs the public source and README. The mirror omits internal operations, credentials and private-only changes. It uses a team identity and preserves recorded dates for published changes. [Early history](../HISTORY.md) was reconstructed. The prior snapshot commits and release tags remain reachable.

The checks run privately before publication. The public [CI recipe](ci.yml) shows the build and test commands for review. It is an example file. The mirror cannot edit public workflows with its source publication token.

The source mirror can lead the running service. Publishing code does not deploy a build, enable trading or approve a version. A tagged release requires a request and approval from different enrolled owner accounts on the same revision, plus verification of the public tree and running build.

## Limits on changes

[Configuration validation](../src/config/env.ts) rejects settings outside the [documented numeric bounds](DEPLOY.md#operator-limits). A maintainer can change these limits by editing the application. The public read-only profile does not start the trading worker. Pausing a separate trading deployment prevents new builds. It cannot cancel a transaction already signed by a user or revoke a token allowance.

Kerb has no project-owned smart contract or token in this source. [External integrations](DEPLOYMENTS.md) have their own operators. Issuers and venues may pause transfers, change implementations or restrict redemption. A source match for one contract does not verify its current administrator or any future implementation.

## Check a release independently

1. Download the source and `kerb-release.json` from the same [versioned release](https://github.com/kerbwire/kerb/releases).
2. Check the tag, source tree and public service using the [verification instructions](DEPLOY.md#verify-a-tagged-comparison-release). The service may have advanced since the release.
3. Compare the role disclosure with the active configuration. Treat a mismatch as a reason to stop and [report it privately](../SECURITY.md).

The host reports its image digest to the operator. The service reports its own build information. These checks help detect drift. They do not independently certify the host, the release process or any external contract.

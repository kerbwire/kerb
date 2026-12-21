# Reporting a security issue in Kerb

Use [GitHub’s private vulnerability report form](https://github.com/kerbwire/kerb/security/advisories/new). Include a minimal reproduction with synthetic data, the public snapshot commit, the expected behavior and the observed impact. Keep sensitive findings out of public issues, commits and pull requests.

Include the affected version or `/v1/health` commit, what you observed, and why it matters. Redact RPC URLs, account credentials, session data and any signed-but-unbroadcast material. Kerb staff will never need your seed phrase or private key. Do not test against user wallets, move funds or modify production data to demonstrate an issue.

If a production credential has leaked, notify the operator privately and rotate it promptly. If settlement or the transaction builder may be affected, the operator should pause new builds, preserve recovery by original transaction hash, and follow the [recovery runbook](docs/DEPLOY.md).

## Kerb authorities

Read [current release powers and anonymous holder counts](docs/CONTROLS.md) for both the comparison service (`kerbfi.com`) and the live trading service (`trade.kerbfi.com`). On live `trade.kerbfi.com`, `KERB_FEE_BPS=0` (no active fee wallet) and `RECEIPT_SIGNER=worker` uses the unfunded receipt-only EOA [`0x037595694273771780a245b85E746738109735c2`](https://robin.etherscan.io/address/0x037595694273771780a245b85E746738109735c2). The table below describes roles for trading deployments.

| Authority | Holder and allowed operations |
| --- | --- |
| User wallet | User only: signs the declaration, exact Permit2 permissions and swaps. Kerb cannot move or recover user funds. |
| Approval records | Scope approver signs and retains the originals. The on-call operator records or revokes approved region hashes. The application does not grant approval. |
| Operator ingress and `ADMIN_TOKEN` | On-call operator and backup: pause, unpause and manage approval records. Use named logins at private ingress and reconcile its logs with the application audit log, which records `admin`. Rotate the token on handoff. |
| Deployment and edge configuration | Release operator pins the image and configures edge, DB, RPC and routing; a second person reviews the digest, geography and activation. Neither role can sign user transactions. |
| Receipt signing and fee wallet | The observed deployment uses a dedicated Worker key for receipts and has no Kerb fee recipient. The code also supports other signing providers. Only the user’s wallet can sign the user’s swap. |
| Monitoring | On-call operator and backup. Separate read-only DB identity for status, history timestamps and audit action names; no wallet, receipt key, admin token or approval originals. The webhook credential is independent and scoped to incident delivery. |

## Deployment evidence

The [mainnet observation](docs/evidence/README.md#mainnet-trading) records trading and website settings separately. The [live status guide](docs/AUDIT.md#check-live-trading) explains how to interpret the two configurations. The historical comparison reviews below apply to the revisions they identify.

## Review history

- 21 December 2026 · Internal review of [v0.1.0](https://github.com/kerbwire/kerb/releases/tag/v0.1.0). The public source, serving revision and rebuilt browser files agreed. The host supplied the image digest. [Recorded checks and limitations](docs/evidence/README.md) include external source coverage and outstanding operator dependencies.

- 21 December 2026 · Internal, AI-assisted review of [the comparison snapshot](https://github.com/kerbwire/kerb/tree/28f9c52f654a118da7a829f4f9d9481a128dc36a). A clean rebuild matched the public HTML and entry scripts and styles. The dashboard, market API and read-only agent responses were checked against the same client. The service reported trading disabled and no receipt signer. Local tests used simulated accounts.
- This review did not establish production signing access, trading approval, customer usage or the deployed server image digest. No external security audit is claimed. [Review instructions](docs/AUDIT.md) describe how to reproduce the source checks.

## Accepted product limits

- An acknowledged preview is an estimate, not an independent valuation. Upstream feed, token restrictions, liquidity, stale or absent reference marks and chain reorganization can change the outcome. Minimum output and exact-input protections do not guarantee a fair price, execution or finality.
- A pause stops new build preparation, not already signed transactions or token allowances. User keys stay in the wallet. Recovery follows an existing hash; it must not issue a new swap.
- The off-chain API trusts the authenticated edge for geography, the operator for signed scope, and the receipt key for evidence. Use a separate private operator ingress and review authorities as in the release runbook.

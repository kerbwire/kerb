# Audit Kerb

[Open the dashboard](https://kerbfi.com/dashboard/compare) · [Deployment record](evidence/README.md#mainnet-trading) · [Control and access](CONTROLS.md) · [Release history](../CHANGELOG.md)

## Check live trading

Start with the public configuration links below. No wallet, funded transaction or private credentials are required. Record the time of your review because the operator can pause trading after a deployment.

| Question | Source | Interpretation |
| --- | --- | --- |
| Can the main dashboard connect to trading? | [kerbfi.com](https://kerbfi.com/v1/config) and [www](https://www.kerbfi.com/v1/config) | `customerTrading: true` enables the dashboard connection. The same response shows `mode: "data"` and `routingEnabled: false` because orders go to a separate host. |
| Is public routing enabled? | [Trading configuration](https://trade.kerbfi.com/v1/config) | Look for chain `4663`, `mode: "trade"`, `routingEnabled: true` and `testerMode: false`. If routing is false here, report it as disabled. An unavailable response leaves the status unconfirmed. |
| Who can use it? | [Customer selection](../frontend/src/customer.ts) · [Eligibility](../src/eligibility/gate.ts) · [Market coverage](MARKETS.md) | Each request still depends on eligibility and an available route. Reference-only stocks and other chains have no executable offer. |
| What has settled? | [Trading statistics](https://trade.kerbfi.com/v1/stats) · [Counter logic](../src/db/repo.ts) | Read `settledTrades` and `distinctWallets` on the trading host. The data host returns zeros by design. One wallet does not necessarily represent one customer. |
| What code is running? | [Website health](https://kerbfi.com/v1/health) · [Trading health](https://trade.kerbfi.com/v1/health) · [Source mapping](evidence/README.md#mainnet-trading) | Record both commit stamps, server and browser digests, and build times. The version label alone can cover multiple builds. |

A working price quote does not establish a completed swap. For a published receipt, compare the chain transaction and token transfers with the reviewed terms, inspect its status and verify the signature against the recorded signer. The counters include settlements with discrepancies. Keep private customer details out of reports. See [settlement verification](DEPLOY.md#independent-first-settlement-check).

## Identify the snapshot

The [public mirror](https://github.com/kerbwire/kerb) publishes checked source separately from deployment. Use the [observed public revision](evidence/README.md#mainnet-trading) for the dated production review. Earlier releases and the local setup describe comparison mode. A release link identifies a tagged snapshot. The service can change without a new tag.

## Reproduce the checks

Follow the [setup and tests](../README.md#run-it-locally) in a clean, isolated environment. The tests use local fixtures, embedded storage and temporary keys. Keep production credentials and real wallets out of the test environment. Capture the tool versions and command output with the commit ID.

| Review area | Where to look |
| --- | --- |
| Data sources | Compare the [registry](../src/config/registry.rhc.json), [canonical contract checks](../src/chain/canonical.ts) and [market pins](../src/markets/pins.json). Record the block and timestamp when comparing live data. |
| Accounting | Trace raw units through [conversion and rounding](../src/normalize/units.ts) and [the engine](../src/quote/engine.ts). Review buy and sell separately. |
| Authorization | Follow the [API](../src/api/app.ts), [regional gate](../src/eligibility/gate.ts) and [signed declaration](../src/eligibility/attestation.ts). The proxy supplies trusted request metadata. |
| Wallet approval | Compare the [builder](../src/build/builder.ts), [encoder](../src/build/encode.ts), [validator](../src/build/validate.ts) and [wallet](../frontend/src/wallet.ts). Trace recipients, deadlines, amounts and minimum output. |
| Settlement | Compare [database constraints](../migrations), [transaction tracking](../src/tracker/tracker.ts) and [signed receipts](../src/receipts/signer.ts). Follow recovery by original transaction hash. |
| External dependencies | Review [provider assumptions](MARKETS.md), [operator roles](../SECURITY.md#kerb-authorities) and [release configuration](DEPLOY.md). The hosted edge, vendor services, key management and external contracts operate separately. |

The [developer guide](DEVELOPMENT.md#reproduce-a-local-audit) includes optional coverage, mutation tests and an arithmetic model. Report those results separately. The model covers a subset of the accounting rules and cannot verify the deployed software.

## Report a finding

[Send a private report on GitHub](https://github.com/kerbwire/kerb/security/advisories/new). Include the public commit ID, affected component, expected and observed behavior, impact and a minimal local reproduction using synthetic data. Remove secrets and personal identifiers from attachments.

Review only local copies within the [applicable terms](../LICENSE). Do not probe live infrastructure, interact with other users' wallets, move funds or post sensitive findings publicly.

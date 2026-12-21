# Reviewing a Kerb snapshot

The [public mirror](https://github.com/kerbwire/kerb-audit) publishes snapshots selected by maintainers. Each publication contains the application, SDK, SQL migrations, build inputs, tests and supporting documentation. Private development history, publishing automation and original design masters stay outside the mirror.

Start from a public commit and record its ID. Use `git diff <earlier-commit> HEAD` between releases. A snapshot identifies the source you reviewed. Matching that source to a production service requires independent evidence about the build, deployed image and runtime configuration.

[Release and dependency evidence](evidence/README.md) · [Who controls releases](CONTROLS.md) · [Changes by version](../CHANGELOG.md)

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

[Send a private report on GitHub](https://github.com/kerbwire/kerb-audit/security/advisories/new). Include the public commit ID, affected component, expected and observed behavior, impact and a minimal local reproduction using synthetic data. Remove secrets and personal identifiers from attachments.

Review only local copies within the [applicable terms](../LICENSE). Do not probe live infrastructure, interact with other users' wallets, move funds or post sensitive findings publicly.

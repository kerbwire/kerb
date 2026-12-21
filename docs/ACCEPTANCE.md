# Release acceptance

Use the [live status guide](AUDIT.md#check-live-trading) to review production. The checks below cover separate deployment profiles and controlled acceptance work.

## Local data-only checks

Follow the [local setup](../README.md#run-it-locally) in a fresh checkout. Compare quotes for both TSLA issuers and reload a saved watchlist item. Confirm that trade actions are unavailable. Restart the service and verify persistence with [the database lifecycle tests](../test/db-lifecycle.test.ts).

## Trading checks

Keep routing disabled until the [release requirements](DEPLOY.md) are met. Retain approval records and associated transactions in restricted storage outside this repository. Require fresh evidence for each enabled listing and direction.

- Verify the selected wallet, issuer, chain and contract addresses independently. Resolve any wallet preview discrepancy before proceeding.
- Check the net amount, applicable fees, minimum output, expiry and recipient against the wallet review. Test stale quotes, rejected requests, pauses and revoked permissions.
- Match the original transaction to its canonical settlement and verify the signed receipt independently. Check positions and remaining allowances.
- Verify recovery from a restart and a delayed submission. Never retry a trade to recover a missing receipt.

Past limited tests do not establish coverage of every listing or authorize a release.

## Trade invariants

- **Accounting:** token and underlying shares are not interchangeable; fees and slippage round down, the buy fee is taken from the input, and the sell minimum protects proceeds after the fee. [`units.test.ts`](../test/units.test.ts) checks raw-unit bounds against integer inequalities; [`verify-money.smt2`](../scripts/verify-money.smt2) checks the integer and exact rational model, not runtime or chain behavior.
- **Wallet bounds:** chain, router, tokens, recipient, exact debit, minimum, disclosed fee and deadline must all match before sending; a failed exact simulation stops the send. See [`validate.test.ts`](../test/validate.test.ts) and [`wallet.test.ts`](../test/wallet.test.ts).
- **Admission:** applicable price-impact probe failure refuses the route at quote and build; a build also needs active regional approval and a matching declaration and must refuse on pause. See [`quote-safety.test.ts`](../test/quote-safety.test.ts), [`gate.test.ts`](../test/gate.test.ts) and [`api-flow.test.ts`](../test/api-flow.test.ts).
- **Reconciliation:** track the original hash, never re-send it; a canonical, validated settlement creates one receipt even under retries. See [`tracker-recovery.test.ts`](../test/tracker-recovery.test.ts), [`receipts.test.ts`](../test/receipts.test.ts) and [`postgres-smoke.ts`](../scripts/postgres-smoke.ts).

## Dashboard regression checks

Run these checks with synthetic accounts. Record the source revision, test names and results alongside the release.

| Scenario | Required result | Reproduction |
| --- | --- | --- |
| Public comparison | View-only mode cannot start a build or request wallet authorization. | [Data mode](../test/data-mode.test.ts), [wallet lifecycle](../frontend/tests/wallet-lifecycle.test.ts) |
| Market data changes | A stale or failed quote hides its amounts. Losing the chosen offer requires a new selection. | [Comparison](../frontend/tests/comparison.test.tsx), [refresh](../frontend/tests/quote-refresh.test.tsx) |
| User changes context | Changing ticker, amount, direction, account or network invalidates the previous review. | [Selection](../frontend/tests/quote-refresh.test.tsx), [wallet](../test/wallet.test.ts) |
| Wallet response lost | Retain the pending marker through reload. A saved approval cannot stand in for a swap. Retrying a saved request cannot issue a second send. | [Tracked builds](../test/tracked-builds.test.ts), [reconciliation](../test/tracker-recovery.test.ts) |
| Mismatched receipt | Verify signer, build, payload, transaction, amounts and fees. A mismatch prevents a settled result. | [Signed data](../test/client.test.ts), [receipt status](../frontend/tests/receipt-details.test.tsx) |
| Market coverage | Distinguish a missing external estimate from a native quote failure. Confirm the selected issuer on the agent review link. | [Markets](../frontend/tests/markets.test.tsx), [agent tools](../test/mcp.test.ts) |

Check the dashboard at 320, 390, 768 and 1440 pixels, including keyboard navigation to a ticker and back. Check search while the board loads and check interrupted transactions after a reload. Keep release evidence separate from live settlement approval.

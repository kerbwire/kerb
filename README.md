<p align="center">
  <img src="docs/art/kerb-comparison.png" alt="Kerb Agents. Compare issuers. One ticker at a time." width="100%">
</p>

<h3 align="center">Live on Robinhood Chain mainnet</h3>

<p align="center">
  Compare Robinhood Stock Tokens and Ondo tokens by the cost of one underlying share.<br>
  Eligible users can review a swap in the dashboard and sign it in their own wallet.<br>
  <strong>CA:</strong> <code>0xA5c0e877356Dc378D15DfA859305bc285F3da855</code><br>
  Kerb is independent of Robinhood Markets, Inc. No affiliation or endorsement is implied.
</p>

<p align="center">
  <a href="https://kerbfi.com/dashboard/compare"><strong>Open Compare</strong></a> &nbsp; · &nbsp;
  <a href="docs/AUDIT.md#check-live-trading"><strong>Verify live trading</strong></a> &nbsp; · &nbsp;
  <a href="https://trade.kerbfi.com/v1/config">Trading configuration</a> &nbsp; · &nbsp;
  <a href="https://trade.kerbfi.com/v1/stats">Settlement counts</a>
</p>

## Is trading enabled?

On 21 December 2026 at 20:41 UTC, **mainnet routing was enabled** for eligible users. The dashboard and trading API report their own routing settings.

| Public configuration | What to look for |
| --- | --- |
| [Dashboard](https://kerbfi.com/v1/config) · [www](https://www.kerbfi.com/v1/config) | `customerTrading: true` connects the browser to the trading API. The data server itself reports `routingEnabled: false`. |
| [Trading API](https://trade.kerbfi.com/v1/config) | `mode: "trade"`, `chainId: 4663`, `routingEnabled: true` and `testerMode: false`. Check this service for pauses, fees and the receipt signer. |

Availability depends on region, wallet and route. Read the [dated evidence](docs/evidence/README.md#mainnet-trading) for the deployed source and activity snapshot. [Trading activity](https://trade.kerbfi.com/v1/stats) counts recorded settlements.

<p align="center">
  <a href="https://github.com/kerbwire/kerb/releases"><strong>Release archive</strong></a> &nbsp; · &nbsp;
  <a href="#follow-a-quote"><strong>Trace a quote</strong></a> &nbsp; · &nbsp;
  <a href="#run-it-locally"><strong>Run locally</strong></a> &nbsp; · &nbsp;
  <a href="docs/AUDIT.md"><strong>Audit guide</strong></a> &nbsp; · &nbsp;
  <a href="sdk/README.md"><strong>SDK</strong></a> &nbsp; · &nbsp;
  <a href="https://github.com/kerbwire/kerb/security/advisories/new"><strong>Report privately</strong></a>
</p>

## Which price am I seeing?

[Browse markets](https://kerbfi.com/dashboard) or save a ticker to your local watchlist. Use **Issuer quotes** to compare the cost for a specific amount. **Reference only** shows the underlying share’s bid, midpoint, ask and observation time from Robinhood. These rows have no issuer comparison or order route. Coverage varies with the [source feed](docs/MARKETS.md#additional-share-prices).

## The $60 token costs more

Two issuers track the same stock. A token from A represents half a share. A token from B represents a whole share. Which costs less for the same exposure?

<a href="scripts/share-example.ts"><img width="100%" src="docs/art/share-price.svg" alt="A costs $60 divided by 0.50, or $120 per share. B costs $110 divided by 1.00, or $110 per share."></a>

**B costs $10 less per share.** These illustrative prices exclude fees and gas. [Run the example](scripts/share-example.ts) with the same conversion function Kerb uses for quotes.

Real quotes also depend on order size, available liquidity, fees and gas. When Kerb cannot price gas, it labels the missing cost and ranks routes by execution price alone. Issuer rights, redemption rules and transfer restrictions can differ even when the math matches. [Inspect the issuer data →](src/passport/issuers.ts)

## What can I verify?

[Verify the running build](docs/evidence/README.md#mainnet-trading) · [Who can change Kerb](docs/CONTROLS.md) · [Audit guide](docs/AUDIT.md) · [Reproduce a tagged comparison release](docs/DEPLOY.md#verify-a-tagged-comparison-release)

Kerb began in October 2026. The team reconstructed the [early development record](HISTORY.md) from surviving work. Those author dates mark milestones and source snapshots. Committer dates record the import. The reviews are internal. No independent security audit is claimed.

## Follow a quote

[Integration addresses and build settings](docs/DEPLOYMENTS.md) · Robinhood Chain examples on the explorer include [Universal Router](https://robin.etherscan.io/address/0x204FAca1764B154221e35c0d20aBb3c525710498) and [Permit2](https://robin.etherscan.io/address/0x000000000022D473030F116dDEE9F6B43aC78BA3).

The [source history](https://github.com/kerbwire/kerb/commits/main/) can advance independently of production. Start with [the observed build](docs/evidence/README.md#mainnet-trading) for a deployment review. Use a [release tag](https://github.com/kerbwire/kerb/releases) for the historical snapshot it identifies.

| Question | Implementation | Tests |
| :--- | :--- | :--- |
| Why is a reference price separate from issuer quotes? | [Directory](src/markets/reference-catalog.ts) | [Identity, freshness and isolation](test/reference-catalog.test.ts) |
| How does one token become shares? | [Issuer reads](src/issuers/conversions.ts) · [Unit math](src/normalize/units.ts) | [Rounding and conversions](test/units.test.ts) |
| Which routes qualify for comparison? | [Quote engine](src/quote/engine.ts) · [Route plans](src/venues/plan.ts) | [Price and impact limits](test/quote-safety.test.ts) |
| What stops a trade when approval expires? | [Eligibility checks](src/eligibility/gate.ts) | [Access and pause controls](test/gate.test.ts) |
| Can the wallet receive a different swap? | [Calldata checks](src/build/validate.ts) · [Wallet](frontend/src/wallet.ts) | [Payloads](test/validate.test.ts) · [Wallet review](test/wallet.test.ts) |
| What if the submission disappears? | [Tracker](src/tracker/tracker.ts) · [Receipt signer](src/receipts/signer.ts) | [Recovery](test/tracker-recovery.test.ts) · [Receipts](test/receipts.test.ts) |

> [!IMPORTANT]
> The local example below starts a comparison server. Production uses a separate [trading API](https://trade.kerbfi.com/v1/config). Its Kerb fee was zero at the recorded observation. Network and venue costs can still apply.

## Run it locally

Use **Bun 1.4.5**, **Node.js 24** and **pnpm 11.25.0**. From a clean checkout, install the locked dependencies and reproduce the example without a wallet.

```sh
bun --no-env-file install --frozen-lockfile --ignore-scripts
pnpm --dir frontend install --frozen-lockfile --ignore-scripts
bun --no-env-file scripts/share-example.ts
```

<details>
<summary><strong>Run the backend, wallet and interface checks</strong></summary>

```sh
git rev-parse HEAD
bun --no-env-file run typecheck
bun --no-env-file test
pnpm --dir frontend test
bun --no-env-file test ./frontend/tests/*.test.ts ./frontend/tests/*.test.tsx
pnpm --dir frontend build
```

The monitoring tests open a temporary loopback port. See [Audit guide](docs/AUDIT.md) for scope, limitations and reporting.

</details>

<details>
<summary><strong>Open the comparison dashboard</strong></summary>

```sh
pnpm --dir frontend build
DATA_ONLY=true ROUTING_ENABLED=false DATABASE_URL=pglite:./.data/kerb bun --no-env-file src/api/server.ts
```

Open [Compare TSLA](http://127.0.0.1:8787/dashboard/compare?ticker=TSLA). Kerb stores local history under `.data/kerb`. Live prices require access to external providers. The [health endpoint](http://127.0.0.1:8787/v1/health) works without a price feed.

</details>

## Where the quote can go

**Robinhood Chain** · The [registry](src/config/registry.rhc.json) lists 26 tokens covering 15 tickers. Eleven have both Robinhood and Ondo listings. Eligible users can review USDG swaps through Uniswap v3 and v4.

**Ethereum, Solana, BNB Chain and Base** · [Additional markets](docs/MARKETS.md) supply comparison prices only. Kerb does not bridge funds between networks.

**Apps and agents** · The [TypeScript SDK](sdk/README.md) surfaces partial results when providers fail. [Read-only MCP tools](docs/MARKETS.md#agent-examples) can open an issuer-specific review link. They cannot sign or broadcast a trade.

---

<p align="center">
  <a href="docs/DEVELOPMENT.md">Developer guide</a> &nbsp; · &nbsp;
  <a href="docs/ACCEPTANCE.md">Release checks</a> &nbsp; · &nbsp;
  <a href="SECURITY.md">Security</a> &nbsp; · &nbsp;
  <a href="LICENSE">Proprietary license</a> &nbsp; · &nbsp;
  <a href="frontend/licenses/README.md">Third-party notices</a>
</p>

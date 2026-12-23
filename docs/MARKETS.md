# Live comparison

Open [/dashboard/compare?ticker=NVDA](http://127.0.0.1:8787/dashboard/compare?ticker=NVDA). Start with the asset, side and amount. Select an issuer to inspect token units, fees and access. Open market details for Robinhood Chain history, depth and controls. A scenario is explanatory text only. It cannot change the network country, grant access, issue a declaration or send an order.

## Data sources

- The existing USDC-independent Robinhood Chain quote uses USDG and Uniswap. Only that path ever creates a reviewable route. The dashboard starts with 1,000 in information mode and 1 in trading mode.
- GET `/v1/markets?ticker=NVDA&side=buy&amount=1000` adds USDC-based quotes. Prices assume one dollar per stablecoin and exclude gas from the comparable amounts. Venue fees are already reflected in output. Gas is separate and may be unknown. The venues can observe different blocks and times. A gap above 3% is flagged in the interface for review. External quotes expire after 30 seconds and never enter build storage.
- [xStocks issuer registry](https://api.xstocks.fi/api/v2/public/assets/NVDAx) supplies the Solana mint and the Ethereum and BNB Chain contracts. The EVM rebasing balances already reflect the adjusted amount. Verify symbol and decimals independently by chain. Never apply a second multiplier on EVM. Match the underlying ISIN to the enabled registry. On Solana, verify Token-2022 ownership, identity, pause and effective [scaled UI multiplier](https://docs.xstocks.fi/developers/multipliers) on the mint and apply once. [Jupiter order](https://developers.jup.ag/docs/api-reference/swap/order) is queried without a wallet. No transaction is requested or forwarded. Optional server settings are SOLANA_RPC_URL and JUPITER_API_KEY.
- [Ondo's published addresses](https://docs.ondo.finance/addresses) supply Ethereum and BNB Chain contracts and Solana mints in src/markets/pins.json, checked on 22 December 2026. Compare the underlying ISIN and symbol to the existing registry. Ondo COIN is omitted because its ISIN differs. On Ethereum and BNB Chain verify token symbol and decimals and read the BNB synthetic shares oracle for the same instrument. On Solana require the pinned nine-decimal mint with the same identity, pause and scaling checks used for eight-decimal xStocks.
- Compare each network independently. Bind every response to its currency, token and exact input. Use [KyberSwap route summaries](https://docs.kyberswap.com/kyberswap-solutions/kyberswap-aggregator/aggregator-api-specification/evm-swaps) on Ethereum, BNB Chain and Base. [Binance-Peg USDC](https://bscscan.com/token/0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d) has 18 decimals. The other comparison networks use [native USDC](https://developers.circle.com/stablecoins/usdc-contract-addresses) with six. A nominal dollar comparison does not account for peg risk.
- Base is limited to the six-decimal [Maple syrupUSDC vault share](https://github.com/aave-dao/aave-address-book/blob/main/tokenlist.json). Its contract and precision are pinned offline. No Base RPC is configured. Price one vault share directly and leave total gas unknown because L1 fees can be separate. No supported Base stock deployment was found in the issuer lists. No bridging or execution is enabled.
- When both prices are available, XAU compares PAXG and XAUt per troy ounce. syrupUSDC is a Maple vault share and USDY is an Ondo yield token. They are separate instruments. Credit prices represent secondary market quotes, not a redemption value or yield forecast. An unavailable source returns a null result, never a simulated price.

## Additional share prices

In information mode, GET `/v1/reference-catalog` and the SDK’s `referenceCatalog()` return a separate, read-only directory. The dashboard combines this directory with the existing issuer markets. Use the issuer filter to select **Issuer quotes** or **Reference only**. Open a price-only row to see the underlying bid, midpoint, ask and time in UTC. You can save it to Watchlist. The number of rows can change as instruments become available.

The server matches active entries in [Robinhood’s directory](https://api.robinhood.com/rhj/assets) with [bulk prices](https://api.robinhood.com/rhj/prices) by ticker and Robinhood Chain deployment. It excludes reserved symbols, identifiers and deployments. Per the [price feed documentation](https://docs.robinhood.com/chain/stock-token-apis/), the USD bid and ask describe the underlying share. We average them for the midpoint without applying a token multiplier. The server shares requests across visitors for 20 seconds. The dashboard refreshes every 30 seconds while visible.

Each entry has `referenceOnly: true` and a price or `null`. Invalid or missing prices leave the name searchable. Observations at least 90 seconds old and trading halts are flagged. If the directory cannot be loaded, existing issuer markets remain available. The endpoint accepts no parameters and is disabled in trade mode. It does not add listings to `/v1/assets` or enable comparisons, review links, approvals, builds or trades for these symbols.

## Release checks

Keep DATA_ONLY=true and ROUTING_ENABLED=false for a comparison deployment. Before any release, review data redistribution terms, provider quotas, market availability and the placement of financial promotions. Use dedicated endpoints for production. Keep the origin private and overwrite all location and origin authentication headers at the trusted edge. Configure the real jurisdiction approvals in accordance with [the release guide](DEPLOY.md). No jurisdiction is preapproved by this change.

The server requires a known country from the trusted edge, an active routing approval covering that country, no applicable issuer exclusion, a matching signed declaration, routing switches and a working signer. Tester wallets also require a matching edge location outside the offline tests. The existing shared exclusion set applies conservatively to both Robinhood Chain issuers. Approval is checked again when refreshing and finalizing a build. Historical transaction reporting remains available after routing is paused. The country signal does not verify residency, legal status, beneficial ownership or identity. Where additional checks are needed, leave routing off until they are in place. These controls only apply to Kerb.

## Agent examples

Send these tool calls through the same Kerb MCP endpoint as the other read-only tools.

```json
{"name":"kerb_compare_markets","arguments":{"ticker":"NVDA","side":"buy","amount":"1000"}}
```

```json
{"name":"kerb_prepare_review","arguments":{"ticker":"NVDA","side":"buy","amount":"250","issuer":"ondo"}}
```

Use the explicitly requested issuer, either robinhood or ondo. Resolve reviewPath against your trusted Kerb origin. The link includes the amount, asset, side, issuer and token address in the URL, which may be saved in browser history. It carries no wallet identity, stored quote ID, signing data or access grant. Kerb checks the listing and fetches a fresh price when the user opens it. Quotes can change. Review links work in data mode, where no transaction can be built. Only the normal wallet flow on an approved trading installation can continue past review.

## Reproduce the local data preview

Public RPC endpoints may throttle requests. For the local check the following process-only settings worked with the server and the read-only registry check. Use dedicated endpoints before launch.

```sh
export RHC_RPC_URL=https://rpc.mainnet.chain.robinhood.com
export BSC_RPC_URL=https://bsc-dataseed.bnbchain.org
export ETH_RPC_URL=https://ethereum-rpc.publicnode.com
export DATA_ONLY=true ROUTING_ENABLED=false
bun --no-env-file scripts/verify-chain.ts --check
DATABASE_URL=pglite:./scratch/live/preview-db RECORDER_INTERVAL_S=180 RUN_WORKER=false bun --no-env-file src/api/server.ts
```

### Information service freshness

The comparison-only profile groups Ondo conversion reads across enabled listings once per network. It shares those results for up to 25 seconds from request start, including any failures. Unavailable or nonpositive primary data, a failed configured cross-check, or conflicting values leave the affected listing unavailable. The conversion timestamp reflects when the shared read began. Trading and fresh build validation continue to use direct reads.

### When an external estimate is unavailable

The data-only service shares per-venue queues between the HTTP comparison and the read-only MCP tool. Per running server process, up to four distinct requests per venue can be active or waiting. Route requests start at least 375 milliseconds apart to stay within [KyberSwap’s public request limit](https://github.com/KyberNetwork/kyberswap-documentation/blob/main/developer-guide/start-here/rate-limits-and-client-id.md). Other traffic or a provider outage can still leave prices unavailable. Each offer has an eight-second response budget.

For up to three seconds from request start, an identical network, token, direction and amount can reuse a validated estimate with its original timestamps. The service remembers a successful symbol and precision check for up to 20 seconds, separately from Ondo conversion reads. A throttle clears that venue’s recent estimates across its networks. It honors a usable `Retry-After` and otherwise pauses for a minute on HTTP 429 or 503. A future visitor request can resume the comparison after that pause. There is no background retry. The other venue can still report results.

The server records a fixed diagnostic category for a failed metadata or venue check, at most once per category per minute per process. This event contains no URL, provider response, search term, visitor ID, token, amount or wallet. A quiet log does not prove that an estimate is available.

Missing prices stay unavailable. No cached estimate can become a transaction. These limits apply to comparison mode only and do not change transaction-time validation.


# Kerb AI

Kerb AI is an optional dashboard dialog. The information server interprets one question at a time with Claude Opus 5.6 through PPQ. The browser gets fresh, size-specific estimates from the existing same-origin quote and comparison endpoints. The model has no tools, wallet access, signing capability or transaction path.

## Configuration

Keep the feature off on the trading service. Configure only the data service.

| Server setting | Value |
| --- | --- |
| DATA_ONLY | true |
| ROUTING_ENABLED | false |
| KERB_AI_ENABLED | true |
| PPQ_API_KEY | Inject a server secret at runtime |
| KERB_AI_DAILY_LIMIT | Defaults to 100 requests per UTC day per process |

Never use a Vite variable, query parameter, browser storage or a checked-in environment file for the credential. The client receives only a Boolean capability from the information server. If the public website also selects the separate trading service, comparisons for Kerb AI stay on the information server. The trading API cannot enable the assistant.

The public edge must allow same-origin JSON POST requests to the exact path /v1/ai without a query. Keep existing origin authentication, IP and country handling. Keep request bodies out of logs and traces. The endpoint rejects cross-origin browser traffic. An Origin header alone does not authenticate users. There are six requests per minute per client with a full initial bucket, three simultaneous calls per process, and a per-process daily counter. A restart resets the daily counter. Set a PPQ account spending limit and edge quotas before a public rollout, especially with multiple replicas.

The upstream is fixed to https://api.ppq.ai/v1/chat/completions and anthropic/claude-opus-5.6. No silent model substitution, retries or alternate upstreams. The provider call times out at 35 seconds. A valid response is a constrained lookup or short text. Unsupported responses and malformed results fail with a generic message. No AI prices are used in comparison cards.

## Local verification

Build the frontend and serve it with the API. With the settings above in the server environment, use a local database and keep the worker and recorder off for a short smoke check.

~~~sh
pnpm --dir frontend build
DATABASE_URL=memory RUN_WORKER=false RUN_RECORDER=false bun --no-env-file src/api/server.ts
~~~

Open /dashboard?ai=1 on the local API port. Opening the panel and choosing an example incur no AI call. Sending a question incurs one. Ask whether a $1,000 budget covers three Apple shares. Expand the issuer breakdown and ask the same question on Solana. A quote may be unavailable or expire. Refresh uses the market APIs directly.

Only the submitted question and the preceding question and structured response, if any, are shared with PPQ as conversation content. The provider also receives public product instructions and the enabled ticker list. Never submit sensitive information. The application does not persist conversations. Reload clears recent questions. Provider policies may apply.

## Alerts

A user must explicitly create a share alert from a fresh quote with known network cost. Alerts use the exact output in share equivalents, before network costs, assuming stablecoins at par. Displayed prices are rounded. The threshold is indicative because execution depends on size. Missing, stale or flagged estimates cannot trigger an alert.

This browser stores up to four share alerts independently of reference-price alerts. A visible dashboard checks each approximately once a minute, including while the dialog is closed. No model calls are involved. A new observation for the same asset, ISIN, budget, issuer and network must meet the target. Each alert fires once. History and alerts lets the user inspect and remove alerts. Checks stop while the dashboard is hidden or closed. Storage restrictions can limit saved alerts to this tab.

## Rollback

Disable KERB_AI_ENABLED and restart the information service. Existing quote APIs and trading controls are unchanged. The AI endpoint returns 404, the navigation entry disappears on reload, and saved share rules remain local until removed.

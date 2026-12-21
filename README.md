# Kerb

Kerb compares tokenized stocks by the cost of one underlying share. On Robinhood Chain, it can prepare a USDG swap through Uniswap v3 or v4 for the user to review and sign in their wallet.

**The default configuration is read-only.** Keep `DATA_ONLY=true` and `ROUTING_ENABLED=false` until the [release checks](docs/DEPLOY.md) and regional approval requirements are met.

The Robinhood Chain catalog covers 26 listings across 15 tickers. Robinhood and Ondo both cover AAPL, NVDA, TSLA, SPY, QQQ, META, GOOGL, MSTR, CRCL, SPCX and GME. Robinhood also covers AMZN, MSFT, COIN and PLTR. Quote availability depends on the configured providers and market conditions.

[Project history](HISTORY.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Market data](docs/MARKETS.md) · [TypeScript SDK](sdk/README.md)

## Live comparison

[Compare across networks](docs/MARKETS.md) adds 15 Solana xStocks, 14 Ethereum Ondo listings, two gold tokens and two yield or credit products to the Robinhood Chain catalog. Use `GET /v1/markets` for the additional read-only quotes. Only the existing Robinhood Chain flow can prepare wallet transactions in an approved deployment.

## Developer SDK

Build the [local TypeScript package](sdk/README.md) with `bun run sdk:pack`. Import the generated archive in a browser or Node project. Its compare method returns the Robinhood Chain and comparison-only results separately. No package has been published.

## Run it locally

Use Bun 1.4.5, Node.js 24+ and pnpm 11.25.0. Run from the repository root:

```bash
bun install --frozen-lockfile --ignore-scripts   # Bun 1.4.5
test -f .env || cp .env.example .env    # PGlite; no credentials needed for information mode
pnpm --dir frontend install --frozen-lockfile --ignore-scripts  # pnpm 11.25.0, Node 24+
bun run web:build
bun run start                       # http://127.0.0.1:8787
```

Open [Compare](http://127.0.0.1:8787/dashboard/compare?ticker=TSLA) for the integrated UI. The first start creates and migrates `.data/kerb`; keep that directory to retain local history. `GET /v1/health` and `GET /v1/assets` work without market feeds; live quotes require network access. The default server listens on loopback, does not send transactions and starts with routing off.

Useful scripts:

```bash
bun test                           # offline backend/client/wallet regressions
bun scripts/quote-smoke.ts TSLA buy 1       # live comparison quote (read-only)
bun scripts/simulate-mainnet.ts             # every configured route via eth_call; no broadcast
bun scripts/verify-chain.ts --check         # confirm the committed registry without rewriting it
bun scripts/admin.ts pause|unpause|gate:list|gate:add|gate:revoke
```

Review the [acceptance checklist](docs/ACCEPTANCE.md), [release and recovery guide](docs/DEPLOY.md) and [security responsibilities](SECURITY.md) before deployment.

## Reproduce a local audit

Use a clean checkout of the revision under review and the [release checks](docs/DEPLOY.md#2-build-and-identify-one-candidate-no-ci-required). Server-side audit scope: `src/` (REST/admin, MCP, quotes and feeds, wallet payloads, settlement, receipts and client), `migrations/`, `scripts/`, and the release, package and lockfile configuration. `test/` supplies behavioral evidence. Frontend UI and external contracts, issuers, RPCs, KMS and hosting are not audited code; none of their assurances follow from a local pass.

```bash
bun --no-env-file test --coverage --coverage-reporter=lcov ./test
sh scripts/verify-money.sh  # Z3 4.15.4; exact arithmetic model only
npm exec --ignore-scripts --yes --package=@stryker-mutator/core@10.1.1 -- stryker run --concurrency 6
```

Stryker mutates the complete unit, swap encoder and calldata validator modules; report its raw result, not a claim about the entire backend. The Z3 model does not prove the TypeScript implementation, Decimal.js precision or execution on chain; the [trade invariants](docs/ACCEPTANCE.md#trade-invariants) link the separate implementation tests. Both package managers apply a 72-hour cooldown to new resolutions. Frozen installs keep reviewed versions pinned; Bun does not recheck the age of versions already in the lockfile.

## What the information product offers

- **Catalog** (`GET /v1/assets`, MCP `kerb_list_assets`): the deployment's `ENABLED_TICKERS` subset of the RHC registry. Optional `class`, `chain`, `routeMode` and `tier` filters use the original specification's values; invalid values are rejected and valid categories with no configured listings return an empty list. `dex_route` describes configured pool paths and `T1` is the roadmap issuer tier, not proof that a quote is available, a jurisdiction is eligible, or mainnet execution has been accepted. `DATA_ONLY` disables trading without relabelling those categories.
- **Board** (`GET /v1/board`): every ticker × issuer, price per real share to buy and sell about $100, vs the Robinhood reference. For lower trading limits, the board and price history use a smaller quote size, reported as `probeUsd` on the board.
- **Depth ladder** (`GET /v1/depth/:ticker`): price per share at $100 / $1k / $10k per issuer, showing where size can actually trade.
- **Premium history** (`GET /v1/history/:ticker`, `/stats`): the board is recorded every minute. Charts and per-session stats (regular / off-hours / weekend) show how far each token drifts from the real share.
- **Token passports** (`GET /v1/tickers/:ticker/passports`): what each token actually is. Issuer model (how dividends and splits reach holders), live shares-per-token, supply on chain, issuer controls, restricted regions, the Chainlink feed and the routes Kerb uses, each with a source.
- **Corporate actions** (`GET /v1/corporate-actions`): Robinhood's dividends and splits plus the multiplier and shares-per-token changes Kerb observes on chain, each explained for both token models.
- **Keyless MCP server for AI agents** (`POST /mcp`, Streamable HTTP, no auth). It has 11 read-only tools including comparisons and human review links. The full list is `kerb_list_assets`, `kerb_resolve_ticker`, `kerb_board`, `kerb_best_price`, `kerb_depth`, `kerb_premium_history`, `kerb_premium_stats`, `kerb_passport`, `kerb_corporate_actions`, `kerb_compare_markets`, `kerb_prepare_review`. See [agent examples](docs/MARKETS.md#agent-examples).

The React/Vite UI lives in `frontend/`: `/dashboard`, `/dashboard/compare?ticker=TSLA`, `/dashboard/watchlist` and `/dashboard/receipts`. Development uses `bun run dev` on port 8787 plus `pnpm --dir frontend dev` on port 5187; Vite proxies `/v1` and `/mcp` to the API. The built UI is served by Hono from `frontend/dist` on the API origin.

Example MCP call:

```bash
curl -X POST http://localhost:8787/mcp -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"kerb_best_price","arguments":{"ticker":"TSLA","side":"buy","amount":"250"}}}'
```

Add it to an MCP client (Claude Desktop, Claude Code and others) as a Streamable HTTP server at `https://<your-domain>/mcp`.

## Modes

| | `DATA_ONLY=true` (launch) | `DATA_ONLY=false` + `ROUTING_ENABLED=true` (later) |
|---|---|---|
| Board `GET /v1/board`, comparison `GET /v1/quote`, assets | ✓ | ✓ |
| Wallet connect, declaration, build mutations | hidden; declaration and build mutation endpoints return 404 | ✓, behind the legal gate |
| Existing build status and signed receipt retrieval | available, read-only; no new trading actions | ✓ |
| Kerb fee in quotes | 0 | `KERB_FEE_BPS` |
| Needs fee wallet, KMS key | no | KMS; fee wallet only with nonzero fees |
| Sanctioned regions | public data APIs blocked through trusted edge | public data APIs and builds blocked |

## How a trade works (trading mode)

1. **Compare.** `GET /v1/quote` reads each issuer's live shares-per-token (Robinhood `uiMultiplier()`, Ondo `getSValue()`). It quotes verified pool routes and converts once to underlying shares. Fee and gas-priced all-in scores are used when available; missing ETH/USD leaves all-in costs unavailable and execution-price-only ordering is disclosed. Broken, high-impact or off-reference routes are refused with reasons.
2. **Declare.** The wallet signs an EIP-712 declaration (not a US person, not in an excluded region). It must match the edge-reported country.
3. **Gate.** A build needs all of these: `ROUTING_ENABLED`, no operator pause, a legal-gate row covering the region, and a valid declaration.
4. **Approve and permit.** The wallet approves exactly the trade amount to Permit2 (never unlimited), then signs a 30-minute Permit2 message.
5. **Build.** Kerb encodes and simulates the router call. The API and wallet UI check the reviewed amounts, recipients, route, minimum, fee and deadline before accepting the payload. The UI pins the chain, tokens and contracts locally; quote pricing and conversion are still supplied by the API and must be reviewed.
6. **Sign and track.** The wallet signs and broadcasts, and the client reports the hash. Kerb accepts it only if the on-chain transaction matches the payload hash. The worker tracks inclusion, replacement and drops, reconciles actual transfers from the logs, and issues a signed receipt.

Kerb never accepts or stores a private key or seed phrase. Request bodies that look like one are refused.

## Layout

```
src/config      constants (verified addresses), env, registry (+ registry.rhc.json, generated)
src/normalize   branded unit math: the only place a multiplier is applied
src/issuers     live shares-per-token reads (Robinhood, Ondo)
src/marks       reference prices (Robinhood /rhj, Chainlink on RHC)
src/venues      route plans + on-chain quoting (v3 QuoterV2, V4Quoter)
src/quote       comparison engine
src/eligibility region rules, EIP-712 declaration, execution gate
src/build       Universal Router encoding, independent validator, build service
src/tracker     submission intake, confirmation worker, reconciliation, receipts
src/receipts    receipt signing (env key in dev, AWS KMS in production)
src/api         Hono app, key-material firewall, server
src/client.ts   browser-safe typed REST client and receipt integrity verification
frontend/       React/Vite UI, using the same-origin API
scripts/        verify-chain, simulate-mainnet, quote-smoke, admin
migrations/     SQL
```

## Scope

Execution is limited to approved Robinhood Chain routes. The other networks support comparison only. The SDK and MCP tools cannot sign transactions or move funds.

## License

Original Kerb materials are proprietary. See [LICENSE](LICENSE) and the [third-party notices](frontend/licenses/README.md).

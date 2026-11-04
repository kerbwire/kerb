# Stage 1: route verification (4 Nov 2026)

Everything below was read from live Robinhood Chain mainnet (chain ID 4663), Ethereum mainnet, Robinhood's public token API, or the deployers' own docs. Re-run it any time:

```bash
bun scripts/verify-chain.ts --check     # verify the committed registry still holds
bun scripts/simulate-mainnet.ts         # execute every route via eth_call on live state (nothing sent)
bun scripts/quote-smoke.ts              # print live comparison quotes
```

## Update (later on 4 Nov 2026): 15 tickers, 11 with two issuers

- **Ondo's BNB Chain oracle** (`0xF4Fd8a1B412633e10527454137A29Db7Aa35F15e`) publishes sValue for every Ondo token Kerb lists. It is now the primary source. Where the Ethereum oracle also carries an asset (TSLA, SPY, QQQ), the two must agree exactly or the read is refused.
- **Independent conversion check:** every Ondo StablePair pool trades 1 Robinhood token for `uiMultiplier / sValue` Ondo tokens, within 1–3 bps (GME 25 bps). That confirms the bridged tokens on Robinhood Chain share the oracle's sValue, and that Kerb's normalization is right.
- **Mixed v3 → v4 routes:** USDG reaches the Robinhood token through a v3 pool, then the Ondo StablePair through v4. This makes Ondo tokens routable where USDG liquidity is only on v3 (MSTRon, CRCLon, and better GMEon). The live simulation runs **100/100 routes** (buy and sell, every listing, including 48 mixed).
- **Ondo addresses** match Ondo's official GM token list (linked from docs.ondo.finance/addresses).

## Result (first five tickers)

| Ticker | Robinhood token | Ondo token | Two-issuer comparable? |
|---|---|---|---|
| TSLA | ✓ | ✓ TSLAon (sValue 1.0) | **Yes** |
| SPY | ✓ | ✓ SPYon (sValue 1.00947) | **Yes** |
| QQQ | ✓ | ✓ QQQon (sValue 1.00408) | **Yes** |
| AAPL | ✓ | AAPLon exists, but its sValue isn't on Ondo's Ethereum oracle | Robinhood only |
| NVDA | ✓ | NVDAon exists, same gap | Robinhood only |

The live simulation ran **16/16 routes successfully**: buy and sell for every executable listing, through the deployed Universal Router with real Permit2 signatures and Kerb's fee commands.

## Contracts (verified)

| What | Address | How verified |
|---|---|---|
| Universal Router 2.1.2 | `0x204FAca1764B154221e35c0d20aBb3c525710498` | Uniswap supported-chains page; bytecode on chain; live execution |
| Permit2 | `0x000000000022D473030F116dDEE9F6B43aC78BA3` | bytecode |
| v4 PoolManager / V4Quoter / StateView | `0x8366…0951` / `0x8dc1…8f94` / `0xf333…673b` | Uniswap v4 deployments page |
| v3 Factory / QuoterV2 | `0x1f7d…2efa` / `0x33e8…a9e7` | Uniswap v3 Robinhood Chain page |
| USDG | `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168` | `symbol()`=USDG, `decimals()`=6 |
| Ondo StablePair hook | `0xd061f665d1c4816787fceaa168fa66c59d3abcc0` | Uniswap routing allowlist; pools found via `Initialize` events |
| Ondo SyntheticSharesOracle (Ethereum) | `0x9BC39DB6fbB44B91a48b8D5A6C208B82B1741bE6` | ABI from Sourcify: `getSValue(asset) → (uint128, bool)` |
| Chainlink equity feeds (RHC) | AAPL `0x6B22…2cD0`, NVDA `0x379E…9F15`, TSLA `0x4A11…7C38`, SPY `0x3197…f6A`, QQQ `0x8090…C2ae` | Chainlink's feed directory; `description()` matches |

Per-ticker token and pool addresses are in [`src/config/registry.rhc.json`](../src/config/registry.rhc.json).

## Corrections to the original specs

- **Several addresses in `Kerb_Backend.md` were wrong.** Its [ORD] list mapped META to AMZN's address, among other errors, and three of its five Chainlink feed addresses don't match Chainlink's official list. Kerb now takes token addresses only from Robinhood's `/rhj/assets` API, cross-checked against `symbol()` and `uiMultiplier()` on chain.
- **The full Robinhood token list is available.** `GET api.robinhood.com/rhj/assets` returns all 203 tokens, with multiplier, status and per-session trading flags, and needs no key.
- **Robinhood's API gives multiplier-adjusted prices.** `/rhj/prices/{sym}` returns underlying bid/ask per *share* plus `tokenBid`/`tokenAsk` per *token*. The ratio between them is the multiplier, which makes a good cross-check.
- **Ondo's conversion is now known.** The shares-per-token value is `getSValue(ethereumTokenAddress)` on Ethereum. The token contract on Robinhood Chain has no such function. Kerb assumes each bridged token on Robinhood Chain has the same sValue as the Ethereum original (see the action items).
- **Ondo tokens enforce a compliance check on transfers** (`compliance()` on the GMToken implementation). Kerb simulates every build from the user's own address, so a refused recipient appears as a clean simulation failure before anything is signed.
- **Universal Router 2.1.2 changed the input layouts.** `V3_SWAP_EXACT_IN` and the v4 `ExactInputParams` now carry a `minHopPriceX36` array. Older SDK encodings would revert.
- **Many pools are junk.** There are launchpad pools with 50–99% fees, broken prices and unreviewed hooks. Kerb routes only hookless USDG pools with fees of 1% or less that were within 3% of the reference price at verification time. The one exception is the Ondo StablePair hook, used for the Ondo hop. Every quote re-checks the price against the live reference.

## Liquidity snapshot (USDG, at a $100 probe, 4 Nov 2026)

The best hookless pool per ticker was within 1–36 bps of Robinhood's per-token ask: AAPL v3 0.05% (−1 bps), NVDA v4 0.01% (5), TSLA v3 0.05% (36), SPY v4 0.01% (1), QQQ v3 0.05% (7). At $500, the Ondo QQQ route already exceeds the 100 bps impact cap and is refused. That's the system working as designed.

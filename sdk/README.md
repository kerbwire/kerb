# Kerb TypeScript SDK

Install the local archive with npm install and its absolute file path. This ESM package targets browsers with fetch and Node 24+. Use a Kerb API origin you trust. For a browser, use the same origin as the API.

```ts
import { kerb } from '@kerb-rh/sdk';

const api = kerb('http://127.0.0.1:8787');
const comparison = await api.compare({ ticker: '$NVDA', side: 'buy', amount: '1000' });
console.log(comparison.robinhoodChain?.routes, comparison.otherMarkets?.offers);
console.log(comparison.unavailable);
```

Amounts are strings. For buys, compare USDG on Robinhood Chain and USDC elsewhere at dollar parity before network costs. Sells use units of the underlying asset. A null offer result means unavailable. Check each expiry and gas estimate. The additional assets XAU, syrupUSDC and USDY only have read-only offers. A ticker suffix resolves the underlying comparison, never an instruction to trade.

Use assets(), board(), history(), passports(), depth(), corporateActions() and markets() for individual data reads. Only quote() can produce a Robinhood Chain quote with route IDs. The backend may save quotes in trade mode. The SDK has no private-key handling, signing, automatic routing or sending. Only route a wallet request after rechecking config(), eligibility(), expiry, chain, contract, recipient, fee and minimum output against the user's explicit review. Never sign unverified server payloads. Verify signed receipts against an independently trusted signer with verifyReceipt(). A reported transaction hash does not prove settlement.

Build from a source checkout using `bun run sdk:pack` at the repo root. The resulting tarball is a local evaluation build, subject to the included license. It has not been published.

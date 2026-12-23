import { localize } from './locale';
import type { ApiConfig } from '../../src/client';
import { isMainTradingSite } from './customer';
import { accessMode } from './components/accessMode';
import { ReleaseCheck } from './components/ReleaseCheck';
import { Navbar, Footer } from './components/shared';

const sections = [['resolve', 'Resolve'], ['price', 'Price & normalize'], ['rules', 'Eligibility'], ['route', 'Route & receipt'], ['agents', 'API & MCP'], ['verify', 'Verify release'], ['fees', 'Fees'], ['market', 'Market data'], ['contact', 'Help']];

export function DocsPage({ path, config }: { path: string; config?: ApiConfig | null }) {
 const privacy = path.startsWith('/privacy'), terms = path.startsWith('/terms'), notFound = path.startsWith('/not-found');
 const mode = accessMode(config);
 const data = mode === 'data', routed = mode === 'routed';
 const trade = config?.mode === 'trade';
 const mainSite = trade && isMainTradingSite();
 const catalog = data || mainSite;
 const services = mainSite && <p>You stay on this site. The market data service supplies the reference catalog, price history and market comparisons. The trading service at <code>trade.kerbfi.com</code> handles supported listings, trading settings, access checks, trade quotes, wallet requests and receipts.</p>;
 const access = data ? 'The public dashboard is view only.'
  : routed ? 'Trading depends on your region, wallet and the selected route.'
  : mode === 'closed' ? 'Public trade preparation is unavailable here.' : 'Trading status is unavailable.';
 const preparation = data ? 'Disabled on the public dashboard' : routed ? 'Subject to eligibility and route checks'
  : mode === 'closed' ? 'Unavailable to the public' : 'Status unavailable';
 const eligibility = 'Kerb checks the detected country, regional restrictions and service status. A trade also requires a matching wallet-signed declaration that you are outside excluded jurisdictions and are not a US person. A declaration alone does not establish eligibility.';

 return <><Navbar config={config} /><main id="main" className="docs-layout">
  <aside className="docs-nav"><span className="eyebrow">THE KERB FIELD GUIDE</span>{sections.map(([id, label]) => (data || id !== 'verify') && <a key={id} href={'/docs#' + id}>{label}</a>)}<a href="/dashboard">{localize("Open console")}</a><a href="/">Back home</a></aside>
  <article className="docs-content">
   {privacy ? <>
    <span className="eyebrow">KERB AGENTS</span><h1>Privacy and<br /><em>your data.</em></h1>
    <p className="doc-lead">{access} This browser stores your watchlist and saved trade references.</p>
    <section><h2>On your device</h2>
     <p>Each hostname has separate local storage. {mainSite && 'For example, kerbfi.com and www.kerbfi.com keep separate lists. '}Saved references can include transaction hashes and unresolved wallet requests. {trade && 'Session storage can remember the wallet provider, address and network. '}Clearing browser data removes local copies. It does not erase server records or public blockchain activity.</p>
     <p>Keep trade references and downloaded records private. Never enter a private key or recovery phrase into Kerb.</p>
    </section>
    {config?.kerbAi && <section id="kerb-ai"><h2>Kerb AI</h2>
     <p>When you send a question, Kerb shares it and the previous exchange in this conversation with PPQ for processing by Claude Opus 5.6. Provider retention policies may apply. Leave out personal details, wallet addresses and credentials.</p>
     <p>Chat history stays in page memory and clears on reload. Kerb reads market data separately. It does not attach your wallet or saved lists to AI requests. Quote alerts are stored in this browser and checked on a visible dashboard. You can remove them in Kerb AI.</p>
    </section>}
    <section><h2>What the service receives</h2>
     {services}
     <p>The site receives market requests and uses IP and country information for rate limits and region checks. Hosts and data providers may keep access logs.</p>
     {!data && <p>In trading mode, Kerb receives your wallet address for access checks and your signed region declaration for trade preparation. Records can include quotes, country, a hash of the declaration signature, trade details, reported transaction hashes and signed receipts.</p>}
    </section>
   </> : terms ? <>
    <span className="eyebrow">KERB AGENTS</span><h1>Know the<br /><em>limits.</em></h1>
    <p className="doc-lead">{access} Market information is not a recommendation or an issuer endorsement.</p>
    <section><h2>Quotes and risks</h2>
     <p>Quotes can expire or change with liquidity and trade size. An estimate does not guarantee an execution price. Holding a token does not necessarily confer shareholder rights.</p>
    </section>
    <section><h2>Trading access</h2>
     {routed ? <><p>{eligibility}</p><p>You control your wallet. Kerb prepares the transaction. Your wallet signs and sends it. Token approvals and swaps can each incur a network fee, even if a transaction fails.</p></>
      : <p>Comparing prices does not grant trading access. {data && 'Trading is disabled on the public dashboard.'}</p>}
     <p>A signed receipt records the observed outcome. It does not establish that the price was fair.</p>
    </section>
   </> : notFound ? <><h1>A route<br /><em>not found.</em></h1><p className="doc-lead">That page is not part of this workspace.</p><a href="/dashboard" className="text-link">Return to the console</a></>
   : <>
    <span className="eyebrow">THE KERB FIELD GUIDE</span><h1>Know what’s<br />under the <em>wrapper.</em></h1>
    <p className="doc-lead">{access} You can compare quotes without a wallet.</p>
    <section id="resolve"><h2>Start with the underlying.</h2>
     <p>Kerb compares Robinhood Stock Tokens and Ondo tokens on Robinhood Chain. Kerb is independent of Robinhood Markets, Inc. No affiliation or endorsement is implied. A matching symbol alone does not establish an authentic contract. Check the issuer, contract and conversion model.</p>
     <p>Compare also checks xStocks and Ondo on Solana, Ethereum and BNB Chain where available. Maple vault shares (syrupUSDC) are listed on Ethereum and Base. Gold (XAU) and Ondo yield (USDY) use Ethereum. These markets are comparison only.</p>
     {catalog && <p>Choose <strong>{localize("Reference only")}</strong> for additional stocks. Robinhood provides the bid and ask per underlying share. The midpoint is their average. Check the observation time and any stale or halted label. These prices are for comparison only. They have no issuer quote or order route.</p>}
    </section>
    <section id="price"><h2>Compare what the quote buys.</h2>
     <p>One token can represent a fraction or multiple of a share. Kerb uses Robinhood’s multiplier or Ondo’s shares-per-token conversion to compare prices per share.</p>
     <p>Buy estimates use USDG on Robinhood Chain and USDC elsewhere, each valued at one dollar. Sell amounts use underlying shares. The expected output and the minimum after slippage are separate figures.</p>
    </section>
    <section id="rules"><h2>{localize("Eligibility")}</h2>
     {routed ? <><p>{eligibility}</p><p>Changing accounts requires a declaration for the new wallet. A pause, expired quote or failed simulation can prevent a trade.</p></>
      : <p>{access} A quote does not establish eligibility.</p>}
    </section>
    <section id="route"><h2>Routes and receipts</h2>
     {routed && <p>Kerb prepares swaps between USDG and supported tokens on Robinhood Chain. You control your wallet. Token approval, Permit2 authorization and the swap are separate steps. An approval alone does not send a swap. Your wallet signs and sends each transaction.</p>}
     {trade ? <p>The dashboard checks each receipt signature against the signer reported by Kerb. A transaction can be confirmed on-chain while its settlement still needs review. A pending or missing receipt is not proof of failure.</p>
      : <p>Saved references alone cannot confirm settlement. Check your wallet for the transaction status.</p>}
    </section>
    <section id="agents"><h2>The same data for apps and agents.</h2>
     {services}
     <p>The MCP tools are read only. Agents cannot sign or send.</p>
     <pre>{'GET /v1/assets\n' + (catalog ? 'GET /v1/reference-catalog\n' : '') + 'GET /v1/markets?ticker=NVDA&side=buy&amount=1000\nGET /v1/quote?ticker=TSLA&side=buy&amount=1\nGET /v1/tickers/TSLA/passports\nPOST /mcp'}</pre>
     <p><code>kerb_compare_markets</code> compares networks. <code>kerb_prepare_review</code> opens a fresh Robinhood Chain comparison for one issuer.</p>
    </section>
    {data && <ReleaseCheck />}
    <section id="fees"><h2>Keep the costs visible.</h2>
     <p>{data ? 'The public dashboard has no Kerb execution fee.' : 'Trading quotes show any Kerb fee in USDG, separate from network fees.'} Pool fees are already included in quoted output.</p>
     <table><thead><tr><th>Current access</th><th>Policy</th></tr></thead><tbody><tr><td>Catalog, quotes and data API</td><td>Region and request limits apply</td></tr><tr><td>Trade preparation</td><td>{preparation}</td></tr></tbody></table>
    </section>
    <section id="market"><h2>{localize("Market data")}</h2>
     <div className="doc-callout"><p>The reference price tracks the underlying stock. Your quote reflects the token, trade size and fees. Missing prices are shown as unavailable.</p><p>Open Market details for price history and market depth where available.</p></div>
     <a className="text-link" href="/dashboard/compare">Compare stocks</a>
    </section>
    <section id="contact"><h2>Need help with a trade?</h2>
     <p>If the status is unclear, do not send again. Check your wallet. To find a saved request, open Receipts in the same browser and on the same hostname where you started.</p>
     {trade ? <p>Look up the original trade reference for its status and any signed receipt. For an interrupted swap, use the original swap hash from your wallet. Reporting a hash does not send another transaction.</p>
      : data && <p>The public dashboard can only show references saved in this browser. {config?.customerTrading && 'If lookup is unavailable, keep the original trade reference and check Receipts again when service resumes.'}</p>}
     <a className="text-link" href="/dashboard/receipts">{trade ? 'Check receipts' : 'View saved references'}</a>
    </section>
   </>}
  </article>
 </main><Footer config={config} /></>;
}

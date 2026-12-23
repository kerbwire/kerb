import { localize } from './locale';
import { useState } from 'react';
import { Search, Plus, Minus, Terminal, Code2, Wallet, Activity } from 'lucide-react';
import { navigate } from './App';
import { findAsset } from './live';
import { Navbar, Footer, LayerIcon, TradingAccessLink } from './components/shared';
import { Button } from './components/ui/button';
import { Reveal, Scene, WordReveal } from './components/motion';
import { BorderFrame } from './components/BorderFrame';
import { IssuerLine, LandingComparison, useLandingBoard } from './components/LandingComparison';
import { Roadmap } from './components/Roadmap';
import { ContractAddress } from './components/ContractAddress';
import { accessMode } from './components/accessMode';
import type { ApiConfig } from '../../src/client';

function questions(mode: ReturnType<typeof accessMode>) {
 const routed = mode === 'routed';
 return [
 ['What is KERB?', 'KERB compares Robinhood, Ondo and xStocks listings across supported networks. Choose a stock and an amount to compare estimated shares and token amounts. Network fees are shown separately when available.'],
 ['Why compare the same ticker across issuers?', 'One token doesn’t always represent one share. KERB shows the equivalent number of shares so you can compare offers, then shows the token amount you would receive.'],
 ['Do I need a wallet?', routed ? 'You can check your region and compare offers without a wallet. A trade requires a compatible wallet on Robinhood Chain. Never share your private key or recovery phrase.' : 'No. You can compare prices and save a watchlist without a wallet. KERB never needs your private key or recovery phrase.'],
 ['Can I trade across chains?', 'No. Only eligible Robinhood Chain offers support wallet review. Quotes on other networks are for comparison only.'],
 ['Why might a quote be unavailable?', 'Tokens can be paused or lack liquidity. Gold and credit rely on external venues, which can be temporarily unavailable. Try refreshing in a moment.'],
 ['Can I trade from this dashboard?', routed
   ? 'Open Compare to check your region. Choose a Robinhood Chain offer and review the amount, fees and minimum output. Only your wallet can sign and submit a trade.'
   : mode === 'data'
     ? 'Trading is disabled on the public dashboard. Use the separate trading site to check your region and available offers.'
     : 'Trade preparation is unavailable here. You can still compare prices.'],
 ];
}
export function Home({ config }: { config?: ApiConfig | null } = {}) {
 const mode = accessMode(config);
 const faqs = questions(mode);
 const routed = mode === 'routed';
 const status = {
  data: 'The public dashboard is view only.',
  routed: 'Trading on Robinhood Chain depends on your region.',
  closed: 'Public trading is unavailable here.',
  unknown: 'You can compare prices without a wallet.',
 }[mode];
 const [ticker, setTicker] = useState('');
 const [faq, setFaq] = useState<number | null>(0);
 const prices = useLandingBoard();
 const [selection, select] = useState('AAPL');

 function search() {
  const query = ticker.trim().toUpperCase() || 'AAPL';
  const match = prices.board && findAsset(prices.board.rows, query);
  if (routed || !match) {
   navigate('/dashboard/compare?ticker=' + encodeURIComponent(match?.ticker ?? query));
   return;
  }
  select(match.ticker);
  const example = document.getElementById('example');
  example?.focus({ preventScroll: true });
  example?.scrollIntoView();
 }

 return <div className="landing-page"><Navbar config={config} /><main id="main">
  <section className="hero" id="home">
   <div className="hero-art" data-layer="background-video"><Scene name="hero-v2" /></div>
   <BorderFrame className="hero-foreground" priority />
   <div className="hero-copy"><Reveal>
    <IssuerLine />
    <h1>{localize("Compare issuers.")}<br />{localize("One")} <em>{localize("ticker")}</em> {localize("at a time.")}</h1>
    <p>{localize("Compare Stock Tokens by price per share.")}<br className="desktop-break" /> {localize(status)}{' '}<TradingAccessLink config={config} /></p>
    <form className="ticker-form liquid-glass" onSubmit={e => { e.preventDefault(); search() }}>
     <Search size={17} />
     <input aria-label={localize("Explore a ticker")} placeholder={localize("Search ticker")} maxLength={20} value={ticker} onChange={e => setTicker(e.target.value)} />
     <Button type="submit">{localize("Compare")}</Button>
    </form>
    <ContractAddress config={config} placement="hero" />
    <small className="issuer-note">{localize("Kerb is independent of Robinhood Markets, Inc.")}<br />{localize("No affiliation or endorsement is implied.")}</small>
   </Reveal></div>
   <div className="hero-bottom"><span>{localize("3 networks · API & MCP")}</span><a href="#example">{localize("See an example")}</a></div>
  </section>
  <LandingComparison {...prices} selection={selection} select={symbol => { select(symbol); setTicker(symbol) }} />
  <section className="section wrapper-section center" id="how-it-works"><Reveal><h2>{localize("Same stock.")}<br />{localize("Different")} <em>{localize("tokens.")}</em></h2><p>{localize("AAPL and AAPLon both track Apple.")}<br className="desktop-break" /> {localize("Their token amounts and transfer rules can differ.")}</p></Reveal><div className="object-grid">{[['resolve', 'Find the real listing.', 'Match a ticker to its issuer tokens, chains and verified contracts. A familiar symbol is only the starting point.'], ['price', 'Compare the underlying.', 'Compare prices per share, check the minimum output and look for separate network fee estimates.'], ['rules', 'Check the restrictions.', 'Check an issuer’s transfer rules and see which restrictions can affect a quote.']].map(([type, title, copy], i) => <Reveal key={type} delay={i * .1}><a className="object-card" href={'/docs#' + type}><LayerIcon type={type as 'resolve' | 'price' | 'rules'} /><h3>{localize(title)}</h3><p>{localize(copy)}</p><span className="object-link">{localize("Explore the details")}</span></a></Reveal>)}</div><Reveal><p className="section-footnote">{localize("Token counts can differ. Compare the underlying exposure.")}</p></Reveal></section>
  <section className="section mission-section" id="philosophy"><div className="mission-scene"><Scene name="mission" /></div><div className="mission-copy"><WordReveal text={localize("The same stock can trade through different issuers, on different chains, with different rules. KERB brings those listings into one view so you can compare the cost per share and check each issuer’s restrictions.")} /><Reveal><p className="mission-sub">{localize("Check the reference price, fees and restrictions for each listing. No wallet is needed to compare.")}</p></Reveal></div></section>
  <section className="section solution-section" id="use-cases"><Reveal><span className="eyebrow">{localize("FOR THE PEOPLE BUILDING ON-CHAIN")}</span><div className="section-heading-row"><h2>{localize("The issuer details.")}<br />{localize("In")} <em>{localize("one place.")}</em></h2><a href="/dashboard" className="text-link">{localize("Explore the dashboard")}</a></div></Reveal><Reveal className="solution-scene layer-frame"><Scene name="solution" /></Reveal><div className="feature-grid">{[[Code2, 'For developers.', 'Resolve tickers, compare quotes and track corporate actions through one shared schema.'], [Terminal, 'For agents.', 'Use MCP to compare quotes, check market depth and read issuer details without a wallet.'], [Wallet, 'For wallets.', 'Check pause, freeze and transfer controls before displaying a listing.'], [Activity, 'For market watchers.', 'Compare normalized prices with named reference marks, including each mark’s session and age.']].map(([Icon, title, copy], i) => { const I = Icon as typeof Code2; return <Reveal key={i} delay={i * .08}><I size={19} /><h3>{localize(title as string)}</h3><p>{localize(copy as string)}</p></Reveal> })}</div></section>

  <Roadmap note={mode === 'data' ? undefined : routed
   ? 'Check your region and review the selected offer before connecting a wallet. Other networks are for comparison only.'
   : status} />
  <section className="section faq-section"><Reveal><span className="eyebrow">{localize("BEFORE YOU GO FURTHER")}</span><h2>{localize("A few things")}<br />{localize("worth")} <em>{localize("knowing.")}</em></h2></Reveal><div className="faq-list">{faqs.map(([q, a], i) => <div className="faq-item" key={localize(q)}><h3><button id={`faq-q-${i}`} aria-expanded={faq === i} aria-controls={`faq-a-${i}`} onClick={() => setFaq(faq === i ? null : i)}>{localize(q)}{faq === i ? <Minus size={18} /> : <Plus size={18} />}</button></h3><div id={`faq-a-${i}`} role="region" aria-labelledby={`faq-q-${i}`} hidden={faq !== i}><p>{localize(a)}</p></div></div>)}</div></section>
  <section className="cta-section" id="get-started">
   <div className="cta-video" data-layer="background-video"><Scene name="cta-v2" /></div>
   <BorderFrame className="cta-foreground" />
   <Reveal className="cta-content">
    <h2>{localize("Pick a ticker.")}<br />{localize("Meet its issuers.")}</h2>
    <p>{localize("Compare live quotes and follow prices")}<br />{localize("on your watchlist.")}</p>
    <div className="button-row">
     <Button asChild><a href={routed ? '/dashboard/compare' : '/dashboard'}>{routed ? localize("Check trading access") : localize("Open dashboard")}</a></Button>
     <Button variant="outline" asChild><a href="/docs">{localize("Read the approach")}</a></Button>
    </div>
   </Reveal>
  </section>
 </main><Footer config={config} /></div>
}


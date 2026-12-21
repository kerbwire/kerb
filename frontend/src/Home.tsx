import { useState } from 'react';
import { Search, Plus, Minus, Terminal, Code2, Wallet, Activity } from 'lucide-react';
import { navigate } from './App';
import { Navbar, Footer, LayerIcon } from './components/shared';
import { Button } from './components/ui/button';
import { Reveal, Scene, WordReveal } from './components/motion';
import { BorderFrame } from './components/BorderFrame';
import { IssuerLine, LandingComparison, useLandingBoard } from './components/LandingComparison';
import { Roadmap } from './components/Roadmap';
const faqs = [
 ['What is KERB?', 'KERB compares Robinhood, Ondo and xStocks listings across supported networks. Pick a stock and enter an amount to see what each issuer’s token gives you after fees.'],
 ['Why compare the same ticker across issuers?', 'One token doesn’t always represent one share. KERB shows the equivalent number of shares so you can compare offers, then shows the token amount you would receive.'],
 ['Who signs the transaction?', 'You review the amounts and sign in your wallet. KERB never needs your private key or recovery phrase.'],
 ['Can I trade across chains?', 'No. Trades settle on Robinhood Chain. You need USDG to buy, the issuer’s token to sell and ETH for network fees.'],
 ['Why might a trade be unavailable?', 'Your wallet or region may not be eligible. A token pause, transfer restriction or expired quote can also prevent a trade. Check the message next to the trade.'],
 ['Can I trade from this dashboard?', 'You can compare live quotes without a wallet. Where trading is enabled, connect a wallet on Robinhood Chain to check access. You sign the region declaration and each transaction in that wallet.'],
];
export function Home() {
 const [ticker, setTicker] = useState('');
 const [faq, setFaq] = useState<number | null>(0);
 const { board, retry } = useLandingBoard();
 const [selection, select] = useState('AAPL');

 function search() {
  const query = ticker.trim().toUpperCase() || 'AAPL';
  const match = board?.rows.find(row => row.ticker === query || row.name.toUpperCase() === query ||
    row.listings.some(listing => listing.symbol.toUpperCase() === query));
  if (!match) {
   navigate('/dashboard/compare?ticker=' + encodeURIComponent(query));
   return;
  }
  select(match.ticker);
  const example = document.getElementById('example');
  example?.focus({ preventScroll: true });
  example?.scrollIntoView();
 }

 return <div className="landing-page"><Navbar /><main id="main">
  <section className="hero" id="home">
   <div className="hero-art" data-layer="background-video"><Scene name="hero-v2" /></div>
   <BorderFrame className="hero-foreground" priority />
   <div className="hero-copy"><Reveal>
    <IssuerLine />
    <h1>Compare issuers.<br />One <em>ticker.</em> You sign.</h1>
    <p>Compare stocks, gold and credit across chains.<br className="desktop-break" /> Check costs and eligibility before you sign.</p>
    <form className="ticker-form liquid-glass" onSubmit={e => { e.preventDefault(); search() }}>
     <Search size={17} />
     <input aria-label="Explore a ticker" placeholder="Search ticker" maxLength={20} value={ticker} onChange={e => setTicker(e.target.value)} />
     <Button type="submit">Compare</Button>
    </form>
   </Reveal></div>
   <div className="hero-bottom"><span>3 networks · API &amp; MCP</span><a href="#example">See an example</a></div>
  </section>
  <LandingComparison board={board} selection={selection} select={symbol => { select(symbol); setTicker(symbol) }} retry={retry} />
  <section className="section wrapper-section center" id="how-it-works"><Reveal><h2>Same stock.<br />Different <em>tokens.</em></h2><p>AAPL and AAPLon both track Apple.<br className="desktop-break" /> Their token amounts and transfer rules can differ.</p></Reveal><div className="object-grid">{[['resolve', 'Find the real listing.', 'Match a ticker to its issuer tokens, chains and verified contracts. A familiar symbol is only the starting point.'], ['price', 'Compare the underlying.', 'Account for multipliers and corporate actions, then compare what remains after fees, slippage and gas.'], ['rules', 'Check the restrictions.', 'See eligibility and token controls before a route is built, with a specific reason when it cannot proceed.']].map(([type, title, copy], i) => <Reveal key={type} delay={i * .1}><a className="object-card" href={'/docs#' + type}><LayerIcon type={type as 'resolve' | 'price' | 'rules'} /><h3>{title}</h3><p>{copy}</p><span className="object-link">Explore the details</span></a></Reveal>)}</div><Reveal><p className="section-footnote">Token counts can differ. Compare the underlying exposure.</p></Reveal></section>
  <section className="section mission-section" id="philosophy"><div className="mission-scene"><Scene name="mission" /></div><div className="mission-copy"><WordReveal text="The same stock can trade through different issuers, on different chains, with different rules. KERB is designed to bring those listings into one view, compare them in underlying units and check eligibility before preparing a route." /><Reveal><p className="mission-sub">Read the quote and its reference marks. Review the restrictions. When a route is permitted, your wallet provides the signature.</p></Reveal></div></section>
  <section className="section solution-section" id="use-cases"><Reveal><span className="eyebrow">FOR THE PEOPLE BUILDING ON-CHAIN</span><div className="section-heading-row"><h2>The issuer details.<br />In <em>one place.</em></h2><a href="/dashboard" className="text-link">Explore the dashboard</a></div></Reveal><Reveal className="solution-scene layer-frame"><Scene name="solution" /></Reveal><div className="feature-grid">{[[Code2, 'For developers.', 'Resolve tickers, compare quotes and track corporate actions through one shared schema.'], [Terminal, 'For agents.', 'Use MCP to compare quotes, check market depth and read issuer details without a wallet.'], [Wallet, 'For wallets.', 'Read pause, freeze and transfer controls before presenting a token or preparing a swap.'], [Activity, 'For market watchers.', 'Compare normalized prices with named reference marks, including each mark’s session and age.']].map(([Icon, title, copy], i) => { const I = Icon as typeof Code2; return <Reveal key={i} delay={i * .08}><I size={19} /><h3>{title as string}</h3><p>{copy as string}</p></Reveal> })}</div></section>

  <Roadmap />
  <section className="section faq-section"><Reveal><span className="eyebrow">BEFORE YOU GO FURTHER</span><h2>A few things<br />worth <em>knowing.</em></h2></Reveal><div className="faq-list">{faqs.map(([q, a], i) => <div className="faq-item" key={q}><h3><button id={`faq-q-${i}`} aria-expanded={faq === i} aria-controls={`faq-a-${i}`} onClick={() => setFaq(faq === i ? null : i)}>{q}{faq === i ? <Minus size={18} /> : <Plus size={18} />}</button></h3><div id={`faq-a-${i}`} role="region" aria-labelledby={`faq-q-${i}`} hidden={faq !== i}><p>{a}</p></div></div>)}</div></section>
  <section className="cta-section" id="get-started">
   <div className="cta-video" data-layer="background-video"><Scene name="cta-v2" /></div>
   <BorderFrame className="cta-foreground" />
   <Reveal className="cta-content">
    <h2>Pick a ticker.<br />Meet its issuers.</h2>
    <p>Compare live quotes, check trading access<br />and track your trades.</p>
    <div className="button-row">
     <Button asChild><a href="/dashboard">Open dashboard</a></Button>
     <Button variant="outline" asChild><a href="/docs">Read the approach</a></Button>
    </div>
   </Reveal>
  </section>
 </main><Footer /></div>
}


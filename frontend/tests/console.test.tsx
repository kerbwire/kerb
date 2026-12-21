import React from 'react';
import { expect, test } from 'bun:test';
import { renderToStaticMarkup as render } from 'react-dom/server';
import type { ApiConfig, Asset, Markets, PremiumHistory, Quote } from '../../src/client';
import { ConsoleHeader } from '../src/dashboard/ConsoleFrame';
import { Overview, Watchlist } from '../src/dashboard/Overview';
import { marketIssuers, typeOf } from '../src/dashboard/DirectoryControls';
import { ComparisonAnalysis } from '../src/dashboard/ComparisonAnalysis';
import { networkCost, shortValue } from '../src/dashboard/OfferLine';
import { SelectedOffer } from '../src/dashboard/SelectedOffer';
import { WatchPlot } from '../src/dashboard/PriceHistory';
import { Receipts } from '../src/dashboard/RecentActivity';

const config = { mode: 'data', routingEnabled: false, receiptSigner: null } as ApiConfig;
const asset: Asset = { ticker: 'NVDA', name: 'NVIDIA', isin: '', listings: [] };
const assets = [asset, { ...asset, ticker: 'SPY', name: 'S&P 500 ETF' }];
const noop = () => {};

test('console navigation has four destinations, one active tab and a view-only indicator', () => {
  for (const page of ['', '/compare', '/watchlist', '/receipts']) {
    const html = render(<ConsoleHeader page={page} config={config}>Wallet control</ConsoleHeader>);
    expect(html.match(/href="\/dashboard/g)).toHaveLength(4);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toContain('href="/dashboard' + page + '" aria-current="page"');
    expect(html).toContain('View only');
    expect(html).not.toContain('Wallet control');
    expect(html).not.toContain('sidebar');
  }
});

test('directory includes every supplied ticker and preserves save order without inventing favorites', () => {
  const props = { assets, board: null, boardLoading: false, boardError: '', watch: ['SPY','NVDA'], toggleWatch: noop };
  const html = render(<Overview {...props} activity={null}/>);
  expect(html).toContain('Search name or ticker');
  expect(html).toContain('As of (UTC)');
  expect(html.match(/class="directory-row"/g)).toHaveLength(2);
  expect(typeOf(assets[1])).toBe('ETF');
  expect(marketIssuers({ ...asset, ticker: 'XAU' })).toEqual(['Paxos Gold','Tether Gold']);
  expect(marketIssuers({ ...asset, ticker: 'USDY' })).toEqual(['Ondo GM']);
  const saved = render(<Watchlist {...props}/>);
  expect(saved.indexOf('Remove SPY from watchlist')).toBeLessThan(saved.indexOf('Remove NVDA from watchlist'));
  expect(saved).toContain('/dashboard/compare?ticker=SPY');
  const fresh = render(<Watchlist {...props} watch={[]}/>);
  expect(fresh).toContain('Your watchlist is empty.');
  expect(fresh).toContain('Suggested assets');
  expect(fresh).not.toContain('Remove NVDA');
});

const external: Markets = {
  ticker: 'NVDA', amount: '1000', side: 'buy', currency: 'USDC', unit: 'share',
  offers: [
    { issuer: 'xStocks', symbol: 'NVDAx', network: 'Solana', source: 'Jupiter', address: 'x',
      comparisonOnly: true, result: { output: '7.12345678', tokens: '6.9812356', price: '140.38', gasUsd: null,
        multiplier: '1.02', observedAt: new Date(0).toISOString(), expiresAt: new Date(30000).toISOString() } },
    { issuer: 'Ondo GM', symbol: 'NVDAon', network: 'Ethereum', source: 'KyberSwap', address: 'y',
      comparisonOnly: true, result: null },
  ],
};

test('the branch count follows the available and unavailable listings and the selected external offer', () => {
  const quote: Quote = { quoteId:'q', ticker:'NVDA', name:'NVIDIA', side:'buy', amount:'1000', slippageBps:50,
    createdAt:'', expiresAt:'', routes:[], refusals:[{ listingId:'r', symbol:'NVDA', issuer:'robinhood', code:'NO_ROUTE', detail:'' }],
    reference:null, chainlink:[], disclosures:[] };
  const html = render(<ComparisonAnalysis asset={asset} quote={quote} reference={null} selectedId=""
    onSelect={noop} loading={false} error="" side="buy"
    other={{ active:'x', pick:noop, data:external, loading:false, failed:false, now:10 }}/>);
  expect(html.match(/<path data-active=/g)).toHaveLength(3);
  expect(html.match(/<path data-active="true"/g)).toHaveLength(1);
  expect(html.match(/<button disabled/g)).toHaveLength(2);
  expect(html).toContain('7.12346');
  expect(html).toContain('Solana');
  expect(html).toContain('Ethereum');
  expect(html).not.toContain('Review route');
});

test('summary distinguishes tokens from shares, omits expired amounts and never shows an unknown fee as free', () => {
  const props = { route:null, offer:external.offers[0], side:external.side, unit:'share', open:false, onToggle:noop };
  const html = render(<SelectedOffer {...props} expired={false}/>);
  expect(html).toContain('6.981236 NVDAx');
  expect(html).toContain('7.12346');
  expect(html).toContain('Fee unavailable');
  expect(networkCost(null)).toBe('—');
  expect(networkCost('0.000000344')).toBe('<$0.0001');
  expect(shortValue('0.000000000123', 5)).toBe('0.000000000123');
  const expired = render(<SelectedOffer {...props} expired/>);
  expect(expired).not.toContain('6.981236 NVDAx');
  expect(expired).not.toContain('>7.12346<');
});

test('watch chart exposes the current bucket and keeps a gap between missing samples', () => {
  const point = (minutes: number) => ({ reference:'123.456', session:'open', t:new Date(minutes*60000).toISOString(), listings:[] });
  const history: PremiumHistory = { ticker:'NVDA', interval:'5m', from:point(0).t, to:point(240).t,
    points:[point(0),point(5),point(235),point(240)] };
  const html = render(<WatchPlot history={history}/>);
  expect(html).toContain('Inspect price history');
  expect(html).toContain('$123.46');
  expect(html).toContain('M0.000 50.000L2.083 50.000M97.917 50.000L100.000 50.000');
  expect(render(<WatchPlot history={{...history,points:[]}}/>)).toContain('No price samples');
});

test('receipts start empty, keep approvals separate and use local references in data mode', () => {
  const props = { assets, config, onOpen:noop, latest:null, search:{query:'',error:'',onQuery:noop,onFind:noop} };
  const empty = render(<Receipts {...props} tracked={[]}/>);
  expect(empty).toContain('No trades on this device yet');
  expect(empty).toContain('Find a trade by reference');
  expect(empty).toContain('Token approvals');
  expect(empty).toContain('/media/mission-poster.jpg');
  const saved = render(<Receipts {...props} tracked={[{id:'b_knownreference', approvalHash:'0xabcdef'}, {id:'b_unknown',pending:'swap'}]}/>);
  expect(saved).toContain('Saved on device');
  expect(saved).toContain('Wallet status unknown');
  expect(saved).not.toContain('Trade settled');
  expect(saved).not.toContain('0xabcdef');
});

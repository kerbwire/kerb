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
import { historyWindow, recordedWindow, ranges, HistoryRanges } from '../src/dashboard/HistoryRanges';
import { Receipts } from '../src/dashboard/RecentActivity';

const config = { mode: 'data', routingEnabled: false, receiptSigner: null } as ApiConfig;
const asset: Asset = { ticker: 'NVDA', name: 'NVIDIA', isin: '', listings: [] };
const assets = [asset, { ...asset, ticker: 'SPY', name: 'S&P 500 ETF' }];
const noop = () => {};

test('console navigation has six destinations, one active tab, an Agents link and a view-only indicator', () => {
  for (const page of ['', '/compare', '/baskets', '/after-hours', '/watchlist', '/receipts']) {
    const html = render(<ConsoleHeader page={page} config={config}>Wallet control</ConsoleHeader>);
    expect(html.match(/href="\/dashboard/g)).toHaveLength(6);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toContain('href="/dashboard' + page + '" aria-current="page"');
    expect(html).toContain('href="/agents"');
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
    other={{ active:'Solana:x', pick:noop, data:external, loading:false, failed:false, now:10 }}/>);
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
  expect(html).toContain('Last sample 04:00 UTC');
  expect(render(<WatchPlot history={{...history,points:[point(235)]}}/>)).toContain('Last sample 03:55 UTC');
  expect(html).toContain('$123.46');
  expect(html).toContain('M0.000 50.000L2.083 50.000M97.917 50.000L100.000 50.000');
  expect(render(<WatchPlot history={{...history,points:[]}}/>)).toContain('No price samples');
});

test('watchlist connects consecutive ten-minute snapshots and breaks on a missed quote or recording', () => {
  const point = (minutes: number, reference: string | null = '100') => ({
    t:new Date(minutes * 60000).toISOString(), session:'open', reference, listings:[],
  });
  const history: PremiumHistory = {
    ticker:'NVDA', interval:'1m', from:point(0).t, to:point(60).t,
    points:[point(0), point(10), point(15,null), point(20), point(30), point(50), point(59)],
  };
  const html = render(<WatchPlot history={history}/>);
  const trace = html.match(/<path class="price-history-series price-history-reference" d="([^"]+)"/)?.[1];
  expect(trace).toBe('M0.000 50.000L16.667 50.000M33.333 50.000L50.000 50.000M83.333 50.000L98.333 50.000');
  expect(html).toContain('Last sample 00:59 UTC');
});

test('price ranges use UTC calendar boundaries and mark a single selected control', () => {
  expect(Object.keys(ranges)).toEqual(['1H','4H','1D','1W','1M','3M','1Y']);
  const leap = Date.parse('2024-02-29T08:10:15Z');
  const march = Date.parse('2024-03-31T08:10:15Z');
  expect(historyWindow('1H',march).from).toBe('2024-03-31T07:10:15.000Z');
  expect(historyWindow('4H',march).from).toBe('2024-03-31T04:10:15.000Z');
  expect(historyWindow('1D',march)).toEqual({interval:'1m', from:'2024-03-30T08:10:15.000Z'});
  expect(historyWindow('1W',march)).toEqual({interval:'1h', from:'2024-03-24T08:10:15.000Z'});
  expect(historyWindow('1M',march)).toEqual({interval:'1d', from:'2024-02-29T08:10:15.000Z'});
  expect(historyWindow('3M',march).from).toBe('2023-12-31T08:10:15.000Z');
  expect(historyWindow('1Y',leap)).toEqual({interval:'1d', from:'2023-02-28T08:10:15.000Z'});
  const html = render(<HistoryRanges range="1Y" select={noop}/>);
  expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
  expect(html).toContain('aria-pressed="true">1Y');
});

test('long ranges disclose available history, retain timestamps and use calendar labels', () => {
  const point = (t: string) => ({reference:'125.17',session:'regular',listings:[],t});
  const history: PremiumHistory = {ticker:'NVDA', interval:'1d',
    from:'2025-12-21T00:00:00Z', to:'2026-12-21T00:00:00Z',
    points:[point('2026-12-20T00:00:00Z'), point('2026-11-04T00:00:00Z')]};
  const { data, since } = recordedWindow(history);
  expect(since).toBe('Since Nov 4, 2026');
  expect(data.from).toBe('2026-11-04T00:00:00.000Z');
  expect(data.points).toBe(history.points);
  expect(data.to).toBe(history.to);
  const html = render(<WatchPlot history={data}/>);
  expect(html).toContain('Nov 4');
  expect(html).toContain('Dec 20 daily avg');
  expect(html).not.toMatch(/<path class="price-history-series/);
  expect(recordedWindow(data).since).toBe('');
  expect(recordedWindow({...history,points:[]}).since).toBe('');
  expect(recordedWindow({...history,interval:'1m'}).data.from).toBe(history.from);
});

test('receipts start empty, keep approvals separate and use local references in data mode', () => {
  const props = { assets, config, onOpen:noop, latest:null, search:{query:'',error:'',onQuery:noop,onFind:noop} };
  const empty = render(<Receipts {...props} tracked={[]}/>);
  expect(empty).toContain('No trades on this device yet');
  expect(empty).toContain('Find a saved reference');
  expect(empty).toContain('Only trade references saved in this browser');
  expect(empty).not.toContain('Find a missing trade');
  const trading = render(<Receipts {...props} config={{ ...config, mode:'trade' }} tracked={[]}/>);
  expect(trading).toContain('Find a trade by reference');
  expect(empty).toContain('Token approvals');
  expect(empty).toContain('/media/mission-poster.jpg');
  const saved = render(<Receipts {...props} tracked={[{id:'b_knownreference', approvalHash:'0xabcdef'}, {id:'b_unknown',pending:'swap'}]}/>);
  expect(saved).toContain('Saved on device');
  expect(saved).toContain('Wallet status unknown');
  expect(saved).not.toContain('Trade settled');
  expect(saved).not.toContain('0xabcdef');
});

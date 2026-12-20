import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Depth } from '../../src/client';
import { MarketDepth } from '../src/dashboard/MarketDepth';

type Level = Depth['listings'][number]['levels'][number];

function level(usd: string, buyPerShare: string | null, sellPerShare: string | null): Level {
  return { usd, buyPerShare, sellPerShare, buyVsRefBps: null, sellVsRefBps: null, buyImpactBps: null, sellImpactBps: null, buyRoute: null, sellRoute: null };
}

const snapshot: Depth = {
  ticker: 'TSLA', name: 'Tesla', asOf: '2026-01-02', reference: null,
  sizesUsd: ['100', '750', '2000'], note: 'Pool estimates before fees and gas.',
  listings: [
    { listingId: 'rh', issuer: 'robinhood', symbol: 'TSLA', sharesPerToken: '1', unavailable: null, levels: [level('100', '380.123456', '380'), level('750', null, '378'), level('2000', '390', '370')] },
    { listingId: 'ogm', issuer: 'ondo', symbol: 'TSLAon', sharesPerToken: '1', unavailable: null, levels: [level('100', '380', null), level('750', '385', null), level('2000', '390', null)] },
  ],
};

test('uses the same share-price scale across issuers and leaves missing levels unconnected', () => {
  const html = renderToStaticMarkup(<MarketDepth depth={snapshot} />);
  const [robinhood, ondo] = [...html.matchAll(/<svg[^>]*>(.*?)<\/svg>/g)].map(match => match[1]);

  expect(robinhood).toContain('class="market-depth-line is-buy"></g>');
  expect(robinhood).toMatch(/class="market-depth-line is-sell"><line [^>]*y1="50"/);
  expect(ondo).toMatch(/class="market-depth-line is-buy"><line [^>]*y1="50"/);
  expect(html).toContain('$750');
  expect(html).toContain('$2,000');
  expect(html).toContain('Sell prices unavailable.');
});

test('keeps exact prices, zero, missing values and the source note in the disclosure', () => {
  const listings = [{ ...snapshot.listings[0], levels: [level('100', '380.123456', null), level('750', '390', '0')] }];
  const html = renderToStaticMarkup(<MarketDepth depth={{ ...snapshot, listings }} />);
  const [chart, disclosure] = html.split('<details');

  expect(chart).not.toContain('380.123456');
  expect(chart).not.toContain(snapshot.note);
  expect(chart).toContain('class="market-depth-mark is-sell" style="left:50%;top:100%"');
  expect(disclosure).toContain('<summary>View exact prices and methodology</summary>');
  expect(disclosure).toContain(snapshot.note);
  expect(disclosure).toContain('<td>380.123456</td><td>—</td>');
  expect(disclosure).toContain('<td>390</td><td>0</td>');
});

test('does not draw price marks for unavailable listings or an entirely missing snapshot', () => {
  const listings = [
    { ...snapshot.listings[0], levels: [], unavailable: 'no verified pool' },
    { ...snapshot.listings[1], levels: [level('100', null, null)] },
  ];
  const html = renderToStaticMarkup(<MarketDepth depth={{ ...snapshot, listings }} />);

  expect(html).toContain('Robinhood · TSLA');
  expect(html).toContain('Depth unavailable.');
  expect(html).toContain('No price estimates for these trade sizes.');
  expect(html).not.toContain('<svg');
  expect(renderToStaticMarkup(<MarketDepth depth={null} />)).toContain('Depth unavailable.');
});

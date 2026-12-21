import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup as render } from 'react-dom/server';
import type { Asset } from '../../src/client';
import { ReferenceDetail } from '../src/dashboard/ReferenceDetail';
import { Watchlist } from '../src/dashboard/Watchlist';
import { ReferenceContext, type ReferencePrice } from '../src/dashboard/references';

const asset: Asset & { referenceOnly: true } = {
  ticker: 'VTI', name: 'Vanguard Total Stock Market ETF', referenceOnly: true, isin: '', listings: [],
};
const price: ReferencePrice = {
  ticker: asset.ticker, bid: '300.15', mid: '300.155', ask: '300.16',
  generatedAt: '2026-12-18T16:21:53.123456789Z', stale: false, halted: false,
};
const noop = () => {};
const feed = (value: ReferencePrice | null | undefined) => ({
  prices: { VTI: value }, refresh: noop, pending: value === undefined, failed: false,
});
const snapshot = (value: ReferencePrice | null | undefined) => render(
  <ReferenceContext.Provider value={feed(value)}>
    <ReferenceDetail asset={asset} saved={false} toggleWatch={noop}/>
  </ReferenceContext.Provider>,
);

describe('reference-only markets', () => {
  test('shows the source, time and all three prices, including half cents', () => {
    const html = snapshot(price);
    for (const text of ['Reference only', 'Robinhood', 'USD per share', '16:21:53 UTC',
      price.generatedAt, 'Bid', '$300.15', 'Mid', '$300.155', 'Ask', '$300.16']) {
      expect(html).toContain(text);
    }
    expect(html).not.toMatch(/Trading halted|Stale price|Refresh quotes/);
  });

  test('identifies stale and halted snapshots without implying a fresh price', () => {
    const html = snapshot({ ...price, stale: true, halted: true });
    expect(html).toContain('Stale price');
    expect(html).toContain('Trading halted');
    expect(html).toContain('16:21:53 UTC');
    expect(html).not.toContain('Live');
  });

  test('keeps loading, missing and mismatched data separate from prices', () => {
    expect(snapshot(undefined)).toContain('Loading price…');
    for (const value of [null, { ...price, ticker: 'SPY' }, { ...price, generatedAt: 'invalid' }, { ...price, bid: '0' }]) {
      const html = snapshot(value);
      expect(html).toContain('Price unavailable');
      expect(html).toContain('Retry reference price');
      expect(html).not.toMatch(/\$300|\$0|<time|NaN/);
    }
  });

  test('detail provides a way back and a watchlist toggle, with no order or chart controls', () => {
    for (const saved of [false, true]) {
      const html = render(<ReferenceDetail asset={asset} saved={saved} toggleWatch={noop}/>);
      expect(html).toContain('href="/dashboard"');
      expect(html).toContain(saved ? 'Remove VTI from watchlist' : 'Add VTI to watchlist');
      expect(html).toContain(asset.name);
      expect(html).not.toMatch(/Chart time range|Compare issuers|Refresh quotes|Buy|Sell/);
    }
  });

  test('watchlist focuses a reference asset without issuer offers or history and keeps existing markets intact', () => {
    const assets = [asset, { ticker: 'SPY', name: 'S&P 500 ETF', isin: '', listings: [] },
      { ticker: 'XAU', name: 'Gold', isin: '', listings: [] }];
    const view = (ticker: string) => render(<ReferenceContext.Provider value={feed(price)}>
      <Watchlist assets={assets} board={null} boardError="" boardLoading={false} watch={[ticker]} toggleWatch={noop}/>
    </ReferenceContext.Provider>);
    const reference = view('VTI');
    expect(reference).toContain('Reference only');
    expect(reference).toContain('Robinhood');
    expect(reference).toContain('$300.155');
    expect(reference).toContain('Remove VTI from watchlist');
    expect(reference).not.toMatch(/Chart time range|price history|Compare|\/dashboard\/compare|offers/);
    expect(view('SPY')).toContain('Chart time range');
    expect(view('SPY')).toContain('/dashboard/compare?ticker=SPY');
    expect(view('XAU')).toContain('/dashboard/compare?ticker=XAU');
    expect(view('XAU')).not.toContain('Chart time range');
  });
});

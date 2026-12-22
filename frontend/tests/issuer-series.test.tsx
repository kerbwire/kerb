import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PremiumHistory } from '../../src/client';
import { WatchPlot, PriceHistory } from '../src/dashboard/PriceHistory';

const listing = (issuer: string, symbol: string, price: string) => ({
  issuer, symbol, buyPerShare: price, sellPerShare: null, buyVsRefBps: null, sellVsRefBps: null, maxAbsBuyVsRefBps: null,
});
const history: PremiumHistory = { ticker: 'AAPL', interval: '1m', from: '2026-05-01T12:00:00Z',
  to: '2026-05-01T12:02:00Z', points: [0,1,2].map(i => ({
    t: '2026-05-01T12:0' + i + ':00Z', session: 'off_hours', reference: '100',
    listings: [listing('robinhood','AAPL','101'),listing('ondo','AAPLon','102'),
      ...i === 1 ? [] : [listing('xstocks','AAPLx','100')]],
  })) };

test('Watchlist and Compare distinguish xStocks from native buy prices and expose issuer controls', () => {
  for (const chart of [<WatchPlot history={history}/>, <PriceHistory history={history}/>]) {
    const html = renderToStaticMarkup(chart);
    expect(html).toContain('xStocks on Solana · 2 intervals');
    expect(html).toContain('Historical quote side');
    expect(html).toContain('Chart issuers');
    expect(html).toContain('aria-label="xStocks AAPLx buy · $100"');
    expect(html).toContain('aria-label="Robinhood AAPL buy · $101"');
    expect(html).toContain('Price sources and gaps');
    expect(html).toContain('2.000% across 3 issuers');
    expect(html).not.toContain('<path class="price-history-series price-history-solana"');
    expect(html).not.toContain('NaN');
  }
});

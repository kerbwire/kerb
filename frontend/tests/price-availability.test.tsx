import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup as render } from 'react-dom/server';
import type { Asset, Board, BoardListing, Markets } from '../../src/client';
import { ComparisonAnalysis } from '../src/dashboard/ComparisonAnalysis';
import { CompareControls, allAssets } from '../src/dashboard/Markets';
import { Overview, Watchlist } from '../src/dashboard/Overview';
import { boardCoverage, coverageMessage, oldPrice, referenceStatus } from '../src/dashboard/priceAvailability';

const noop = () => {};
const asset: Asset = {
  ticker: 'AAPL', name: 'Apple', isin: 'US0378331005',
  listings: ['robinhood', 'ondo'].map((issuer, i) => ({
    listingId: issuer, issuer, symbol: i ? 'AAPLon' : 'AAPL', decimals: 18, verified: true,
    conversion: i ? 'ondo_svalue' : 'erc8056_ui_multiplier',
    address: ('0x' + String(i + 1).repeat(40)) as `0x${string}`,
  })),
};
const listing = (listingId: string): BoardListing => ({
  listingId, issuer: listingId, symbol: 'AAPL', sharesPerToken: '1', flags: [],
  buyPerShare: '103', sellPerShare: '101', unavailable: null, spreadBps: null,
  buyVsRefBps: null, sellVsRefBps: null,
});
function snapshot(): Board {
  const asOf = new Date().toISOString();
  return { asOf, note: '', probeUsd: '100', rows: [{
    ticker: 'AAPL', name: 'Apple', error: null, listings: [listing('robinhood'), listing('ondo')],
    crossIssuerBuyGapBps: null, reference: { basis: 'per_share', source: 'robinhood_rhj', generatedAt: asOf,
      bid: '100', mid: '101.234', ask: '102', staleSeconds: 0 },
  }] };
}
function pages(board: Board, failed = false) {
  const props = { assets: [asset], board, boardLoading: false, watch: ['AAPL'], toggleWatch: noop,
    refreshBoard: noop, boardError: failed ? 'Price update failed.' : '' };
  return [render(<Overview {...props} activity={null} />), render(<Watchlist {...props}/>)];
}

describe('availability on the issuer board', () => {
  test('counts registry IDs, split sides and missing rows without counting other networks', () => {
    const board = snapshot();
    const coverage = () => boardCoverage(allAssets([asset]), board);
    expect(coverage()).toEqual({ total: 2, buys: 2, sells: 2 });
    expect(coverageMessage(coverage())).toBe('');
    board.rows[0].listings[1].unavailable = 'paused';
    board.rows[0].listings.push(listing('unknown'));
    expect(coverage()).toEqual({ total: 2, buys: 1, sells: 2 });
    board.rows[0].listings[1].sellPerShare = null;
    expect(coverage()).toEqual({ total: 2, buys: 1, sells: 1 });
    board.rows[0].error = 'offline';
    expect(coverageMessage(coverage())).toBe('Robinhood Chain prices unavailable.');
    board.rows = [];
    expect(coverage()).toEqual({ total: 2, buys: 0, sells: 0 });
    expect(coverageMessage(boardCoverage(allAssets([]), board))).toBe('');
  });

  test('a partial outage does not remove a fresh share price or reload the page', () => {
    const board = snapshot();
    board.rows[0].listings.pop();
    for (const html of pages(board)) {
      expect(html).toContain('1/2 buy prices · 1/2 sell prices');
      expect(html).toContain('Refresh Robinhood Chain prices');
      expect(html).not.toContain('Reload market');
      expect(html).toContain('$101.234');
    }
    for (const html of pages(snapshot())) expect(html).not.toContain('Refresh Robinhood Chain prices');
  });

  test('freshness uses the observation boundary, server age and halt flags', () => {
    const price = snapshot().rows[0].reference!;
    const now = Date.parse(price.generatedAt);
    expect(oldPrice(price.generatedAt, now + 89_999)).toBeFalse();
    expect(oldPrice(price.generatedAt, now + 90_000)).toBeTrue();
    expect(oldPrice('invalid', now)).toBeTrue();
    expect(oldPrice(price.generatedAt, now - 60_000)).toBeTrue();
    expect(referenceStatus({ ...price, staleSeconds: 90 }, [], now)).toBe('Stale');
    expect(referenceStatus(price, [{flags: ['REFERENCE_STALE']}], now)).toBe('Stale');
    expect(referenceStatus(price, [{flags: ['TRADING_HALT']}], now, true)).toBe('Halted');
    expect(referenceStatus({ ...price, mid: '0' }, [], now)).toBe('Unavailable');
    expect(referenceStatus({ ...price, mid: '103' }, [], now)).toBe('Unavailable');
    expect(referenceStatus({ ...price, generatedAt: '?' }, [], now)).toBe('Unavailable');
  });

  test('a current board cannot make an old reference look new, even in accessible names', () => {
    const board = snapshot();
    board.rows[0].reference!.generatedAt = new Date(Date.now() - 91_000).toISOString();
    for (const html of [...pages(board), ...pages(snapshot(), true)]) {
      expect(html).toContain('Stale');
      expect(html).not.toContain('101.234');
    }
    board.rows[0].listings[0].flags = ['TRADING_HALT'];
    for (const html of pages(board)) {
      expect(html).toContain('Halted');
      expect(html).not.toContain('101.234');
    }
    board.rows[0].listings[0].flags = [];
    board.rows[0].reference = null;
    for (const html of pages(board)) expect(html).toContain('Reference price unavailable');
  });

  test('a reference warning in the controls is not announced a second time as missing', () => {
    const html = render(<ComparisonAnalysis asset={asset} quote={null} reference={null}
      selectedId="" onSelect={noop} loading={false} error="" statusAnnounced/>);
    expect(html).not.toContain('Reference price unavailable');
  });

  test('stale, halted and missing references take precedence over old compare amounts', () => {
    for (const status of ['Stale','Halted','Unavailable'] as const) {
      const html = render(<CompareControls asset={asset} assets={[asset]} watch={[]} onStar={noop}
        onPick={noop} side="buy" onSide={noop} amount="50" onAmount={noop} unit="share" loading={false}
        refresh={noop} error="" reference="101.234" priceStatus={status}/>);
      expect(html).toContain('Reference price ' + status.toLowerCase() + '.');
      expect(html).toContain('class="deal-hint" role="status"');
      expect(html).not.toContain('101.234');
    }
  });
});

test('unquoted comparison-only markets give recovery guidance without claiming fees or showing zero', () => {
  for (const asset of allAssets([])) {
    const data: Markets = { ticker: asset.ticker, amount: '100', side: 'buy', currency: 'USDC',
      unit: asset.ticker === 'XAU' ? 'troy oz' : 'unit',
      offers: [{ symbol: asset.ticker, issuer: 'Issuer', address: '0xa', network: 'Ethereum',
        source: 'KyberSwap', comparisonOnly: true, result: null }] };
    const page = (loading: boolean) => render(<ComparisonAnalysis asset={asset} quote={null}
      reference={null} selectedId="" onSelect={noop} unit={data.unit} loading={false} error=""
      other={{ loading, failed: false, data, now: Date.now(), active: '', pick: noop }}/>);
    const html = page(false);
    expect(html).toContain('No current price for ' + asset.ticker);
    expect(html).toContain('Try refreshing in a moment.');
    expect(html).not.toMatch(/Venue fees included|\$0\.00|Select an available quote/);
    expect(page(true)).not.toContain('No current price');
  }
});

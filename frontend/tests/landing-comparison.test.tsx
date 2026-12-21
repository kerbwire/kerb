import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Board, BoardListing } from '../../src/client';
import { isStaleBoard, LandingComparison } from '../src/components/LandingComparison';
import { findAsset } from '../src/live';

const listing: BoardListing = {
  listingId: 'rh', symbol: 'TSLA', issuer: 'robinhood', sharesPerToken: '1.0012345',
  buyPerShare: '232.0845', sellPerShare: null, spreadBps: null, buyVsRefBps: null,
  sellVsRefBps: null, flags: [], unavailable: null,
};
const board: Board = {
  asOf: '2026-01-01T00:00:00Z', probeUsd: '25', note: '',
  rows: [{
    ticker: 'TSLA', name: 'Tesla', listings: [listing], reference: null, crossIssuerBuyGapBps: null, error: null,
  }],
};
function render(data: Board | undefined | null) {
  return renderToStaticMarkup(<LandingComparison board={data} selection="AAPL" select={() => {}} retry={() => {}} />);
}

test('uses the configured stock, timestamp and quote size, with decimal rounding', () => {
  const html = render(board);
  expect(html).toContain('One listing.');
  expect(html).toContain('ticker=TSLA');
  expect(html).toContain(board.asOf);
  expect(html).toContain('$25 purchase');
  expect(html).toContain('$232.085');
  expect(html).toContain('1.00123');
  expect(html).not.toContain('AAPL');
});

test('distinguishes loading and failed requests from absent or blocked prices', () => {
  expect(render(undefined)).toContain('Loading prices');
  expect(render(null)).toContain('Try again');
  for (const item of [{ ...listing, buyPerShare: null }, { ...listing, unavailable: 'PAUSED' }]) {
    const html = render({ ...board, rows: [{ ...board.rows[0], listings: [item] }] });
    expect(html).toContain('Prices unavailable for TSLA');
    expect(html).not.toContain('$232.085');
    expect(html).not.toContain('$0.000');
  }
});

test('exact names and issuer symbols resolve against the catalog without prices', () => {
  const apple = { ticker: 'AAPL', name: 'Apple', listings: [{ symbol: 'AAPL' }, { symbol: 'AAPLon' }] };
  for (const term of [' Apple ', 'apple', 'AAPL', '$aapl', 'aaplon', '$AAPLon']) {
    expect(findAsset([apple], term)).toBe(apple);
  }
  for (const term of ['App', 'Apple Inc', '', null]) expect(findAsset([apple], term)).toBeUndefined();
  const exact = { ...apple, ticker: 'APPLE', name: 'Another stock' };
  expect(findAsset([apple, exact], 'APPLE')).toBe(exact);
});

test('old snapshots and failed refreshes label retained prices and allow a retry', () => {
  const now = Date.parse(board.asOf);
  expect(isStaleBoard(board.asOf, now + 89_999)).toBe(false);
  expect(isStaleBoard(board.asOf, now + 90_000)).toBe(true);
  expect(isStaleBoard('invalid', now)).toBe(true);
  const fresh = { ...board, asOf: new Date().toISOString() };
  expect(render(fresh)).not.toContain('Last known prices');
  expect(render({ ...board, asOf: new Date(Date.now() - 100_000).toISOString() })).toContain('Prices may be stale.');
  const failure = renderToStaticMarkup(
    <LandingComparison board={fresh} selection="TSLA" select={() => {}} retry={() => {}} refreshFailed />
  );
  expect(failure).toContain('Update failed.');
  expect(failure).toContain('$232.085');
  expect(failure).toContain('Refresh prices');
});

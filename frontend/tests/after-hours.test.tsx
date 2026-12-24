import { viewMatches } from '../src/dashboard/tapeSelection';
import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Asset, Board, BoardListing, BoardRow } from '../../src/client';
import { AfterHoursTape } from '../src/dashboard/AfterHoursTape';
import {
  buildAfterHoursTape,
  filterAndSortTape,
  formatSignedBps,
  getUsMarketSession,
  savedTape,
  vsRefBarGeometry,
} from '../src/dashboard/afterHoursModel';

const noop = () => {};

function makeAsset(ticker: string, name: string, issuers: ('robinhood' | 'ondo')[] = ['robinhood', 'ondo']): Asset {
  return {
    ticker,
    name,
    isin: `US000000${ticker.padEnd(4, '0').slice(0, 4)}`,
    listings: issuers.map((issuer, idx) => ({
      listingId: `${ticker.toLowerCase()}-${issuer}`,
      issuer,
      symbol: issuer === 'ondo' ? `${ticker}on` : ticker,
      address: `0x${String(idx + 1).repeat(40)}` as `0x${string}`,
      decimals: 18,
      conversion: issuer === 'ondo' ? 'ondo_svalue' : 'erc8056_ui_multiplier',
      verified: true,
    })),
  };
}

function makeListing(
  issuer: 'robinhood' | 'ondo',
  symbol: string,
  overrides: Partial<BoardListing> = {},
): BoardListing {
  return {
    listingId: `${symbol.toLowerCase()}-${issuer}`,
    issuer,
    symbol,
    sharesPerToken: '1',
    buyPerShare: '100.00',
    sellPerShare: '99.80',
    spreadBps: 20.0,
    buyVsRefBps: 0,
    sellVsRefBps: -20.0,
    flags: [],
    unavailable: null,
    ...overrides,
  };
}

function makeRow(
  ticker: string,
  name: string,
  asOf: string,
  mid: string | null,
  listings: BoardListing[],
  overrides: Partial<BoardRow> = {},
): BoardRow {
  return {
    ticker,
    name,
    reference: mid
      ? {
          source: 'robinhood_rhj',
          basis: 'per_share',
          bid: String(Number(mid) - 0.05),
          mid,
          ask: String(Number(mid) + 0.05),
          generatedAt: asOf,
          staleSeconds: 5,
        }
      : null,
    listings,
    crossIssuerBuyGapBps: null,
    error: null,
    ...overrides,
  };
}

describe('getUsMarketSession', () => {
  test('detects CLOSED_WEEKEND on Saturday and Sunday ET with countdown to Monday 9:30 AM ET', () => {
    // Saturday Jan 10, 2026 14:00 EST (UTC-5 -> 19:00Z)
    const sat = getUsMarketSession(new Date('2026-01-10T19:00:00Z'));
    expect(sat.state).toBe('CLOSED_WEEKEND');
    expect(sat.isClosed).toBe(true);
    expect(sat.headline).toBe('Wall Street is closed for the weekend.');
    expect(sat.etClock).toBe('Sat 2:00 PM EST');
    expect(sat.countdownLabel).toBe('Opens in 1d 19h 30m');

    // Sunday Jan 11, 2026 21:30 EST (UTC-5 -> Jan 12 02:30Z) -> 12h before Mon 9:30 AM EST
    const sun = getUsMarketSession(new Date('2026-01-12T02:30:00Z'));
    expect(sun.state).toBe('CLOSED_WEEKEND');
    expect(sun.isClosed).toBe(true);
    expect(sun.etClock).toBe('Sun 9:30 PM EST');
    expect(sun.countdownLabel).toBe('Opens in 12h');
  });

  test('detects CLOSED_OVERNIGHT before 4:00 AM ET and after 8:00 PM ET (including Friday night -> Monday open)', () => {
    // Tuesday Jan 13, 2026 21:58 EST (Jan 14 02:58Z) -> 11h 32m to Wed 9:30 AM EST
    const lateTue = getUsMarketSession(new Date('2026-01-14T02:58:00Z'));
    expect(lateTue.state).toBe('CLOSED_OVERNIGHT');
    expect(lateTue.isClosed).toBe(true);
    expect(lateTue.headline).toBe('Wall Street is closed.');
    expect(lateTue.etClock).toBe('Tue 9:58 PM EST');
    expect(lateTue.countdownLabel).toBe('Opens in 11h 32m');

    // Wednesday Jan 14, 2026 02:15 EST (07:15Z) -> 7h 15m to Wed 9:30 AM EST
    const earlyWed = getUsMarketSession(new Date('2026-01-14T07:15:00Z'));
    expect(earlyWed.state).toBe('CLOSED_OVERNIGHT');
    expect(earlyWed.isClosed).toBe(true);
    expect(earlyWed.countdownLabel).toBe('Opens in 7h 15m');

    // Friday Jan 23, 2026 20:30 EST (Jan 24 01:30Z) -> 2d 13h to Mon 9:30 AM EST
    const friNight = getUsMarketSession(new Date('2026-01-24T01:30:00Z'));
    expect(friNight.state).toBe('CLOSED_OVERNIGHT');
    expect(friNight.isClosed).toBe(true);
    expect(friNight.countdownLabel).toBe('Opens in 2d 13h');
    // Jan 19 is a holiday. The preceding Friday rolls to Tuesday morning.
    expect(getUsMarketSession(new Date('2026-01-17T01:30:00Z')).countdownLabel).toBe('Opens in 3d 13h');
    expect(getUsMarketSession(new Date('2026-01-19T15:00:00Z')).state).toBe('CLOSED_HOLIDAY');
    expect(getUsMarketSession(new Date('2026-12-24T17:59:00Z')).nextChangeAt).toBe('2026-12-24T18:00:00.000Z');
    expect(getUsMarketSession(new Date('2026-12-24T18:00:00Z')).nextChangeAt).toBe('2026-12-28T14:30:00.000Z');
  });

  test('detects PRE_MARKET (4:00-9:30 AM ET), REGULAR (9:30 AM-4:00 PM ET), and AFTER_HOURS (4:00-8:00 PM ET) in EDT', () => {
    // Wednesday Jul 8, 2026 07:15 EDT (UTC-4 -> 11:15Z)
    const pre = getUsMarketSession(new Date('2026-07-08T11:15:00Z'));
    expect(pre.state).toBe('PRE_MARKET');
    expect(pre.isClosed).toBe(true);
    expect(pre.headline).toBe('US pre-market · On-chain 24/7');
    expect(pre.etClock).toBe('Wed 7:15 AM EDT');
    expect(pre.countdownLabel).toBe('Opens in 2h 15m');

    // Wednesday Jul 8, 2026 11:45 EDT (UTC-4 -> 15:45Z)
    const reg = getUsMarketSession(new Date('2026-07-08T15:45:00Z'));
    expect(reg.state).toBe('REGULAR');
    expect(reg.isClosed).toBe(false);
    expect(reg.headline).toBe('US markets open · On-chain live');
    expect(reg.etClock).toBe('Wed 11:45 AM EDT');
    expect(reg.countdownLabel).toBe('Closes in 4h 15m');

    // Wednesday Jul 8, 2026 17:30 EDT (UTC-4 -> 21:30Z)
    const ah = getUsMarketSession(new Date('2026-07-08T21:30:00Z'));
    expect(ah.state).toBe('AFTER_HOURS');
    expect(ah.isClosed).toBe(true);
    expect(ah.headline).toBe('Wall Street after-hours · On-chain live');
    expect(ah.etClock).toBe('Wed 5:30 PM EDT');
    expect(ah.countdownLabel).toBe('Opens in 16h');
  });

  test('computes exact countdown across US daylight saving spring-forward weekend', () => {
    // Saturday Mar 7, 2026 12:00 EST (17:00Z) -> Monday Mar 9, 2026 09:30 EDT (13:30Z) = 44h 30m = 1d 20h 30m
    const springSat = getUsMarketSession(new Date('2026-03-07T17:00:00Z'));
    expect(springSat.state).toBe('CLOSED_WEEKEND');
    expect(springSat.countdownLabel).toBe('Opens in 1d 20h 30m');
    expect(springSat.nextChangeAt).toBe('2026-03-09T13:30:00.000Z');
  });
});

describe('buildAfterHoursTape & sorting', () => {
  const asOf = '2026-06-14T18:00:00.000Z';
  const assets: Asset[] = [
    makeAsset('AAPL', 'Apple'),
    makeAsset('NVDA', 'NVIDIA'),
    makeAsset('TSLA', 'Tesla'),
    makeAsset('COIN', 'Coinbase', ['robinhood']),
    makeAsset('MSTR', 'Strategy'),
    // Non-stock extra asset should be excluded from equity tape rows
    { ticker: 'XAU', name: 'Gold', isin: '', listings: [] },
  ];

  const board: Board = {
    asOf,
    probeUsd: '100',
    note: '',
    rows: [
      makeRow('AAPL', 'Apple', asOf, '200.00', [
        makeListing('robinhood', 'AAPL', {
          buyPerShare: '199.60',
          sellPerShare: '199.20',
          spreadBps: 20.1,
          buyVsRefBps: -20.0,
        }),
        makeListing('ondo', 'AAPLon', {
          buyPerShare: '200.50',
          sellPerShare: '199.90',
          spreadBps: 30.0,
          buyVsRefBps: 25.0,
        }),
      ]),
      makeRow('NVDA', 'NVIDIA', asOf, '140.00', [
        makeListing('robinhood', 'NVDA', {
          buyPerShare: '140.07',
          sellPerShare: '139.93',
          spreadBps: 10.0,
          buyVsRefBps: 5.0,
        }),
        makeListing('ondo', 'NVDAon', {
          buyPerShare: '141.12',
          sellPerShare: '140.50',
          spreadBps: 44.1,
          buyVsRefBps: 80.0,
        }),
      ]),
      makeRow('TSLA', 'Tesla', asOf, '250.00', [
        makeListing('robinhood', 'TSLA', {
          buyPerShare: '250.75',
          sellPerShare: '249.80',
          spreadBps: 38.0,
          buyVsRefBps: 30.0,
        }),
        makeListing('ondo', 'TSLAon', {
          buyPerShare: '251.25',
          sellPerShare: '250.10',
          spreadBps: 46.0,
          buyVsRefBps: 50.0,
        }),
      ]),
      makeRow('COIN', 'Coinbase', asOf, '300.00', [
        makeListing('robinhood', 'COIN', {
          buyPerShare: '299.10',
          sellPerShare: '298.50',
          spreadBps: 20.1,
          buyVsRefBps: -30.0,
        }),
      ]),
      makeRow('MSTR', 'Strategy', asOf, '400.00', [], { error: 'Quote unavailable' }),
    ],
  };

  test('scopes highlights and each tape ranking to saved stocks without changing the source', () => {
    const tape = buildAfterHoursTape(board, assets);
    const watch = ['TSLA', 'NVDA', 'NVDA', 'XAU', 'UNKNOWN', 'MSTR'];
    const saved = savedTape(tape.rows, watch);
    expect(saved.totalCount).toBe(3);
    expect(saved.activeCount).toBe(2);
    expect(saved.widestGap?.ticker).toBe('NVDA');
    expect(saved.biggestDiscount?.ticker).toBe('NVDA');
    expect(filterAndSortTape(saved.rows, 'discounts')).toHaveLength(0);
    expect(filterAndSortTape(saved.rows, 'tightest').map(r => r.ticker)).toEqual(['NVDA', 'TSLA']);
    expect(filterAndSortTape(saved.rows, 'gaps')).toHaveLength(saved.gapCount);
    expect(watch).toHaveLength(6);
    expect(tape.rows).toHaveLength(5);
  });

  test('never falls back to the full tape for empty or unsupported saves', () => {
    const { rows } = buildAfterHoursTape(board, assets);
    for (const watch of [[], ['XAU', 'UNKNOWN']]) {
      expect(savedTape(rows, watch)).toMatchObject({ totalCount: 0, rows: [], widestGap: null });
    }
  });

  test('counts parity rows exactly as the gap filter does', () => {
    const { rows } = buildAfterHoursTape(board, assets);
    const saved = savedTape([{ ...rows[0], gapBps: 0 }], [rows[0].ticker]);
    expect(saved.gapCount).toBe(1);
    expect(filterAndSortTape(saved.rows, 'gaps')).toHaveLength(saved.gapCount);
  });

  test('computes discount/near/premium status, cross-issuer gap, savings per $1k, and highlights accurately', () => {
    const tape = buildAfterHoursTape(board, assets);
    expect(tape.totalCount).toBe(5);
    expect(tape.activeCount).toBe(4);
    expect(tape.discountCount).toBe(2);
    expect(tape.gapCount).toBe(3);

    const aapl = tape.rows.find((r) => r.ticker === 'AAPL')!;
    expect(aapl.bestBuyPerShare).toBe('199.60');
    expect(aapl.bestIssuer).toBe('robinhood');
    expect(aapl.bestIssuerName).toBe('Robinhood');
    expect(aapl.bestSymbol).toBe('AAPL');
    expect(aapl.bestBuyVsRefBps).toBe(-20.0);
    expect(aapl.bestSellPerShare).toBe('199.90');
    expect(aapl.tightestSpreadBps).toBe(20.1);
    expect(aapl.gapBps).toBe(45.1);
    expect(aapl.savingsPer1k).toBe(4.51);
    expect(aapl.status).toBe('discount');

    const nvda = tape.rows.find((r) => r.ticker === 'NVDA')!;
    expect(nvda.status).toBe('near');
    expect(nvda.gapBps).toBe(75.0);
    expect(nvda.savingsPer1k).toBe(7.5);

    const tsla = tape.rows.find((r) => r.ticker === 'TSLA')!;
    expect(tsla.status).toBe('premium');

    const coin = tape.rows.find((r) => r.ticker === 'COIN')!;
    expect(coin.gapBps).toBeNull();
    expect(coin.savingsPer1k).toBeNull();
    expect(coin.liveIssuerCount).toBe(1);
    expect(coin.status).toBe('discount');

    const mstr = tape.rows.find((r) => r.ticker === 'MSTR')!;
    expect(mstr.status).toBe('unavailable');
    expect(mstr.bestBuyPerShare).toBeNull();

    // Spotlights
    expect(tape.biggestDiscount?.ticker).toBe('COIN');
    expect(tape.widestGap?.ticker).toBe('NVDA');
    expect(tape.widestGap?.savingsPer1k).toBe(7.5);
    expect(tape.tightestSpread?.ticker).toBe('NVDA');
  });

  test('filters and sorts correctly across all, discounts, gaps, and tightest tabs', () => {
    const tape = buildAfterHoursTape(board, assets);

    expect(filterAndSortTape(tape.rows, 'all').map((r) => r.ticker)).toEqual(['COIN', 'AAPL', 'NVDA', 'TSLA', 'MSTR']);
    expect(filterAndSortTape(tape.rows, 'discounts').map((r) => r.ticker)).toEqual(['COIN', 'AAPL']);
    expect(filterAndSortTape(tape.rows, 'gaps').map((r) => r.ticker)).toEqual(['NVDA', 'AAPL', 'TSLA']);
    expect(filterAndSortTape(tape.rows, 'tightest').map((r) => r.ticker)).toEqual(['NVDA', 'AAPL', 'COIN', 'TSLA']);
  });

  test('respects stale and halted references without fabricating discounts', () => {
    const staleNow = Date.parse(asOf) + 120_000;
    const staleTape = buildAfterHoursTape(board, assets, { now: staleNow });
    const aapl = staleTape.rows.find((r) => r.ticker === 'AAPL')!;
    expect(aapl.referenceStatus).toBe('Stale');
    expect(aapl.referenceMid).toBeNull();
    expect(aapl.bestBuyVsRefBps).toBeNull();
    expect(aapl.status).toBe('unavailable');
    // On-chain buy and cross-issuer gap remain accurate
    expect(aapl.bestBuyPerShare).toBe('199.60');
    expect(aapl.gapBps).toBe(45.1);

    const haltedBoard: Board = {
      ...board,
      rows: [
        makeRow('AAPL', 'Apple', asOf, '200.00', [
          makeListing('robinhood', 'AAPL', { buyPerShare: '198.00', buyVsRefBps: -100, flags: ['TRADING_HALT'] }),
        ]),
      ],
    };
    const haltedTape = buildAfterHoursTape(haltedBoard, [makeAsset('AAPL', 'Apple', ['robinhood'])]);
    expect(haltedTape.rows[0].referenceStatus).toBe('Halted');
    expect(haltedTape.rows[0].bestBuyVsRefBps).toBeNull();
  });

  test('formats signed bps and diverging bar geometry cleanly', () => {
    expect(formatSignedBps(-18.44)).toBe('-18.4 bps');
    expect(formatSignedBps(0)).toBe('0.0 bps');
    expect(formatSignedBps(-0.01)).toBe('0.0 bps');
    expect(formatSignedBps(24.56)).toBe('+24.6 bps');
    expect(vsRefBarGeometry(-50)).toEqual({ direction: 'discount', widthPct: 25 });
    expect(vsRefBarGeometry(180)).toEqual({ direction: 'premium', widthPct: 50 });
    expect(vsRefBarGeometry(0)).toEqual({ direction: 'zero', widthPct: 0 });
  });

  test('computes bps and status boundaries accurately even when precomputed listing bps are null', () => {
    const boundaryBoard: Board = {
      asOf,
      probeUsd: '100',
      note: '',
      rows: [
        makeRow('AAPL', 'Apple', asOf, '1000.00', [
          makeListing('robinhood', 'AAPL', { buyPerShare: '999.90', sellPerShare: '998.90', buyVsRefBps: null, spreadBps: null }),
        ]),
        makeRow('NVDA', 'NVIDIA', asOf, '1000.00', [
          makeListing('robinhood', 'NVDA', { buyPerShare: '999.91', sellPerShare: '999.00', buyVsRefBps: null, spreadBps: null }),
        ]),
        makeRow('TSLA', 'Tesla', asOf, '1000.00', [
          makeListing('robinhood', 'TSLA', { buyPerShare: '1001.49', sellPerShare: '1000.00', buyVsRefBps: null, spreadBps: null }),
        ]),
        makeRow('META', 'Meta', asOf, '1000.00', [
          makeListing('robinhood', 'META', { buyPerShare: '1001.50', sellPerShare: '1000.00', buyVsRefBps: null, spreadBps: null }),
        ]),
      ],
    };

    const tape = buildAfterHoursTape(boundaryBoard, []);
    expect(tape.rows.find((r) => r.ticker === 'AAPL')?.status).toBe('discount'); // -1.0 bps
    expect(tape.rows.find((r) => r.ticker === 'AAPL')?.tightestSpreadBps).toBe(10.0);
    expect(tape.rows.find((r) => r.ticker === 'NVDA')?.status).toBe('near'); // -0.9 bps
    expect(tape.rows.find((r) => r.ticker === 'TSLA')?.status).toBe('near'); // +14.9 bps
    expect(tape.rows.find((r) => r.ticker === 'META')?.status).toBe('premium'); // +15.0 bps
  });
});

describe('AfterHoursTape SSR render', () => {
  const weekendUtc = new Date('2026-06-14T18:00:00.000Z'); // Sunday 2:00 PM EDT
  const asOf = weekendUtc.toISOString();
  const assets = [makeAsset('AAPL', 'Apple'), makeAsset('NVDA', 'NVIDIA')];
  const board: Board = {
    asOf,
    probeUsd: '100',
    note: '',
    rows: [
      makeRow('AAPL', 'Apple', asOf, '200.00', [
        makeListing('robinhood', 'AAPL', { buyPerShare: '199.50', sellPerShare: '199.10', spreadBps: 20.1, buyVsRefBps: -25.0 }),
        makeListing('ondo', 'AAPLon', { buyPerShare: '200.40', sellPerShare: '199.80', spreadBps: 30.0, buyVsRefBps: 20.0 }),
      ]),
      makeRow('NVDA', 'NVIDIA', asOf, '140.00', [
        makeListing('robinhood', 'NVDA', { buyPerShare: '140.35', sellPerShare: '140.00', spreadBps: 25.0, buyVsRefBps: 25.0 }),
      ]),
    ],
  };

  test('renders weekend session banner, spotlights, live tape table, and 24/7 gold/yield strip', () => {
    const html = renderToStaticMarkup(
      <AfterHoursTape
        assets={assets}
        board={board}
        refreshBoard={noop}
        now={weekendUtc}
      />,
    );

    expect(html).toContain('24/7 ON-CHAIN LIVE');
    expect(html).toContain('Wall Street is closed for the weekend.');
    expect(html).toContain('Sun 2:00 PM EDT');
    expect(html).toContain('Opens in 19h 30m');
    expect(html).toContain('Best On-Chain Discount');
    expect(html).toContain('-25.0 bps');
    expect(html).toContain('Biggest Cross-Issuer Gap');
    expect(html).toContain('45.1 bps');
    expect(html).toContain('Save $4.51 per $1,000');
    expect(html).toContain('2/2');
    expect(html).toContain('Robinhood Chain stocks');
    expect(html).toContain('Single issuer');
    expect(html).toContain('/dashboard/compare?ticker=AAPL');
    expect(html).toContain('/dashboard/compare?ticker=XAU');
    expect(html).toContain('/dashboard/compare?ticker=syrupUSDC');
    expect(html).toContain('/dashboard/compare?ticker=USDY');
  });

  test('renders board error and stale notice cleanly without displaying stale Wall Street reference prices', () => {
    const html = renderToStaticMarkup(
      <AfterHoursTape
        assets={assets}
        board={board}
        boardError="Robinhood Chain prices are out of date."
        refreshBoard={noop}
        now={weekendUtc}
      />,
    );

    expect(html).toContain('Robinhood Chain prices are out of date.');
    expect(html).toContain('Stale');
    expect(html).not.toContain('$200.00');
    expect(html).toContain('$199.50');
  });

  test('renders loading state gracefully before board arrives', () => {
    const html = renderToStaticMarkup(
      <AfterHoursTape
        assets={assets}
        board={null}
        boardLoading
        refreshBoard={noop}
        now={weekendUtc}
      />,
    );

    expect(html).toContain('0/2');
    expect(html).toContain('Loading live on-chain discounts');
    expect(html).toContain('Wall Street is closed for the weekend.');
  });

  test('switches spotlight title to Closest to Wall Street when no discounts exist and renders regular session', () => {
    const regularUtc = new Date('2026-07-08T15:45:00.000Z'); // Wed 11:45 AM EDT
    const regAsOf = regularUtc.toISOString();
    const premiumOnlyBoard: Board = {
      asOf: regAsOf,
      probeUsd: '100',
      note: '',
      rows: [
        makeRow('NVDA', 'NVIDIA', regAsOf, '140.00', [
          makeListing('robinhood', 'NVDA', { buyPerShare: '140.07', sellPerShare: '139.95', spreadBps: 8.6, buyVsRefBps: 5.0 }),
        ]),
      ],
    };

    const html = renderToStaticMarkup(
      <AfterHoursTape
        assets={[makeAsset('NVDA', 'NVIDIA', ['robinhood'])]}
        board={premiumOnlyBoard}
        refreshBoard={noop}
        now={regularUtc}
      />,
    );

    expect(html).toContain('US markets open · On-chain live');
    expect(html).toContain('Closes in 4h 15m');
    expect(html).toContain('Closest to Wall Street');
    expect(html).not.toContain('Best On-Chain Discount');
    expect(html).toContain('+5.0 bps');
  });
});

describe('live Tape quote details', () => {
  const asOf = '2026-12-20T17:45:00Z';
  const snapshot = (listings: BoardListing[], error: string | null = null) => {
    const row = makeRow('AAPL', 'Apple', asOf, null, listings, { error });
    return buildAfterHoursTape({ asOf, probeUsd: '100', rows: [row], note: '' }, [], { boardError: true }).rows[0];
  };
  const buy = (symbol: string, buyPerShare: string | null, issuer: 'robinhood' | 'ondo' = 'robinhood') =>
    makeListing(issuer, symbol, { buyPerShare });

  test('keeps every eligible listing, stable ties and exact prices, even without a reference', () => {
    const quotes = [
      buy('HIGH', '101.123456789012345678'), buy('FIRST', '100.00', 'ondo'), buy('SECOND', '100'),
      buy('THIRD', '100.2495'), buy('TINY', '100.000000000000000001'),
      buy('ZERO', '0'), buy('NONE', null), buy('BAD', 'NaN'), buy('NEG', '-1'),
      { ...buy('OFF', '900'), unavailable: 'No quote' },
    ];
    const original = structuredClone(quotes);
    const row = snapshot(quotes);
    expect(row.bestSymbol).toBe('SECOND');
    expect(row.gapQuotes.map(q => [q.symbol, q.price, q.bps, q.lowest])).toEqual([
      ['FIRST', '100.00', 0, true], ['SECOND', '100', 0, true],
      ['TINY', '100.000000000000000001', 0, false], ['THIRD', '100.2495', 25, false],
      ['HIGH', '101.123456789012345678', 112.3, false],
    ]);
    expect(row.gapBps).toBe(112.3);
    expect(row.gapQuotes.at(-1)?.bps).toBe(row.gapBps);
    expect(row.gapQuotes.map(q => q.issuer)).toEqual(['Ondo GM', 'Robinhood', 'Robinhood', 'Robinhood', 'Robinhood']);
    expect(quotes).toEqual(original);
  });

  test('distinguishes parity from sub-tenth differences for listings of one issuer', () => {
    const equal = snapshot([buy('A', '3.0'), buy('B', '3')]);
    const near = snapshot([buy('A', '3.00000000000000001'), buy('B', '3')]);
    expect(equal.gapBps).toBe(0);
    expect(equal.gapQuotes.every(q => q.lowest)).toBeTrue();
    expect(near.gapBps).toBe(0);
    expect(near.gapQuotes.map(q => q.lowest)).toEqual([true, false]);
    expect(snapshot([buy('A', '4'), buy('B', '3')]).gapBps).toBe(3333.3);
  });

  test('an error or fewer than two eligible buys leaves no gap to expand', () => {
    const buys = [buy('A', '8'), buy('B', '9')];
    for (const row of [snapshot([]), snapshot(buys.slice(1)), snapshot(buys, 'offline')]) {
      expect(row.gapBps).toBeNull();
      expect(row.gapQuotes).toEqual([]);
    }
  });
});

describe('saved view matches', () => {
  const asOf = '2026-12-20T17:44:57Z';
  const tickers = ['ZZZ','AAA','MMM','PPP','NNN','XXX'];
  const board: Board = { asOf, probeUsd: '100', note: '', rows: tickers.map((ticker,i) =>
    makeRow(ticker, 'Company ' + ticker, asOf, '101', i === 5 ? [] : [
      makeListing('robinhood', ticker, { buyVsRefBps: -10 + i }),
      makeListing('ondo', ticker + 'on', { buyPerShare: ['100.50','100.499','100','102','101'][i] }),
    ])) };
  const markets = buildAfterHoursTape(board, []);
  const source = { markets, saved: savedTape(markets.rows, ['ZZZ','NNN','XXX']) };
  const view = { filter: 'gaps' as const, savedOnly: false, search: '', minimumGap: 0 };

  test('preview shows only the first three ranked tickers with exact remainder, including parity', () => {
    expect(viewMatches(source, view)).toEqual({ count: 5, tickers: ['PPP','NNN','ZZZ'], more: 2, missing: 0 });
    expect(viewMatches(source, { ...view, minimumGap: 50 })).toEqual({ count: 3, tickers: ['PPP','NNN','ZZZ'], more: 0, missing: 0 });
    expect(viewMatches(source, { ...view, search: 'unknown,' })).toEqual({ count: 0, tickers: [], more: 0, missing: 0 });
    expect(markets.rows.map(row => row.ticker)).toEqual(tickers);
  });

  test('preview follows current stars, available rows, search and tab without changing saved settings', () => {
    const watch = { ...view, savedOnly: true, search: '$ZZZ; NNN, PPP' };
    expect(viewMatches(source, watch).tickers).toEqual(['NNN','ZZZ']);
    expect(viewMatches({ ...source, saved: savedTape(markets.rows, ['PPP']) }, watch).tickers).toEqual(['PPP']);
    expect(viewMatches(source, { ...watch, filter: 'discounts' }).tickers).toEqual(['ZZZ','NNN']);
    expect(viewMatches(source, { ...view, filter: 'all', search: 'Company X' })).toEqual({
      count: 1, tickers: ['XXX'], more: 0, missing: 1,
    });
    expect(watch.search).toBe('$ZZZ; NNN, PPP');
  });
});

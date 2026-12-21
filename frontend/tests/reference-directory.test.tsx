import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup as render } from 'react-dom/server';
import type { Asset, ReferenceCatalog, ReferencePrice } from '../../src/client';
import { allAssets, matchesAsset } from '../src/dashboard/Markets';
import { Overview, Watchlist } from '../src/dashboard/Overview';
import { marketIssuers } from '../src/dashboard/DirectoryControls';
import { findReference, referenceAssets, ReferenceContext } from '../src/dashboard/references';

const noop = () => {};
const native: Asset = { ticker: 'AAPL', name: 'Apple', isin: 'US0378331005', listings: [] };
const price: ReferencePrice = {
  ticker: 'AMD', mid: '103.055', bid: '103.05', ask: '103.06',
  generatedAt: '2026-12-18T16:21:53.000Z', stale: false, halted: false,
};
const row = { ticker: 'AMD', name: 'Advanced Micro Devices', isin: 'US0079031078', referenceOnly: true, price } as const;
const catalog: ReferenceCatalog = { source: 'robinhood_rhj', currency: 'USD', basis: 'per_share', tickers: [row] };
const existing = allAssets([native]);
const references = referenceAssets(existing, catalog);
const reference = references[0]!;
const props = { board: null, boardLoading: false, boardError: 'Issuer board unavailable', toggleWatch: noop, watch: [row.ticker] };
function overview(value: ReferencePrice | null, assets: Asset[] = references) {
  return render(<ReferenceContext.Provider value={{ prices: { AMD: value }, refresh: noop, pending: false, failed: false }}>
    <Overview assets={assets} activity={null} {...props}/>
  </ReferenceContext.Provider>);
}

describe('underlying directory', () => {
  test('never shadows registry symbols, ISINs, token aliases or extra markets', () => {
    expect(referenceAssets(existing)).toEqual([]);
    for (const conflict of [{ ticker: 'AAPL' }, { ticker: 'AAPLON' }, { ticker: 'AAPLX' },
      { isin: native.isin }, { ticker: 'XAU' }, { ticker: 'SYRUPUSDC' }]) {
      expect(referenceAssets(existing, { ...catalog, tickers: [{ ...row, ...conflict }] })).toEqual([]);
    }
    expect(reference.listings).toEqual([]);
    expect(marketIssuers(reference)).toEqual([]);
  });

  test('search and direct links resolve real names, tickers and ISINs without guessing wrapped tokens', () => {
    for (const term of [' $amd ', 'advanced micro devices', row.isin]) {
      expect(findReference(references, term)).toBe(reference);
      expect(matchesAsset(reference, term)).toBeTrue();
    }
    expect(matchesAsset(reference, 'micro dev')).toBeTrue();
    for (const term of ['AMDON', 'AMDX', 'AAPL']) {
      expect(findReference(references, term)).toBeUndefined();
      expect(matchesAsset(reference, term)).toBeFalse();
    }
  });

  test('keeps price-only rows distinct from issuer comparisons in the directory and saved shortcuts', () => {
    const html = overview(price, [...existing, ...references]);
    for (const text of ['Issuer quotes', 'Reference only', 'Price only', '$103.055', '16:21', 'View reference for AMD',
      'Remove AMD from watchlist', 'Compare AAPL', 'Compare XAU', 'Issuer board unavailable']) expect(html).toContain(text);
    expect(html).not.toContain('Compare AMD');
    expect(overview(price)).not.toContain('Issuer board unavailable');
  });

  test('does not substitute the issuer board, an old price or zero when a reference goes missing', () => {
    const missing = overview(null);
    expect(missing).toContain('Reference price unavailable');
    expect(missing).toContain('Additional share prices unavailable');
    expect(missing).not.toMatch(/\$0|103\.055/);
    for (const [status, change] of [['Halted', { halted: true }], ['Stale', { stale: true }]] as const) {
      const html = overview({ ...price, ...change });
      expect(html).toContain(status);
      expect(html).not.toContain('$103.055');
    }
  });

  test('waits for a saved reference on reload without suggesting a different ticker', () => {
    const html = render(<Watchlist assets={existing} loadingReferences {...props}/>);
    expect(html).toContain('Loading saved assets');
    expect(html).not.toMatch(/Saved assets unavailable|Suggested|AAPL|Chart time range/);
  });
});

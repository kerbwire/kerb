import { expect, test } from 'bun:test';
import { renderToStaticMarkup as render } from 'react-dom/server';
import type { ApiConfig, Asset } from '../../src/client';
import { Overview } from '../src/dashboard/Overview';
import { allAssets } from '../src/dashboard/Markets';
import { needsIssuerBoard, startupConfigReader } from '../src/dashboard/marketRequests';
import type { ReferenceAsset } from '../src/dashboard/references';

const config = { mode: 'data', routingEnabled: false } as ApiConfig;
const native: Asset[] = [{ ticker: 'AAPL', name: 'Apple', isin: 'US0378331005', listings: [] }];
const refs: ReferenceAsset[] = [
  { ticker: 'AMD', name: 'AMD', isin: 'US0079031078', listings: [], referenceOnly: true },
  { ticker: 'AMAT', name: 'Applied Materials', isin: 'US0382221051', listings: [], referenceOnly: true },
];
const directory = [...allAssets(native), ...refs];

test('the dashboard and app share an in-flight config request, without caching resolved settings', async () => {
  let calls = 0;
  const load = startupConfigReader(async () => { calls++; return config; });
  const app = load(), dashboard = load();
  expect(app).toBe(dashboard);
  expect(await app).toBe(config);
  expect(calls).toBe(1);
  expect(await load()).toBe(config);
  expect(calls).toBe(2);
});

test('a failed config request is retryable and never cached as a successful read', async () => {
  let calls = 0;
  const load = startupConfigReader(async () => {
    if (++calls === 1) throw new Error('Offline');
    return config;
  });
  const statuses = await Promise.allSettled([load(), load()]);
  expect(statuses.map(x => x.status)).toEqual(['rejected', 'rejected']);
  expect(await load()).toBe(config);
  expect(calls).toBe(2);
});

test('single-symbol views skip the full board unless a trading deployment needs native prices', () => {
  expect(needsIssuerBoard('/compare', '', null, [], [], true)).toBeFalse();
  for (const symbol of ['', 'AMD', 'AMAT', 'UNKNOWN', 'XAU', 'USDY']) {
    expect(needsIssuerBoard('/compare', symbol, native, [], directory, false)).toBeFalse();
  }
  for (const mode of [undefined, 'data'] as const) {
    expect(needsIssuerBoard('/compare', 'AAPL', native, [], directory, false, mode)).toBeFalse();
  }
  expect(needsIssuerBoard('/compare', 'AAPL', native, [], directory, false, 'trade')).toBeTrue();
  expect(needsIssuerBoard('/compare', 'XAU', native, [], directory, false, 'trade')).toBeFalse();
  expect(needsIssuerBoard('', '', native, [], directory, false)).toBeTrue();
  expect(needsIssuerBoard('/baskets', '', native, [], directory, false)).toBeTrue();
  expect(needsIssuerBoard('/after-hours', '', native, [], directory, false)).toBeTrue();
  expect(needsIssuerBoard('/receipts', 'AAPL', native, [], directory, false)).toBeFalse();
});

test('saved price-only symbols avoid the board while suggestions and mixed portfolios keep it', () => {
  const watch = (saved: string[], pending = false) =>
    needsIssuerBoard('/watchlist', '', native, saved, pending ? allAssets(native) : directory, pending);
  expect(needsIssuerBoard('/watchlist', '', null, ['AMD'], [], true)).toBeFalse();
  expect(watch(['AMD'], true)).toBeFalse();
  expect(watch(['AMD', 'AMAT'])).toBeFalse();
  expect(watch(['XAU'])).toBeFalse();
  expect(watch(['AAPL', 'AMD'])).toBeTrue();
  expect(watch(['UNKNOWN'])).toBeTrue();
  expect(watch([])).toBeTrue();
});

test('saved references display their full tickers even when they start with the same letters', () => {
  const html = render(<Overview assets={directory} board={null} boardError="" boardLoading={false}
    watch={['AMD', 'AMAT', 'AAPL']} toggleWatch={() => {}} activity={null} />);
  for (const ticker of ['AMD', 'AMAT']) {
    expect(html).toContain('aria-label="View reference for ' + ticker + '"><span>' + ticker + '</span></a>');
  }
  expect(html).toContain('aria-label="Compare AAPL"><span class="asset-logo');
  expect(html).toContain('aria-label="Market filters" aria-haspopup="dialog" aria-expanded="false"');
});

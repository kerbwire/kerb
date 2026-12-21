import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PremiumHistory } from '../../src/client';
import { PriceHistory } from '../src/dashboard/PriceHistory';

const from = '2026-01-02T13:00:00Z';
const to = '2026-01-02T14:00:00Z';

function point(minute: number, reference: string | null, buy: string | null): PremiumHistory['points'][number] {
  return {
    t: new Date(Date.parse(from) + minute * 60_000).toISOString(),
    session: 'off_hours',
    reference,
    listings: [{ symbol: 'TSLAon', issuer: 'ondo', buyPerShare: buy, sellPerShare: '99.98765432', buyVsRefBps: null, sellVsRefBps: null, maxAbsBuyVsRefBps: null }],
  };
}

function render(points: PremiumHistory['points'], interval: PremiumHistory['interval'] = '5m', range = { from, to }) {
  return renderToStaticMarkup(<PriceHistory history={{ ticker: 'TSLA', interval, ...range, points }} />);
}

test('preserves elapsed time and breaks traces for missing buckets and missing issuer marks', () => {
  const html = render([
    point(0, '100', '102'), point(5, '100', '103'), point(10, '101', null), point(15, '101', '102'),
    point(20, '102', '103'), point(45, '102.12345678', '103'), point(50, '102.87654321', null),
  ]);
  const buy = html.match(/<path class="price-history-series price-history-buy-0" d="([^"]+)"/)?.[1];
  const ref = html.match(/<path class="price-history-series price-history-reference" d="([^"]+)"/)?.[1];
  expect(buy).toMatch(/^M0\.000 [\d.]+L8\.333 [\d.]+M25\.000 [\d.]+L33\.333 [\d.]+$/);
  expect(ref).toMatch(/L33\.333 [\d.]+M75\.000 [\d.]+L83\.333 /);
  expect(html).toContain('class="price-history-dot" style="left:75%;');
  expect(html).toContain('13:30');
  expect(html).toContain('type="range"');
  expect(html).toMatch(/aria-valuetext="[^"]*13:50 UTC; Ondo GM TSLAon buy: unavailable; Reference: \$102\.87654321 per share"/);
});

test('lists exact prices newest first and keeps missing values with the right token', () => {
  const older = point(5, '100.00000001', '101');
  const newer = point(15, '102.87654321', null);
  newer.listings.unshift({ ...newer.listings[0], symbol: 'TSLAx', issuer: 'xstocks', buyPerShare: '103.12345678', sellPerShare: null });
  const html = render([older, newer]);
  expect(html).toContain('<summary>Price table</summary>');
  expect(html).toContain('role="region" aria-label="Historical prices" tabindex="0"');
  expect(html).toContain('<th scope="col" aria-sort="descending">Time (UTC)</th>');
  expect(html).toContain('<th scope="col">Reference</th><th scope="col">TSLAx buy</th><th scope="col">TSLAx sell</th><th scope="col">TSLAon buy</th><th scope="col">TSLAon sell</th>');
  const rows = [...html.matchAll(/<tr><th scope="row"><time [^>]+>([^<]+)<\/time><\/th>(.*?)<\/tr>/g)];
  expect(rows.map(([, time, values]) => [time, ...Array.from(values.matchAll(/<td>([^<]+)<\/td>/g), match => match[1])])).toEqual([
    ['13:15', '$102.87654321', '$103.12345678', '—', '—', '$99.98765432'],
    ['13:05', '$100.00000001', '—', '—', '$101', '$99.98765432'],
  ]);
});

test('adds short dates when the period crosses midnight UTC', () => {
  const html = render([point(-780, '100', '102'), point(-785, '101', '103')], '5m', {
    from: '2026-01-01T23:50:00Z', to: '2026-01-02T00:05:00Z',
  });
  expect(html).toContain('>Jan 2 00:00</time>');
  expect(html).toContain('>Jan 1 23:55</time>');
});

test('renders flat one-minute prices and shows a lone point without an invented line', () => {
  const flat = render([point(7, null, '100.12345678'), point(8, null, '100.12345678')], '1m');
  expect(flat).toContain('d="M11.667 50.000L13.333 50.000"');
  const single = render([point(30, '100.12345678', null)]);
  expect(single).toContain('class="price-history-dot" style="left:50%;');
  expect(single).not.toMatch(/<path class="price-history-series/);
  expect(single).not.toContain('type="range"');
  expect(single).toContain('$100.12345678');
});

test('distinguishes unavailable history, empty histories and observations with only sell prices', () => {
  expect(renderToStaticMarkup(<PriceHistory history={null} />)).toContain('History unavailable.');
  const empty = render([]);
  expect(empty).toContain('No history observations for this period');
  expect(empty).not.toContain('<summary>Price table</summary>');
  const onlySell = render([point(0, null, null)]);
  expect(onlySell).toContain('No reference or buy prices for this period.');
  expect(onlySell).toContain('<td>$99.98765432</td>');
  expect(onlySell).not.toContain('<svg');
});

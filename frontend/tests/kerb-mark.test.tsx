import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Asset } from '../../src/client';
import { KerbMark, MarkReading } from '../src/dashboard/KerbMark';
import { estimateMark, unavailable } from '../../src/markets/mark-model';

const now = Date.parse('2026-12-20T15:00:00Z');
test('exposes only supported stocks and no price on an unopened panel', () => {
  expect(renderToStaticMarkup(<KerbMark assets={[]}/>)).toBe('');
  const html = renderToStaticMarkup(<KerbMark assets={[{ ticker: 'AAPL', listings: [{}] } as Asset]}/>);
  expect(html).toContain('Off-hours estimates');
  expect(html).not.toContain('$');
});
test('shows contributor depth and range only before expiry and separates historical values', () => {
  const source = { network: 'Robinhood Chain', bid: '199', ask: '201', depth: 1000 as const,
    asOf: new Date(now).toISOString(), expiresAt: new Date(now + 30000).toISOString() };
  const estimate = estimateMark('NVDA', [{ ...source, issuer: 'Robinhood' }, { ...source, issuer: 'xStocks', network: 'Solana' }], now);
  const render = (n: number) => renderToStaticMarkup(<MarkReading now={n} data={{ estimate,
    recent: [{ time: new Date(now - 100000).toISOString(), value: '188', sources: 2 }] }}/>);
  const html = render(now + 10000);
  expect(html).toContain('oldest input 10s');
  expect(html).toContain('xStocks');
  expect(html).toContain('Bid to ask');
  expect(html).toContain('unverified');
  const expired = render(now + 30000);
  expect(expired).toContain('Estimate expired');
  expect(expired).not.toContain('$200');
  expect(expired).toContain('Recent observations');
});
test('draws only recorded estimates and breaks the trace across missing cycles', () => {
  const source = { network: 'Robinhood Chain', bid: '199', ask: '201', depth: 1000 as const,
    asOf: new Date(now).toISOString(), expiresAt: new Date(now + 30000).toISOString() };
  const estimate = estimateMark('AAPL', [{ ...source, issuer: 'Robinhood' },
    { ...source, issuer: 'xStocks', network: 'Solana' }], now);
  const recent = [0, 25, 120, 145, -400].map(minutes => ({
    time: new Date(now - minutes * 60000).toISOString(), sources: 2, value: '199',
  }));
  const render = (data = estimate, count = recent.length) =>
    renderToStaticMarkup(<MarkReading data={{ estimate: data, recent: recent.slice(0,count) }} now={now}/>);
  const html = render();
  expect(html).toContain('4 readings');
  expect(html).toContain('Inspect recorded estimates');
  expect(html).toMatch(/class="mark-trace"[^>]*d="M[\d. ]+L[\d. ]+M[\d. ]+L[\d. ]+"/);
  expect(html).not.toContain('NaN');
  expect(render(estimate, 1)).toContain('One reading saved');
  expect(render(estimate, 0)).not.toContain('mark-trace');
  expect(render({ ...estimate, value:'300' })).not.toContain('mark-dial');
  expect(render({ ...estimate, sources:estimate.sources.map(r => ({ ...r, expiresAt:source.asOf })) }))
    .not.toContain('mark-dial');
});

test('explains failure modes without exposing a simulated mark', () => {
  for (const status of ['regular','divergent','halted','insufficient'] as const) {
    const html = renderToStaticMarkup(<MarkReading data={{ estimate: unavailable('TSLA', status, now), recent: [] }} now={now}/>);
    expect(html).toContain('role="status"');
    expect(html).not.toContain('estimated USD per share');
  }
});

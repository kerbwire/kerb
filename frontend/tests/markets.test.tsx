import React from 'react';
import { test, expect } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { Access, OtherRows } from '../src/dashboard/Markets';
test('scenario control is explanatory and does not enable a transaction', () => {
  const html = renderToStaticMarkup(<Access trade={false} eligibility={null} external error="" />);
  expect(html).toContain('Compare only');
  expect(html).toContain('Test a scenario');
  expect(html).not.toContain('Review route');
});
test('view-only status takes precedence over wallet and region messages', () => {
  for (const external of [true, false]) {
    const html = renderToStaticMarkup(<Access trade={false} eligibility={null} external={external} error="Checking access…" />);
    expect(html).toContain('This dashboard is view only. Trading is disabled.');
    expect(html).not.toMatch(/wallet review|Checking access/);
  }
});
test('expired cross-network output is never displayed as a current price', () => {
  const html = renderToStaticMarkup(
    <OtherRows
      data={{
        ticker: 'XAU',
        side: 'buy',
        amount: '1',
        currency: 'USDC',
        unit: 'troy oz',
        offers: [
          {
            symbol: 'PAXG',
            issuer: 'Paxos Gold',
            network: 'Ethereum',
            address: '0xa',
            source: 'KyberSwap',
            comparisonOnly: true,
            result: {
              price: '12',
              tokens: '3',
              multiplier: '1',
              output: '3',
              gasUsd: null,
              observedAt: new Date(0).toISOString(),
              expiresAt: new Date(1).toISOString(),
            },
          },
        ],
      }}
      loading={false}
      failed={false}
      active=""
      pick={() => {}}
      cost={false}
      now={2}
    />,
  );
  expect(html).toContain('Expired');
  expect(html).not.toContain('3 troy oz');
});

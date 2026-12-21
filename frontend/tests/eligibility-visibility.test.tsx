import React, { type ComponentProps } from 'react';
import { expect, test } from 'bun:test';
import { renderToStaticMarkup as render } from 'react-dom/server';
import type { Eligibility, RouteOption } from '../../src/client';
import { extraAssets } from '../../src/markets/model';
import { SelectedOffer } from '../src/dashboard/SelectedOffer';

type Props = ComponentProps<typeof SelectedOffer>;
type View = NonNullable<Props['trade']>;
const eligible: Eligibility = {
  country: 'DE', regionKnown: true, regionExcluded: false, legalSignOffCoversRegion: true,
  paused: false, routingEnabled: true, testerMode: false, testerApproved: null, canTrade: true, rulesVersion: 'fixture',
};
const view: View = {
  eligibility: eligible, error: '', routingEnabled: true, wallet: true, external: false, unresolved: false,
  reviewAllowed: true, expired: false, quoting: false,
};
const route = {
  issuer: 'robinhood', symbol: 'TSLA', gas: { usd: null }, decimals: 6, expectedOutRaw: '2000',
  totalInRaw: '1000000', expectedShares: '0.002', expectedNetUsd: '1',
} as RouteOption;
const props: Props = { route, side: 'buy', expired: false, unit: 'share', open: false, onToggle() {} };
function summary(update: Partial<View>, change: Partial<Props> = {}) {
  return render(<SelectedOffer {...props} trade={{ ...view, ...update }} {...change} />);
}

test('a collapsed trade summary shows a restricted country separately from a country awaiting approval', () => {
  for (const [country, excluded, message] of [
    ['US', true, 'Trading is not offered in your region.'],
    ['CA', true, 'Trading is not offered in your region.'],
    ['DE', false, 'Trading isn’t available in your region yet.'],
  ] as const) {
    const html = summary({ reviewAllowed: false, wallet: false, eligibility: {
      ...eligible, country, regionExcluded: excluded, legalSignOffCoversRegion: false, canTrade: false,
    }});
    expect(html).toContain(excluded ? 'Region restricted' : 'Trading locked');
    expect(html).toContain(country + '</span>');
    expect(html).toContain(message);
    expect(html).toContain('role="status"');
    expect(html).not.toContain('Review route');
    expect(html).not.toContain('Open Wallet');
    expect(html).not.toContain(' hidden=');
  }
});

test('unknown location, failed checks and tester-only access never claim eligibility', () => {
  const unknown = { ...eligible, regionKnown: false, country: null, canTrade: false, legalSignOffCoversRegion: false };
  const missing = summary({ eligibility: unknown, wallet: false, reviewAllowed: false });
  expect(missing).toContain('Region unknown');
  expect(missing).not.toContain('Wallet');
  expect(summary({ eligibility: { ...unknown, testerMode: true, testerApproved: false }, reviewAllowed: false })).toContain('approved wallet');
  for (const [change, message] of [
    [{ eligibility: null }, 'Checking eligibility'],
    [{ error: 'Unable to check eligibility.' }, 'Unable to check eligibility.'],
    [{ routingEnabled: false }, 'Trading unavailable'],
    [{ eligibility: { ...eligible, paused: true, canTrade: false } }, 'Trading paused'],
  ] as const) {
    const html = summary(change);
    expect(html).toContain(message);
    expect(html).not.toContain('Region check passed');
    expect(html).not.toContain('Review route');
  }
});

test('a viewer can see the passed region and the wallet requirement without opening details', () => {
  const html = summary({ wallet: false, reviewAllowed: false });
  expect(html).toContain('Region check passed');
  expect(html).toContain('Open Wallet and connect on Robinhood Chain');
  expect(html).not.toContain('Review route');
});

test('the only summary button still opens the risk disclosure for a reviewable buy or sell', () => {
  for (const side of ['buy', 'sell'] as const) {
    const html = summary({}, { side });
    expect(html).toContain('Review route and risks');
    expect(html).toContain('aria-controls="desk-quote" aria-expanded="false"');
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).not.toContain('Sign region');
    const open = summary({}, { side, open: true });
    expect(open).toContain('Hide quote details');
    expect(open).toContain('aria-expanded="true"');
  }
});

test('stale, pending and missing offers cannot advertise review', () => {
  const expired = summary({ expired: true, reviewAllowed: false }, { expired: true });
  expect(expired).toContain('Refresh quotes');
  expect(expired).not.toContain('0.002 TSLA');
  expect(summary({ wallet: false, reviewAllowed: false }, { route: null })).not.toContain('Open Wallet');
  const pending = summary({ unresolved: true, reviewAllowed: false });
  expect(pending).toContain('Receipts');
  for (const html of [expired, pending, summary({ quoting: true }), summary({ reviewAllowed: false }), summary({}, { route: null })]) {
    expect(html).not.toContain('Review route');
    expect(html).toContain('Quote details and risks');
  }
});

test('external comparisons and the public data dashboard keep their original read-only actions', () => {
  const other = summary({ external: true, reviewAllowed: false }, { route: null });
  expect(other).toContain('Compare only');
  expect(other).not.toContain('Region check passed');
  const data = render(<SelectedOffer {...props} />);
  expect(data).not.toContain('offer-access');
  for (const html of [other, data]) {
    expect(html).not.toContain('Review route');
    expect(html).not.toContain('Open Wallet');
    expect(html).toContain('Quote details and risks');
  }
});

test('gold and credit offers keep missing and expired prices unavailable even after a valid stock review', () => {
  for (const { unit, symbols } of extraAssets) for (const symbol of symbols) {
    const stale = { tokens: '65', output: '65', multiplier: '1', price: '1', gasUsd: '3',
      observedAt: new Date(0).toISOString(), expiresAt: new Date(100).toISOString() };
    for (const result of [null, stale]) {
      const html = summary({ external: true }, {
        unit, route: null, expired: !!result, offer: {
          symbol, network: 'Ethereum', source: 'KyberSwap', address: 'fixture', issuer: 'Other market',
          comparisonOnly: true, result,
        },
      });
      expect(html).toContain('Compare only');
      expect(html).toContain('Fee unavailable');
      expect(html).not.toContain('65 ' + symbol);
      expect(html).not.toContain('Region check passed');
      expect(html).not.toContain('Review route');
      expect(html).not.toContain('Wallet');
    }
  }
});

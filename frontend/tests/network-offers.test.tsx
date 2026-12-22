import React from 'react';
import { test, expect } from 'bun:test';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { OtherDetails, OtherRows } from '../src/dashboard/Markets';
import { NetworkLinks, groupOffers } from '../src/dashboard/NetworkLinks';
import { SelectedOffer } from '../src/dashboard/SelectedOffer';
import { offerKey, type Markets } from '../../src/markets/model';

const market: Markets = {
  ticker: 'NVDA', currency: 'USDC', side: 'sell', amount: '1', unit: 'share',
  offers: (['Ethereum', 'BNB Chain'] as const).map((network,i) => ({
    network, issuer: 'xStocks', symbol: 'NVDAx', address: 'same-address', source: 'KyberSwap', comparisonOnly: true,
    result: { tokens: '1', output: String(104+i), price: String(104+i), multiplier: '1', gasUsd: '0.04',
      observedAt: new Date(0).toISOString(), expiresAt: new Date(30_000).toISOString() },
  })),
};
test('network branches group offers without mutating the underlying market or its choice', () => {
  const [eth, bnb] = market.offers;
  const shuffled = [bnb, eth, { ...eth, issuer: 'Ondo GM', address: 'other' }];
  const offers = groupOffers(shuffled);
  expect(shuffled[0]).toBe(bnb);
  expect(offers.map(o => o.network)).toEqual(['Ethereum', 'Ethereum', 'BNB Chain']);
  const html = render(<NetworkLinks native={2} offers={offers} selected={[false, false, false, true, false]}/>);
  expect(html.match(/class="network-node"/g)).toHaveLength(3);
  expect(html.match(/<path data-active=/g)).toHaveLength(5);
  expect(html.match(/<path data-active="true"/g)).toHaveLength(1);
  expect(html).toMatch(/class="network-node" data-active="true"[^>]*>Ethereum<\/b>/);
  expect(html).not.toContain('button');
  const single = render(<NetworkLinks native={0} offers={[eth]} selected={[true]}/>);
  expect(single).not.toContain('network-node');
});

test('a shared token address selects exactly one network and names its currency', () => {
  const [eth,bnb] = market.offers;
  expect(offerKey(eth)).not.toBe(offerKey(bnb));
  const html = render(<OtherRows data={market} loading={false} failed={false} pick={() => {}}
    active={offerKey(bnb)} now={500} cost={false}/>);
  expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
  expect(html.split('</button>')[0]).toContain('aria-pressed="false"');
  expect(html.split('</button>')[1]).toContain('BNB Chain · Binance-Peg USDC');
  const summary = render(<SelectedOffer route={null} offer={bnb} side="sell" unit="share"
    open={false} onToggle={() => {}} expired={false}/>);
  expect(summary).toContain('data-external="true"');
  expect(summary).toContain('data-selling="true"');
  expect(summary).toContain('xStocks · BNB Chain');
  expect(summary).toContain('105 Binance-Peg USDC');
  const detail = render(<OtherDetails offer={bnb} buy={false} now={500} unit="share"/>);
  expect(detail).toContain('105 Binance-Peg USDC');
  expect(detail).not.toContain('Review route');
});

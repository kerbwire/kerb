import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Asset } from '../../src/client';
import registry from '../../src/config/registry.rhc.json';
import pins from '../../src/markets/pins.json';
import { ContractLookup } from '../src/dashboard/ContractCheck';
import { checkContract, stockContracts } from '../src/dashboard/contractDirectory';

const assets = registry.tickers as unknown as Asset[];
const rows = stockContracts(assets);
const aapl = assets.find(a => a.ticker === 'AAPL')!;
const token = aapl.listings[0].address;
test('all directory entries round-trip on exactly their own network', () => {
  expect(rows.length).toBe(assets.reduce((n, a) => n + a.listings.length, 0) + 15 * 3 + 14 * 3);
  for (const r of rows) {
    const result = checkContract(rows, r.network, ' ' + r.address + '\n', r.ticker);
    expect(result.state).toBe('match');
    if (result.state === 'match') expect(result.entry.issuer).toBe(r.issuer);
    expect(checkContract(rows, r.network, r.address, 'DIFFERENT').state).toBe('mismatch');
  }
});
test('network, checksum and full identity must agree', () => {
  expect(checkContract(rows, 'Robinhood Chain', token.toLowerCase(), 'AAPL').state).toBe('match');
  expect(checkContract(rows, 'Robinhood Chain', token.replace(/[A-F]/, c => c.toLowerCase()), '').state).toBe('checksum');
  expect(checkContract(rows, 'Robinhood Chain', token + '0', '').state).toBe('invalid');
  expect(checkContract(rows, 'Ethereum', token, '').state).toBe('network');
  expect(checkContract(rows, 'Ethereum', '0x' + '1'.repeat(40), '').state).toBe('unknown');
  expect(checkContract(rows, 'Solana', '0x' + '1'.repeat(40), '').state).toBe('format');
  expect(checkContract(rows, 'Ethereum', 'AAPL', '').state).toBe('invalid');
  expect(checkContract(rows, 'Ethereum', pins.AAPL.mint, '').state).toBe('network');
  expect(checkContract(rows, 'Solana', pins.AAPL.mint.toLowerCase(), '').state).not.toBe('match');
  expect(checkContract(rows, 'Solana', '1'.repeat(36), '').state).toBe('invalid');
  for (const chain of ['Ethereum','BNB Chain'] as const) {
    expect(checkContract(rows, chain, pins.AAPL.xstockEvm, 'AAPL')).toMatchObject({
      state: 'match', entry: { network: chain, issuer: 'xStocks' },
    });
  }
  expect(checkContract(rows, 'Solana', pins.AAPL.ondoMint, 'AAPL')).toMatchObject({
    state: 'match', entry: { network: 'Solana', issuer: 'Ondo GM' },
  });
  expect(checkContract(rows, 'Solana', '', '').state).toBe('empty');
  expect(checkContract([...rows, ...rows], 'Robinhood Chain', token, '').state).toBe('ambiguous');
});
test('mismatched ISINs and price-only rows cannot vouch for external listings', () => {
  expect(stockContracts([{ ...aapl, listings: [] }])).toHaveLength(0);
  const changed = stockContracts([{ ...aapl, isin: 'incorrect' }]);
  expect(changed.map(r => r.network)).toEqual(aapl.listings.map(() => 'Robinhood Chain'));
  expect(checkContract(changed, 'Ethereum', pins.AAPL.ethereum, '').state).toBe('unknown');
});
test('shows the verified identity without a safety guarantee or a connected wallet', () => {
  const html = renderToStaticMarkup(<ContractLookup assets={assets} initial={token}/>);
  expect(html).toContain('Address matches the directory');
  expect(html).toContain('AAPL');
  expect(html).toContain('Robinhood Chain');
  expect(html).toContain('Token address or mint');
  expect(html).toContain('aria-pressed="true"');
  expect(html).toContain('Clear address');
  expect(html).not.toMatch(/<a\b|(?:href|src)="(?!\/logos\/)/);
  const blank = renderToStaticMarkup(<ContractLookup assets={assets}/>);
  expect(blank).toContain('Stocks and ETFs');
  expect(blank).not.toContain('Address matches the directory');
  const unavailable = renderToStaticMarkup(<ContractLookup assets={[]} initial={token}/>);
  expect(unavailable).toContain('Directory unavailable');
});

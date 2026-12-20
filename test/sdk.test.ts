import { expect, test } from 'bun:test';
import { ApiError, compare } from '../sdk/index';

const assets = async () => ({ tickers: [{ ticker: 'NVDA', name: 'Nvidia', isin: 'NVDA', listings: [] }] });
const query = { ticker: '$NVDAx', side: 'buy', amount: '1000.01' } as const;
const markets = async ({ ticker, side, amount }: { ticker: string; side: 'buy' | 'sell'; amount: string }) => ({
  ticker,
  side,
  amount,
  unit: 'share',
  currency: 'USDC' as const,
  offers: [],
});
const offline = async () => {
  throw new Error('offline');
};

test('SDK resolves issuer aliases and makes partial availability explicit', async () => {
  const data = await compare({ assets, quote: offline, markets }, query);
  expect(data.unavailable).toEqual(['Robinhood Chain']);
  expect(data.robinhoodChain).toBeNull();
  expect(data.otherMarkets).toMatchObject({ ...query, ticker: 'NVDA' });
});
test('SDK skips native quotes for external assets', async () => {
  const data = await compare({ assets, quote: offline, markets }, { ...query, ticker: 'PAXG' });
  expect(data.unavailable).toEqual([]);
  expect(data.ticker).toBe('XAU');
  expect(data.unit).toBe('troy oz');
});
test('SDK propagates access denials, total outages, invalid assets and cancellation', async () => {
  const denied = async () => {
    throw new ApiError('DENIED', 'Restricted', 451);
  };
  await expect(compare({ assets, quote: denied, markets }, query)).rejects.toThrow('Restricted');
  await expect(compare({ assets, quote: offline, markets: offline }, query)).rejects.toThrow('offline');
  await expect(compare({ assets, quote: offline, markets }, { ...query, ticker: '?' })).rejects.toThrow(
    'Unsupported asset',
  );
  await expect(
    compare({ assets, quote: offline, markets }, query, AbortSignal.abort(new Error('cancelled'))),
  ).rejects.toThrow('cancelled');
});

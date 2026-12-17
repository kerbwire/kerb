import { expect, test } from 'bun:test';
import { ApiError, type Quote, type QuoteRequest, type RouteOption } from '../../src/client';
import { availableSellShares, quoteSellMax } from '../src/dashboard/sellSizing';

const token = '0x1111111111111111111111111111111111111111';
const payment = '0x2222222222222222222222222222222222222222';
const listingId = 'nvda-ondo';
const selectedRoute: RouteOption = {
  routeId: 'selected', listingId, issuer: 'ondo', symbol: 'NVDAon', token, decimals: 18,
  routeLabel: 'Selected route', routeKey: 'sell|selected', tokenIn: token, tokenOut: payment,
  totalInRaw: '800000000000000000', swapInRaw: '800000000000000000', expectedOutRaw: '100000000', minOutRaw: '99000000',
  kerbFee: { bps: 0, raw: '0', usd: '0', token: payment, recipient: null },
  sharesPerToken: '1', expectedShares: '0.8', minShares: '0.8', expectedNetUsd: '100', minNetUsd: '99',
  execPricePerShare: '125', allInPricePerShare: null, gas: { units: '1', eth: '0', usd: null },
  premiumBps: null, impactBps: null, score: null, flags: [],
  conversion: { source: 'chain', readAt: 'now', normalizationVersion: 'v1', pending: null },
};
const otherRoute: RouteOption = {
  ...selectedRoute, routeId: 'other', listingId: 'nvda-robinhood', issuer: 'robinhood', symbol: 'NVDA', totalInRaw: '9999999999999999999999',
};
const overCap: Quote['refusals'][number] = {
  listingId, symbol: 'NVDAon', issuer: 'ondo', code: 'AMOUNT_TOO_LARGE', detail: 'max 100 USD per trade during the bounded MVP',
};

function sellQuote(amount: string, routes = [selectedRoute], refusals: Quote['refusals'] = []): Quote {
  return {
    quoteId: 'sell-quote', ticker: 'NVDA', name: 'NVIDIA', side: 'sell', amount, slippageBps: 75,
    createdAt: '2026-01-01T00:00:00Z', expiresAt: '2999-01-01T00:00:00Z', routes, refusals,
    reference: null, chainlink: [], disclosures: [],
  };
}

function input(quote: Parameters<typeof quoteSellMax>[0]['quote']): Parameters<typeof quoteSellMax>[0] {
  return { ticker: 'NVDA', listingId, balanceRaw: 2n * 10n ** 18n, shares: '2', capUsd: 100, pricePerShare: '125', quote, signal: new AbortController().signal };
}

test('converts non-unit ABI factors with full wallet precision and no exponent', () => {
  expect(availableSellShares(2_450_000n, 6, '1.001717991187472003')).toBe('2.45420907840930640735');
  expect(availableSellShares(10n ** 70n + 1n, 18, '1.000000000000000001'))
    .toBe(`1000000000000000001${'0'.repeat(34)}.${'000000000000000001'.repeat(2)}`);
});

test('sizes NVDA at the USD cap instead of quoting the full wallet or using the first-ranked issuer', async () => {
  const result = await quoteSellMax(input(async (request) => sellQuote(request.amount, [otherRoute, selectedRoute])));
  expect(result.amount).toBe('0.8');
  expect(result.limited).toBe(true);
  expect(result.quote.routes).toEqual([otherRoute, selectedRoute]);
});

test('clips a long fractional amount downward without labeling precision as a trade limit', async () => {
  const balanceRaw = 1_234_567_890_123_456_789n;
  const requests: string[] = [];
  const result = await quoteSellMax({
    ...input(async ({ amount }) => { requests.push(amount); return sellQuote(amount) }),
    balanceRaw, pricePerShare: null, shares: availableSellShares(balanceRaw, 18, '1.000000000000000001'),
  });
  expect(requests).toEqual(['1.234567890123456790234567890123']);
  expect(result.limited).toBe(false);
});

test('probes the largest representable request when the integer part exceeds the API width', async () => {
  const balanceRaw = 10n ** 40n;
  const requests: string[] = [];
  const result = await quoteSellMax({
    ...input(async ({ amount }) => { requests.push(amount); return sellQuote(amount) }),
    balanceRaw, pricePerShare: null, shares: availableSellShares(balanceRaw, 0, '1'),
  });
  expect(requests).toEqual(['9'.repeat(32)]);
  expect(result.limited).toBe(false);
});

test('keeps the smallest positive amount that fits the API width', async () => {
  const requests: string[] = [];
  const result = await quoteSellMax({
    ...input(async ({ amount }) => {
      requests.push(amount);
      return sellQuote(amount, [{ ...selectedRoute, totalInRaw: '1' }]);
    }),
    balanceRaw: 1n, shares: availableSellShares(1n, 30, '1'), pricePerShare: null,
  });
  expect(requests).toEqual([`0.${'0'.repeat(29)}1`]);
  expect(result.limited).toBe(false);
});

test('does not request a quote for an empty wallet or an unrepresentable amount', async () => {
  const requests: QuoteRequest[] = [];
  const base = input(async (request) => { requests.push(request); return sellQuote(request.amount) });
  await expect(quoteSellMax({ ...base, balanceRaw: 0n, shares: '0' })).rejects.toThrow('no wallet balance');
  await expect(quoteSellMax({ ...base, balanceRaw: 1n, shares: '1e-31' })).rejects.toThrow('too small');
  expect(requests).toEqual([]);
});

test('backs off modestly, then further, for both API cap errors and selected listing refusals', async () => {
  const requests: string[] = [];
  const result = await quoteSellMax(input(async ({ amount }) => {
    requests.push(amount);
    if (requests.length === 1) throw new ApiError('AMOUNT_TOO_LARGE', overCap.detail, 400);
    if (requests.length === 2) return sellQuote(amount, [otherRoute], [overCap]);
    return sellQuote(amount);
  }));
  expect(requests).toEqual(['0.8', '0.784', '0.7056']);
  expect(result.amount).toBe('0.7056');
  expect(result.limited).toBe(true);
});

test('reduces the probe using the selected route gross execution value if it exceeds the cap', async () => {
  const requests: string[] = [];
  const result = await quoteSellMax({
    ...input(async ({ amount }) => {
      requests.push(amount);
      return sellQuote(amount, [requests.length === 1 ? { ...selectedRoute, expectedOutRaw: '250000000' } : selectedRoute]);
    }),
    pricePerShare: null,
  });
  expect(requests).toEqual(['2', '0.784']);
  expect(result.limited).toBe(true);
});

test('stops retrying when the selected issuer repeatedly rejects the cap', async () => {
  const requests: string[] = [];
  await expect(quoteSellMax(input(async ({ amount }) => {
    requests.push(amount);
    return sellQuote(amount, [], [overCap]);
  }))).rejects.toThrow('Enter a smaller amount');
  expect(requests).toHaveLength(5);
});

test('won’t substitute an issuer or retry for another issuer’s refusal', async () => {
  const requests: string[] = [];
  await expect(quoteSellMax(input(async ({ amount }) => {
    requests.push(amount);
    return sellQuote(amount, [otherRoute], [{ ...overCap, listingId: 'unrelated-listing' }]);
  }))).rejects.toThrow('selected issuer');
  expect(requests).toHaveLength(1);
});

test('rejects quotes that spend over the wallet balance, spend zero, or have expired', async () => {
  const base = input(async ({ amount }) => sellQuote(amount, [otherRoute, { ...selectedRoute, totalInRaw: '2000000000000000001' }]));
  await expect(quoteSellMax(base)).rejects.toThrow('exceeds your wallet balance');
  await expect(quoteSellMax({ ...base, quote: async ({ amount }) => sellQuote(amount, [{ ...selectedRoute, totalInRaw: '0' }]) }))
    .rejects.toThrow('too small');
  await expect(quoteSellMax({ ...base, quote: async ({ amount }) => ({ ...sellQuote(amount), expiresAt: '2000-01-01T00:00:00Z' }) }))
    .rejects.toThrow('expired');
});

test('does not start another probe after cancellation', async () => {
  const controller = new AbortController();
  const requests: string[] = [];
  const base = input(async ({ amount }) => {
    requests.push(amount);
    controller.abort();
    return sellQuote(amount, [], [overCap]);
  });
  await expect(quoteSellMax({ ...base, signal: controller.signal })).rejects.toThrow('aborted');
  expect(requests).toHaveLength(1);
});

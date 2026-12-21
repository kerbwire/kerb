import { describe, expect, test } from 'bun:test';
import { privateKeyToAccount } from 'viem/accounts';
import { createKerbClient, ApiError, verifyReceipt, type SignedReceipt } from '../src/client';
import { bodyHashOf } from '../src/receipts/signer';
import settled from './fixtures/client-settled.json';

const wallet = '0x1000000000000000000000000000000000000001';
const token = '0x3000000000000000000000000000000000000003';
const txHash = `0x${'ab'.repeat(32)}` as const;
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
const mockFetch = (handler: (input: string, init?: RequestInit) => Response | Promise<Response>) => handler as typeof fetch;

const quote = {
  quoteId: 'q_1', ticker: 'AAPL', name: 'Apple', side: 'buy', amount: '100.000001', slippageBps: 50,
  createdAt: 'now', expiresAt: 'later', reference: null, chainlink: [], disclosures: [], refusals: [],
  routes: [{
    routeId: 'r_1', listingId: 'listing', issuer: 'robinhood', symbol: 'AAPL', token, decimals: 18,
    routeLabel: 'route', routeKey: 'key', tokenIn: wallet, tokenOut: token,
    totalInRaw: '100000001', swapInRaw: '99900001', expectedOutRaw: '123456789012345678901', minOutRaw: '120000000000000000000',
    kerbFee: { bps: 10, raw: '100000', usd: '0.100000', token: wallet, recipient: null },
    sharesPerToken: '1.000000000000000001', expectedShares: '123.456789012345678901', minShares: '120',
    expectedNetUsd: null, minNetUsd: null, execPricePerShare: '0.809999999999999999', allInPricePerShare: null,
    gas: { units: '200000', eth: '0.00012', usd: null }, premiumBps: null, impactBps: null, score: null, flags: [],
    conversion: { source: 'chain', readAt: 'now', normalizationVersion: 'v1', pending: null },
  }],
};

describe('Kerb API client', () => {
  test('preserves decimal strings and encodes quote parameters', async () => {
    let requested = '';
    const client = createKerbClient('https://api.example/', mockFetch((url) => { requested = url; return json(quote); }));
    const result = await client.quote({ ticker: 'AAPL', side: 'buy', amount: '100.000001', slippageBps: 50 });
    expect(requested).toBe('https://api.example/v1/quote?ticker=AAPL&side=buy&amount=100.000001&slippageBps=50');
    expect(result.routes[0].expectedOutRaw).toBe('123456789012345678901');
    expect(result.routes[0].sharesPerToken).toBe('1.000000000000000001');
    expect(result.routes[0].allInPricePerShare).toBeNull();
  });

  test('surfaces coded API errors and rejects malformed responses', async () => {
    const denied = createKerbClient('', mockFetch(() => json({ error: { code: 'ROUTING_DISABLED', message: 'Routing is disabled' } }, 403)));
    expect(await denied.config().catch((e) => [e instanceof ApiError, e.code, e.message, e.status])).toEqual([true, 'ROUTING_DISABLED', 'Routing is disabled', 403]);
    const malformed = createKerbClient('', mockFetch(() => json({ ...quote, routes: [{ ...quote.routes[0], expectedOutRaw: 123 }] })));
    expect(await malformed.quote({ ticker: 'AAPL', side: 'buy', amount: '1' }).catch((e) => e.code)).toBe('INVALID_RESPONSE');
    const invalidDecimals = createKerbClient('', mockFetch(() => json({ ...quote, routes: [{ ...quote.routes[0], decimals: 1.5 }] })));
    expect(await invalidDecimals.quote({ ticker: 'AAPL', side: 'buy', amount: '100.000001' }).catch(e => e.code)).toBe('INVALID_RESPONSE');
    const malformedError = createKerbClient('', mockFetch(() => json({ ...quote, error: 'failed' })));
    expect(await malformedError.quote({ ticker: 'AAPL', side: 'buy', amount: '1' }).catch((e) => e.code)).toBe('INVALID_RESPONSE');
    const html = createKerbClient('', mockFetch(() => new Response('<html>offline</html>', { status: 503, headers: { 'content-type': 'text/html' } })));
    expect(await html.board().catch((e) => e.code)).toBe('INVALID_RESPONSE');
    const invalidJson = createKerbClient('', mockFetch(() => new Response('{', { headers: { 'content-type': 'application/json' } })));
    expect(await invalidJson.assets().catch((e) => e.code)).toBe('INVALID_RESPONSE');
  });

  test('rejects a quote for another request while accepting equivalent exponent notation', async () => {
    const request = { ticker: 'AAPL', side: 'buy' as const, amount: '0.0000001' };
    const good = createKerbClient('', mockFetch(() => json({ ...quote, amount: '1e-7' })));
    expect((await good.quote(request)).amount).toBe('1e-7');
    for (const changed of [{ ticker: 'NVDA' }, { side: 'sell' }, { amount: '1e-6' }]) {
      const client = createKerbClient('', mockFetch(() => json({ ...quote, amount: '1e-7', ...changed })));
      expect(await client.quote(request).catch(e => e.code)).toBe('INVALID_RESPONSE');
    }
  });

  test('rejects a submission response for a different transaction hash', async () => {
    const client = createKerbClient('', mockFetch(() => json({ submissionId: 's_1', status: 'pending', txHash: `0x${'cd'.repeat(32)}`, detail: null })));
    expect(await client.report('build-1', txHash).catch(e => e.code)).toBe('INVALID_RESPONSE');
  });

  test('rejects build status for a different build', async () => {
    const client = createKerbClient('', mockFetch(() => json({ build: { buildId: 'other', status: 'ready', side: 'buy', listingId: 'listing', totalIn: '1', minOut: '1', feeBps: 10, payloadHash: null, expiresAt: 'later' }, submissions: [], receipt: null })));
    expect(await client.buildStatus('requested').catch(e => e.code)).toBe('INVALID_RESPONSE');
  });

  test('reads a real settled build with a numeric block and verifies its scientific-decimal receipt unchanged', async () => {
    const client = createKerbClient('', mockFetch(() => json(settled)));
    const result = await client.buildStatus(settled.build.buildId);
    expect(result.submissions[0].blockNumber).toBe('116120757');
    expect(result.receipt?.body.gas.ethPaid).toBe('1.751015e-12');
    expect(result.receipt && await verifyReceipt(result.receipt, settled.receipt.signer)).toBe(true);
    const unsafe = createKerbClient('', mockFetch(() => json({ ...settled, submissions: [{ ...settled.submissions[0], blockNumber: Number.MAX_SAFE_INTEGER + 1 }] })));
    expect(await unsafe.buildStatus(settled.build.buildId).catch(e => e.code)).toBe('INVALID_RESPONSE');
    const stringBlock = createKerbClient('', mockFetch(() => json({ ...settled, submissions: [{ ...settled.submissions[0], blockNumber: '9007199254740993' }] })));
    expect((await stringBlock.buildStatus(settled.build.buildId)).submissions[0].blockNumber).toBe('9007199254740993');
  });

  test('forwards cancellation without translating abort into an API error', async () => {
    const controller = new AbortController();
    const aborted = new DOMException('Aborted', 'AbortError');
    const client = createKerbClient('', mockFetch((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(aborted));
    })));
    const request = client.eligibility(undefined, controller.signal);
    controller.abort();
    expect(await request.catch((error) => error)).toBe(aborted);
  });

  test('reports an existing transaction without requiring a new attestation', async () => {
    let sent: unknown;
    const client = createKerbClient('', mockFetch((url, init) => {
      expect(url).toBe('/v1/build/build%2F1/submission');
      sent = JSON.parse(String(init?.body));
      return json({ submissionId: 's_1', status: 'pending', txHash, detail: 'transaction not yet visible; payload unverified' });
    }));
    const result = await client.report('build/1', txHash);
    expect(result.status).toBe('pending');
    expect(result.detail).toBe('transaction not yet visible; payload unverified');
    expect(sent).toEqual({ txHash });
  });
});

describe('receipt verification', () => {
  test('binds canonical settlement data, envelope, and an independently supplied signer', async () => {
    const account = privateKeyToAccount(`0x${'01'.repeat(32)}`);
    const body = {
      v: 1 as const, receiptId: 'rc_1', status: 'settled' as const, chainId: 4663, txHash, blockNumber: '123',
      quoteId: 'q_1', buildId: 'b_1', routeId: 'r_1', submissionId: 's_1', wallet, side: 'buy' as const,
      ticker: 'AAPL', issuer: 'robinhood', listing: { id: 'listing', symbol: 'AAPL', address: token }, route: 'route',
      payloadHash: txHash, tokenIn: wallet, tokenOut: token, quoted: { totalIn: '100', expectedOut: '99', minOut: '90' },
      actual: { amountIn: '100', amountOut: '99', issues: [] }, underlyingShares: '0.99', usdg: '0.000100', sharesPerToken: '1',
      normalizationVersion: 'v1', fee: { bps: 10, amount: '1', token: wallet, recipient: null },
      gas: { used: '100', effectiveGasPrice: '200', ethPaid: '0.00000000000002' }, eligibilitySnapshot: 'snapshot', issuedAt: 'now', signer: account.address,
      extension: { z: 'extra data', a: 1 },
    } satisfies SignedReceipt['body'];
    const bodyHash = bodyHashOf(body);
    const receipt: SignedReceipt = { id: body.receiptId, body, bodyHash, signer: account.address, signature: await account.signMessage({ message: { raw: bodyHash } }) };
    const client = createKerbClient('', mockFetch(() => json(receipt)));
    expect(await client.receipt('rc_other').catch(e => e.code)).toBe('INVALID_RESPONSE');
    expect(await verifyReceipt(receipt, account.address)).toBe(true);
    expect(await verifyReceipt(receipt, wallet)).toBe(false);
    expect(await verifyReceipt({ ...receipt, id: 'rc_other' }, account.address)).toBe(false);
    expect(await verifyReceipt({ ...receipt, signer: wallet }, account.address)).toBe(false);
    expect(await verifyReceipt({ ...receipt, body: { ...body, signer: wallet } }, account.address)).toBe(false);
    expect(await verifyReceipt({ ...receipt, body: { ...body, actual: { ...body.actual, amountOut: '100' } } }, account.address)).toBe(false);
    expect(await verifyReceipt({ ...receipt, body: { ...body, extension: { z: 'tampered', a: 1 } } }, account.address)).toBe(false);
  });
});

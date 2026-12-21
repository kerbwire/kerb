import { expect, test } from 'bun:test';
import { getAddress } from 'viem';
import { getAsset, getShareMark } from '../src/marks/robinhood';

test('share marks reject non-finite prices and invalid or future timestamps', async () => {
  const originalFetch = globalThis.fetch;
  let quote = { bid: '100', ask: '102', generatedAt: new Date(Date.now() - 10_000).toISOString(), isTradingHalt: false };
  globalThis.fetch = Object.assign(async () => Response.json({ quotes: [quote] }), { preconnect: originalFetch.preconnect });
  try {
    expect((await getShareMark('TSLA'))?.mid.toString()).toBe('101');
    quote = { ...quote, bid: 'NaN' };
    expect(await getShareMark('TSLA')).toBeNull();
    quote = { ...quote, bid: '100', ask: 'Infinity' };
    expect(await getShareMark('TSLA')).toBeNull();
    quote = { ...quote, ask: '102', generatedAt: 'not-a-date' };
    expect(await getShareMark('TSLA')).toBeNull();
    quote = { ...quote, generatedAt: new Date(Date.now() + 60_000).toISOString() };
    expect(await getShareMark('TSLA')).toBeNull();
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fresh asset reads bypass the cache and propagate refresh failures', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const token = getAddress('0x0000000000000000000000000000000000000001');
  let status = 'ASSET_STATUS_ACTIVE';
  let fail = false;
  let calls = 0;
  Date.now = () => 1;
  globalThis.fetch = Object.assign(async () => {
    calls++;
    if (fail) return new Response(null, { status: 503 });
    return Response.json({ assets: [
      { status, deployments: [{ contractAddress: token, chainId: 4663 }, { contractAddress: 'bad-address', chainId: 4663 }] },
      { status: 'WRONG_CHAIN', deployments: [{ contractAddress: token, chainId: 1 }] },
    ] });
  }, { preconnect: originalFetch.preconnect });
  try {
    expect((await getAsset(token, true))?.status).toBe('ASSET_STATUS_ACTIVE');
    status = 'ASSET_STATUS_INACTIVE';
    expect((await getAsset(token))?.status).toBe('ASSET_STATUS_ACTIVE');
    expect((await getAsset(token, true))?.status).toBe('ASSET_STATUS_INACTIVE');
    fail = true;
    await expect(getAsset(token, true)).rejects.toThrow();
    expect(calls).toBe(3);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
});

test('an older in-flight asset fetch cannot overwrite a newer refresh', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const token = getAddress('0x0000000000000000000000000000000000000001');
  const replies: ((response: Response) => void)[] = [];
  Date.now = () => 2;
  globalThis.fetch = Object.assign(() => new Promise<Response>((resolve) => { replies.push(resolve); }), { preconnect: originalFetch.preconnect });
  const response = (status: string) => Response.json({ assets: [{ status, deployments: [{ contractAddress: token, chainId: 4663 }] }] });
  try {
    const older = getAsset(token, true);
    const newer = getAsset(token, true);
    replies[1](response('NEW'));
    expect((await newer)?.status).toBe('NEW');
    replies[0](response('OLD'));
    expect((await older)?.status).toBe('OLD');
    expect((await getAsset(token))?.status).toBe('NEW');
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
});

test('simultaneous ordinary asset lookups use a single request and recover after a failure', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const token = getAddress('0x0000000000000000000000000000000000000001');
  let calls = 0;
  Date.now = () => 120_000;
  globalThis.fetch = Object.assign(async () => {
    calls++;
    if (calls === 1) return new Response(null, { status: 503 });
    return Response.json({ assets: [{ status: 'OK', deployments: [{ contractAddress: token, chainId: 4663 }] }] });
  }, { preconnect: originalFetch.preconnect });
  try {
    const failed = await Promise.allSettled([getAsset(token), getAsset(token)]);
    expect(failed.every(x => x.status === 'rejected')).toBe(true);
    expect(calls).toBe(1);
    expect((await getAsset(token))?.status).toBe('OK');
    expect(calls).toBe(2);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
});

import { describe, expect, test } from 'bun:test';
import { createApp } from '../src/api/app';
import { createKerbClient } from '../src/client';
import { setEnvForTests } from '../src/config/env';
import { getAssets } from '../src/marks/robinhood';
import { getRegistry, getTicker } from '../src/config/registry';
import { createReferenceReader, referenceRows } from '../src/markets/reference-catalog';
import { referenceCatalogSchema } from '../src/markets/model';

const generatedAt = '2026-01-01T00:00:00.001234567Z';
const now = Date.parse(generatedAt);
const deployments = [{ chainId: 4663, contractAddress: '0x' + '11'.repeat(20) }];
const item = { tokenSymbol: 'AMD', tokenName: 'AMD • Robinhood Token', isin: 'US0079031078',
  status: 'ASSET_STATUS_ACTIVE', currentMultiplier: '2', deployments };
const q = { tokenSymbol: 'AMD', generatedAt, currency: 'USD', deployments, bid:'101.20', ask:'101.25',
  tokenBid: '202.4', tokenAsk: '202.5', isTradingHalt:false };
const preview = referenceRows([item], { quotes: [q] }, now);

describe('public underlying references', () => {
  test('uses bid and ask per share, preserving decimals without applying token conversion', () => {
    expect(preview.tickers).toEqual([{
      ticker: 'AMD', name: 'AMD', isin: item.isin, referenceOnly: true,
      price: { ticker: 'AMD', bid: '101.2', ask: '101.25', mid: '101.225',
        generatedAt: '2026-01-01T00:00:00.001Z', stale: false, halted: false },
    }]);
    expect(JSON.stringify(preview)).not.toMatch(/contractAddress|routeId|tokenBid|listings|multiplier/i);
  });

  test('rejects inactive, malformed and wrong-chain metadata and all reserved symbols, even for disabled tickers', () => {
    const entry = getRegistry().tickers.find(t => t.ticker === 'PLTR')!;
    for (const change of [
      { status: 'ASSET_STATUS_INACTIVE' }, { tokenName: '' }, { isin: 'invalid' }, {tokenSymbol: 'bad/path'},
      { deployments: [{ ...deployments[0], chainId: 1 }] }, { deployments: [...deployments, ...deployments] },
      { deployments: [{ chainId: 4663, contractAddress:entry.listings[0]!.address }] }, { isin: entry.isin },
      ...['PLTR','AAPLX','AAPLON','XAU','PAXG','XAUT','USDY','SYRUPUSDC'].map(tokenSymbol => ({tokenSymbol})),
    ]) expect(referenceRows([{...item,...change}], {quotes:[q]}, now).tickers).toEqual([]);
  });

  test('retains address conflicts through the shared asset cache without a second feed call', async () => {
    const fetchBefore = globalThis.fetch, nowBefore = Date.now;
    let calls = 0;
    Date.now = () => 0;
    globalThis.fetch = Object.assign(async () => {
      calls++;
      return Response.json({ assets: [item, { ...item, tokenSymbol: 'NFLX', isin: 'US64110L1061' }] });
    }, { preconnect: fetchBefore.preconnect });
    try {
      await getAssets(true);
      const read = createReferenceReader(undefined, async () => ({ quotes: [q] }), () => now);
      expect((await read())?.tickers).toEqual([]);
      expect(calls).toBe(1);
    } finally {
      globalThis.fetch = fetchBefore;
      Date.now = nowBefore;
    }
  });

  test('drops ambiguous metadata, while one duplicate price affects only its own instrument', () => {
    const other = { ...item, tokenSymbol:'NFLX', isin:'US64110L1061',
      deployments:[{chainId:4663,contractAddress:'0x'+'22'.repeat(20)}] };
    for (const bad of [{...other,tokenSymbol:item.tokenSymbol},{...other,isin:item.isin},{...other,deployments}]) {
      expect(referenceRows([item,bad],{},now).tickers).toEqual([]);
    }
    const rows = referenceRows([item,other], {quotes:[q,q,{...q,tokenSymbol:other.tokenSymbol,deployments:other.deployments}]}, now);
    expect(rows.tickers[0]!.price).toBeNull();
    expect(rows.tickers[1]!.price?.mid).toBe('101.225');
  });

  test('missing, invalid or mismatched prices keep only the name and never turn into zero', () => {
    for (const change of [
      { ticker:'AMD',tokenSymbol:'NFLX' }, { currency:'EUR' }, { bid:'0' }, { ask:'100' },
      { bid:'NaN' }, { ask:'1e9' }, { isTradingHalt:undefined }, { generatedAt:'bad' },
      { generatedAt:new Date(now+5000).toISOString() }, { deployments:[] },
      { deployments:[{...deployments[0],contractAddress:'0x'+'23'.repeat(20)}] },
    ]) expect(referenceRows([item],{quotes:[{...q,...change}]},now).tickers[0]!.price).toBeNull();
    expect(referenceRows([item],null,now).tickers[0]!.price).toBeNull();
  });

  test('flags stale and halted observations and rejects a swapped ticker in the client', () => {
    const stale = referenceRows([item],{quotes:[{...q,isTradingHalt:true}]},now+90_000);
    expect(stale.tickers[0]!.price).toMatchObject({stale:true,halted:true});
    const row = preview.tickers[0]!;
    expect(referenceCatalogSchema.safeParse({...preview, tickers:[row, row]}).success).toBeFalse();
    expect(referenceCatalogSchema.safeParse({...preview, tickers:[{ ...row, ticker:'NFLX' }]}).success).toBeFalse();
    expect(referenceCatalogSchema.safeParse({...preview, tickers:[{ ...row, listings:[] }]}).success).toBeFalse();
  });

  test('coalesces the whole directory and bounds retries when feeds fail', async () => {
    let calls=0, time=now;
    const reader = createReferenceReader(async()=>[item], async()=>{calls++;return {quotes:[q]}},()=>time);
    await Promise.all(Array.from({length:30}, () => reader()));
    time += 19_999;
    expect(await reader()).toEqual(preview);
    expect(calls).toBe(1);
    time++;
    await reader();
    expect(calls).toBe(2);
    const missingPrices = createReferenceReader(async()=>[item],async()=>{ throw Error('outage') });
    expect((await missingPrices())?.tickers[0]!.price).toBeNull();
    let failedCalls=0;
    const missingNames = createReferenceReader(async()=>{failedCalls++;throw Error('outage')},async()=>null);
    expect(await missingNames()).toBeNull();
    expect(await missingNames()).toBeNull();
    expect(failedCalls).toBe(1);
  });

  test('keeps references outside the enabled token list, quote paths and trade mode', async () => {
    const app=createApp(async()=>preview);
    const path='/v1/reference-catalog';
    setEnvForTests({DATA_ONLY:'true',ROUTING_ENABLED:'false',ENABLED_TICKERS:'TSLA,AMD'});
    try {
      const client=createKerbClient('', (async (url:string) => app.request(url)) as typeof fetch);
      expect(await client.referenceCatalog()).toEqual(preview);
      expect((await client.assets()).tickers.map(a=>a.ticker)).toEqual(['TSLA']);
      expect(getTicker('AMD')).toBeUndefined();
      expect((await app.request('/v1/markets?ticker=AMD&amount=100&side=buy')).status).toBe(404);
      expect((await app.request(path+'?ticker=AMD')).status).toBe(400);
      expect((await app.request(path,{method:'POST'})).status).toBe(404);
      expect((await app.request(path,{headers:{'cf-ipcountry':'KP'}})).status).toBe(451);
      expect((await createApp(async()=>null).request(path)).status).toBe(503);
      for(let i=0; i<24; i++) expect((await app.request(path)).status).toBe(200);
      expect((await app.request(path)).status).toBe(429);
      setEnvForTests({DATA_ONLY:'false',ROUTING_ENABLED:'true'});
      expect((await app.request(path)).status).toBe(404);
    } finally { setEnvForTests({}) }
  });
});

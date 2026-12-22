import { env } from '../config/env';
import { getTicker, listingId } from '../config/registry';
import { Decimal } from '../normalize/units';
import { sessionAt } from '../history/session';
import { getShareMark } from '../marks/robinhood';
import { markDepth, type DepthLevel } from '../quote/depth';
import { compareMarkets, listings } from './compare';
import type { Markets } from './model';
import { estimateMark, unavailable, type Estimate, type MarkSource, type MarkTicker } from './mark-model';

function positive(value: string | null): value is string {
  return !!value && Number(value) > 0 && Number.isFinite(Number(value));
}

type DepthSample = Awaited<ReturnType<typeof markDepth>>;
export function nativeSources(ticker: MarkTicker, snapshot: DepthSample): MarkSource[] {
  const stock = getTicker(ticker);
  if (!stock) return [];
  const liquid = (level: DepthLevel) => {
    const { buyImpactBps, sellImpactBps, buyPerShare: ask, sellPerShare: bid } = level;
    return positive(ask) && positive(bid) && buyImpactBps != null && sellImpactBps != null &&
      Math.max(Math.abs(buyImpactBps), Math.abs(sellImpactBps)) <= 100 && Number(bid) <= Number(ask) &&
      new Decimal(ask).lte(new Decimal(bid).mul('1.02'));
  };
  const result: MarkSource[] = [];
  for (const row of snapshot.rows) {
    if (row.unavailable || !positive(row.sharesPerToken) ||
        !stock.listings.some(l => l.verified && l.issuer === row.issuer && l.symbol === row.symbol && listingId(l) === row.listingId)) continue;
    const base = row.levels.find(l => l.usd === '100');
    const probe = row.levels.find(l => l.usd === '1000');
    if (!base || !liquid(base) || !probe || !liquid(probe)) continue;
    const deep = row.levels.find(l => l.usd === '10000');
    result.push({ issuer: row.issuer === 'robinhood' ? 'Robinhood' : 'Ondo GM', network: 'Robinhood Chain',
      bid: probe.sellPerShare!, ask: probe.buyPerShare!, depth: deep && liquid(deep) ? 10000 : 1000,
      asOf: snapshot.asOf, expiresAt: new Date(Date.parse(snapshot.asOf) + 60000).toISOString() });
  }
  return result;
}

type Reader = (q: { ticker: string; side: 'buy' | 'sell'; amount: string }) => Promise<Markets | null>;
export async function externalSources(ticker: MarkTicker, read: Reader): Promise<MarkSource[]> {
  const pins = listings(ticker);
  const buys = await read({ ticker, side: 'buy', amount: '1000' });
  if (!buys || buys.side !== 'buy' || buys.ticker !== ticker || buys.amount !== '1000' || buys.unit !== 'share') return [];
  const accepted = buys.offers.filter(o => o.comparisonOnly && o.result && positive(o.result.price) &&
    pins.some(l => l.address === o.address && l.network === o.network && l.issuer === o.issuer && l.source === o.source && l.symbol === o.symbol));
  if (!accepted.length) return [];
  const prices = accepted.map(o => new Decimal(o.result!.price)).sort((a,b) => a.cmp(b));
  const amount = new Decimal(1000).div(prices[Math.floor(prices.length / 2)]).toDecimalPlaces(12).toFixed();
  if (!positive(amount)) return [];
  const sells = await read({ ticker, side: 'sell', amount });
  if (!sells || sells.ticker !== ticker || sells.amount !== amount || sells.side !== 'sell' || sells.unit !== 'share') return [];
  const result: MarkSource[] = [];
  for (const o of accepted) {
    const sell = sells.offers.find(s => s.comparisonOnly && s.network === o.network && s.issuer === o.issuer &&
      s.source === o.source && s.symbol === o.symbol && s.address === o.address)?.result;
    const buy = o.result!;
    if (!sell || !positive(sell.price) || !positive(buy.multiplier) || sell.multiplier !== buy.multiplier ||
        !['xStocks','Ondo GM'].includes(o.issuer)) continue;
    if (new Decimal(sell.output).minus(1000).abs().gt(50) ||
        new Decimal(buy.output).mul(buy.price).minus(1000).abs().gt('0.01') ||
        new Decimal(sell.price).mul(amount).minus(sell.output).abs().gt('0.01')) continue;
    result.push({ issuer: o.issuer as MarkSource['issuer'], network: o.network,
      bid: sell.price, ask: buy.price, depth: 1000, asOf: buy.observedAt < sell.observedAt ? buy.observedAt : sell.observedAt,
      expiresAt: buy.expiresAt < sell.expiresAt ? buy.expiresAt : sell.expiresAt });
  }
  return result;
}

export async function collectMark(ticker: MarkTicker) {
  const stock = getTicker(ticker);
  if (!env().DATA_ONLY || !stock) return unavailable(ticker, 'insufficient', Date.now());
  if (sessionAt(new Date()) === 'regular') return unavailable(ticker, 'regular', Date.now());
  const ref = await getShareMark(ticker).catch(() => null);
  if (ref?.isTradingHalt) return unavailable(ticker, 'halted', Date.now());
  const [native, other] = await Promise.all([
    markDepth(stock).then(s => nativeSources(ticker, s)).catch(() => []),
    externalSources(ticker, compareMarkets).catch(() => []),
  ]);
  const now = Date.now();
  if (sessionAt(new Date(now)) === 'regular') return unavailable(ticker, 'regular', now);
  return estimateMark(ticker, [...native, ...other], now);
}

// One producer per symbol. Limit competing cold reads and never extend an
// estimate beyond its earliest contributing observation's expiry.
export function markReader(collect = collectMark, clock = Date.now) {
  const pending = new Map<MarkTicker, Promise<Estimate>>();
  const cache = new Map<MarkTicker, Estimate>();
  return async (ticker: MarkTicker) => {
    const now = clock();
    if (sessionAt(new Date(now)) === 'regular') return unavailable(ticker, 'regular', now);
    const previous = cache.get(ticker);
    if (previous && previous.status !== 'regular' && now >= Date.parse(previous.asOf) && now < Date.parse(previous.expiresAt)) return previous;
    const running = pending.get(ticker);
    if (running) return running;
    if (pending.size >= 2) return unavailable(ticker, 'insufficient', now);
    const job = collect(ticker).then(value => { cache.set(ticker, value); return value; })
      .finally(() => pending.delete(ticker));
    pending.set(ticker, job);
    return job;
  };
}
export const readMark = markReader();

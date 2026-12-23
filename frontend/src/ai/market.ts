import { askSchema, replySchema, intentSchema, type AIRequest, type QuoteIntent } from '../../../src/ai/contract';
import { createKerbClient, type KerbClient } from '../../../src/client';
import { Decimal } from '../../../src/normalize/units';
import registry from '../../../src/config/registry.rhc.json';
import { rankPrices, type PriceRow, type Sample } from '../dashboard/rankingModel';
import { checkMinimum } from '../dashboard/checkMinimum';

// Stick to the local comparison API even when the console also offers a trading connection.
const marketData = createKerbClient('');
export const maxAlerts = 4;
export const alertStore = 'kerb.share-targets.v1';
export const asset = (ticker: string) => registry.tickers.find(row => row.ticker === ticker);
export const assetName = (ticker: string) => ticker === 'SPCX' ? 'SpaceX' : asset(ticker)?.name ?? ticker;
export const shares = (value: Decimal) => value.lt('0.001') && value.gt(0)
  ? '<0.001' : value.toFixed(3, Decimal.ROUND_DOWN);
export const dollars = (value: string) => new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 6,
}).format(Number(value));
export const perShare = (value: Decimal, floor = false) => {
  const digits = value.gte('0.01') ? 2 : Math.min(12, 2 - value.e);
  return '$' + value.toFixed(digits, floor ? Decimal.ROUND_DOWN : Decimal.ROUND_HALF_UP);
};

export class AnswerError extends Error {}
export async function ask(request: AIRequest, signal: AbortSignal) {
  const body = askSchema.safeParse(request);
  if (!body.success) throw new AnswerError('Keep your question short and leave out private details.');
  const response = await fetch('/v1/ai', {
    method: 'POST', credentials: 'omit', mode: 'same-origin', cache: 'no-store', redirect: 'error',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body.data),
    signal: AbortSignal.any([signal, AbortSignal.timeout(40_000)]),
  });
  if (response.status === 429) throw new AnswerError('Kerb AI has reached a request limit. Please try later.');
  if (response.status === 451) throw new AnswerError('This service is unavailable in your region.');
  if (response.status === 400) throw new AnswerError('Rephrase your question and remove any private details.');
  if (!response.ok) throw new AnswerError('Kerb AI is unavailable. Try again in a moment.');
  const reply = replySchema.parse(await response.json());
  if (reply.kind === 'quote' && !asset(reply.ticker)) throw new AnswerError('That asset is unavailable.');
  return reply;
}

export type Estimate = ReturnType<typeof estimate>;
export type Listing = PriceRow & { ticker: string; amount: string; rate: Decimal; validUntil: number };
export function estimate(intent: QuoteIntent, sample: Sample, now = Date.now()) {
  const { ticker, amount, network, issuer } = intent;
  const native = sample.quote ? checkMinimum(sample.quote, now) : null;
  const results = rankPrices({ ticker, amount, side: 'buy' }, { ...sample, quote: native }, now);
  const quotes: Listing[] = results.rows
    .filter(q => (network === 'any' || q.network === network) && (issuer === 'any' || q.issuer === issuer) &&
      (!q.reason || q.reason === 'Network cost unknown') &&
      intentSchema.safeParse({ ...intent, issuer: q.issuer, network: q.network }).success)
    .map(q => ({ ...q, ticker, amount, rate: new Decimal(amount).div(q.output), validUntil: Math.min(q.observed + 30_000, q.expires) }));
  // A named example, never a promise of the best execution. Network costs are listed separately.
  const selected: Listing | undefined = quotes[0];
  const target = intent.target ? new Decimal(intent.target) : null;
  const threshold = target && new Decimal(amount).div(target);
  const short = target && selected ? Decimal.max(0, target.minus(selected.output)) : null;
  return { selected, quotes, target, threshold, short, wide: results.wide && quotes.length > 1 };
}
export async function compare(intent: QuoteIntent, signal: AbortSignal,
  api: Pick<KerbClient, 'quote' | 'markets'> = marketData) {
  const req = { ticker: intent.ticker, amount: intent.amount, side: 'buy' as const };
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
  const native = ['any', 'Robinhood Chain'].includes(intent.network) && intent.issuer !== 'xStocks';
  const other = intent.network !== 'Robinhood Chain' && intent.issuer !== 'Robinhood';
  const [a, b] = await Promise.allSettled([
    native ? api.quote(req, timeout) : null,
    other ? api.markets(req, timeout) : null,
  ]);
  signal.throwIfAborted();
  return estimate(intent, {
    quote: a.status === 'fulfilled' ? a.value : null, markets: b.status === 'fulfilled' ? b.value : null,
  });
}

export type Target = { intent: QuoteIntent; isin: string; since: number; hit?: number };
export function targetFor(intent: QuoteIntent, listing: Listing, now = Date.now()): Target | null {
  const item = asset(intent.ticker);
  const parsed = intentSchema.safeParse({ ...intent, issuer: listing.issuer, network: listing.network });
  if (!item || !parsed.success || !intent.target || listing.validUntil <= now ||
      listing.ticker !== intent.ticker || listing.amount !== intent.amount ||
      listing.output.gte(intent.target) || listing.reason) return null;
  return { intent: parsed.data, isin: item.isin, since: now };
}
export function targetId({ intent: q, isin }: Target) {
  return [isin, q.ticker, q.network, q.issuer, new Decimal(q.amount).toFixed(), new Decimal(q.target).toFixed()].join('|');
}
export function parseTargets(raw: string | null) {
  const rules: Target[] = [];
  if (!raw || raw.length > 8192) return rules;
  try {
    const data: unknown = JSON.parse(raw);
    if (!Array.isArray(data) || data.length > maxAlerts) return rules;
    for (const rule of data) {
      const parsed = intentSchema.safeParse(rule?.intent);
      if (!parsed.success || !parsed.data.target || parsed.data.network === 'any' || parsed.data.issuer === 'any' ||
          !asset(parsed.data.ticker) || asset(parsed.data.ticker)?.isin !== rule.isin ||
          !Number.isSafeInteger(rule.since) || rule.since < 0 || rule.since > Date.now() ||
          (rule.hit !== undefined && (!Number.isSafeInteger(rule.hit) || rule.hit <= rule.since || rule.hit > Date.now()))) continue;
      const next = { intent: parsed.data, isin: rule.isin, since: rule.since, hit: rule.hit };
      if (!rules.some(r => targetId(r) === targetId(next))) rules.push(next);
    }
  } catch { /* Ignore corrupted browser storage. */ }
  return rules;
}

export function reached(rule: Target, current: Listing | undefined, now = Date.now()) {
  const { intent: q } = rule;
  return !rule.hit && !!current && !!q.target && !current.reason &&
    rule.isin === asset(q.ticker)?.isin && current.ticker === q.ticker && current.amount === q.amount &&
    current.issuer === q.issuer && current.network === q.network &&
    current.observed > rule.since && current.observed <= now && current.validUntil > now && current.output.gte(q.target);
}

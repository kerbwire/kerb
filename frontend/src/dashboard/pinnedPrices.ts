import { z } from 'zod';
import type { QuoteRequest } from '../../../src/client';
import { Decimal } from '../../../src/normalize/units';
import type { PriceRow, rankPrices } from './rankingModel';

export const pinStorageName = 'kerb.comparison-pin.v1';
export type Ranking = ReturnType<typeof rankPrices>;
type Identity = Pick<PriceRow, 'issuer' | 'network'>;
const sameListing = (a: Identity, b: Identity) => a.issuer === b.issuer && a.network === b.network;
const money = z.string().regex(/^\d{1,32}(\.\d{1,96})?$/);
const positive = money.refine(value => Number(value) > 0);
const timestamp = z.number().int().nonnegative().max(8640000000000000);

// An allowlist of display fields only. Never serialize a quote, offer or request.
const snapshot = z.strictObject({
  ticker: z.string().regex(/^[A-Z][A-Z0-9.-]{0,11}$/),
  side: z.enum(['buy','sell']), amount: positive.max(32), at: timestamp,
  rows: z.array(z.strictObject({
    issuer: z.enum(['Robinhood','Ondo GM','xStocks']),
    network: z.enum(['Robinhood Chain','Solana','Ethereum','BNB Chain','Base']),
    price: positive, gas: money, observed: timestamp,
  })).min(1).max(16),
}).refine(pin => pin.rows.every((r,i) => r.observed <= pin.at + 2_000 && pin.at - r.observed < 30_000 &&
  !pin.rows.slice(0,i).some(other => sameListing(r,other))));

export type Baseline = z.infer<typeof snapshot>;
type Saved = Baseline['rows'][number];
export function readPin(raw: string | null): Baseline | null {
  if (!raw || raw.length > 12000) return null;
  try { return snapshot.parse(JSON.parse(raw)); } catch { return null; }
}

export function capturePin(request: QuoteRequest, rank: Ranking | undefined, at: number): Baseline | null {
  if (!rank) return null;
  const rows = rank.rows.flatMap(r => {
    if (r.reason || r.gas === null || r.expires <= at || at - r.observed >= 30_000 ||
        rank.rows.some(other => other !== r && sameListing(r,other))) return [];
    return [{ issuer: r.issuer, network: r.network, observed: r.observed,
      price: r.price.toFixed(), gas: new Decimal(r.gas).toFixed() }];
  });
  const result = snapshot.safeParse({ ticker: request.ticker, side: request.side,
    amount: new Decimal(request.amount).toFixed(), at, rows });
  return result.success ? result.data : null;
}

export function matchesPin(pin: Baseline, request: QuoteRequest) {
  return pin.ticker === request.ticker && pin.side === request.side && new Decimal(pin.amount).eq(request.amount);
}

export function priceChanges(pin: Baseline, request: QuoteRequest, rank: Ranking | undefined, now: number) {
  if (!matchesPin(pin, request)) return null;
  return pin.rows.map(saved => ({ saved, change: compareRow(saved, rank, now) }));
}

function compareRow(saved: Saved, rank: Ranking | undefined, now: number) {
  const matches = rank?.rows.filter(r => sameListing(r, saved)) ?? [];
  if (matches.length > 1) return 'Multiple offers';
  const current = matches[0];
  if (!current) {
    const expired = rank?.expired.some(r => sameListing(r,saved)) ||
      (saved.network === 'Robinhood Chain' && rank?.nativeExpired);
    return expired ? 'Expired' : 'Unavailable';
  }
  if (current.expires <= now || now - current.observed >= 30_000) return 'Expired';
  if (current.gas === null) return 'Gas unknown';
  if (current.reason) return current.reason;
  if (current.observed < saved.observed) return 'Older sample';
  if (current.observed === saved.observed) return 'Same sample';
  return { price: current.price.minus(saved.price), gas: new Decimal(current.gas).minus(saved.gas),
    observed: current.observed };
}

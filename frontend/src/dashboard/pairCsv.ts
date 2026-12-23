import type { PremiumHistory } from '../../../src/client';
import { pairChange, quote, type Observation, type Pair } from './HistoryPair';
import { csvText } from './csv';

const columns = [
  'interval_start_utc', 'interval', 'ticker', 'side', 'base_issuer', 'base_symbol',
  'second_issuer', 'second_symbol', 'base_usd_per_share', 'second_usd_per_share',
  'second_minus_base_usd_per_share',
].join(',');

export type PairHistory = {
  ticker: string; side: 'buy' | 'sell'; interval: PremiumHistory['interval'];
  keys: Pair; observations: readonly Observation[];
};

function listing(key: string) {
  const parts = key.split(':');
  if (parts.length !== 2 || parts.some(part => !part.trim())) throw new Error('Invalid listing');
  return parts;
}

// Use the chart's UTC bins and raw prices. Never fill a gap from another bin.
export function pairCsv({ ticker, side, interval, keys, observations }: PairHistory) {
  const base = listing(keys[0]);
  const second = listing(keys[1]);
  if (base[0] === second[0]) return null;
  const fields = [interval, ticker, side, ...base, ...second].map(csvText).join(',');
  const lines = [columns];
  let paired = false;
  for (const point of [...observations].sort((a,b) => a.time - b.time)) {
    const a = quote(point, keys[0]);
    const b = quote(point, keys[1]);
    let difference = '';
    if (a && b) {
      const change = pairChange(a, b);
      difference = (change.gt(0) ? '+' : '') + change.toFixed();
      paired = true;
    }
    lines.push([csvText(new Date(point.time).toISOString()), fields, a, b, difference].join(','));
  }
  return paired ? [...lines, ''].join('\r\n') : null;
}

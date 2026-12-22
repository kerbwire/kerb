import { db } from '../db/db';
import { getTicker } from '../config/registry';
import { env } from '../config/env';
import type { Board } from '../quote/board';
import { Decimal } from '../normalize/units';
import { xStockHistoryQuote } from '../markets/compare';
import type { Markets } from '../markets/model';
import pins from '../markets/pins.json';
import { sessionAt } from './session';

const minute = 60_000;
type ExternalRead = (q: { ticker: string; side: 'buy'; amount: string }) => Promise<Markets | null>;

// Reserve a non-ticker key in the existing time-series store. Native histories,
// stats, corporate actions and monitoring continue to select only actual tickers.
// A mint change starts a separate series. The normal retention job prunes both.
export function seriesKey(ticker: string) {
  const pin = Object.hasOwn(pins, ticker) ? pins[ticker as keyof typeof pins] : null;
  return pin && pin.isin === getTicker(ticker)?.isin ? 'solana:xstocks:' + pin.mint : null;
}

export async function recordIssuerSample(ticker: string, amount: string, markets: Markets | null, now = Date.now()) {
  const key = seriesKey(ticker);
  if (!key || !markets || markets.ticker !== ticker || markets.side !== 'buy' || markets.unit !== 'share' ||
      markets.currency !== 'USDC' || markets.amount !== amount || !env().DATA_ONLY) return false;
  const offer = markets.offers.find(o => o.network === 'Solana' && o.issuer === 'xStocks' && o.comparisonOnly &&
    o.symbol === ticker + 'x' && o.source === 'Jupiter' && key === 'solana:xstocks:' + o.address);
  if (!offer?.result) return false;
  const { price, output, observedAt, expiresAt, multiplier } = offer.result;
  const stamp = Date.parse(observedAt);
  if (!(stamp <= now && now - stamp < 30000 && now < Date.parse(expiresAt))) return false;
  if (![price, output, amount, multiplier].every(x => Number.isFinite(Number(x)) && Number(x) > 0)) return false;
  // The reader already verified the Token-2022 mint and normalized output.
  if (new Decimal(price).mul(output).div(amount).minus(1).abs().gt('0.000001')) return false;
  const ts = new Date(Math.floor(stamp / minute) * minute);
  const inserted = await (await db()).query(
    `INSERT INTO premium_obs(ts,ticker,symbol,issuer,buy_per_share,shares_per_token,session,flags)
     VALUES ($1::timestamptz,$2,$3,'xstocks',$4::numeric,$5::numeric,$6,ARRAY['SOLANA','USDC'])
     ON CONFLICT (ticker,symbol,ts) DO NOTHING RETURNING 1`,
    [ts.toISOString(), key, offer.symbol, price, multiplier, sessionAt(ts)],
  );
  return inserted.length === 1;
}

export function issuerRecorder(read?: ExternalRead) {
  let cursor = 0;
  let next = 0;
  return async (board: Board, period: number, wait: () => Promise<void>, signal?: AbortSignal) => {
    if (!env().DATA_ONLY || process.env.RUN_ISSUER_HISTORY === 'false' || signal?.aborted ||
        Date.now() < next || !(Number(board.probeUsd) > 0)) return;
    const tickers = [...new Set(board.rows.filter(r => !r.error && seriesKey(r.ticker)).map(r => r.ticker))];
    if (!tickers.length) return;
    read ??= xStockHistoryQuote;
    // Limit the background volume to two listings per minute on average.
    // Stagger calls, rotate the starting point and rest after consecutive misses.
    const count = Math.min(15, tickers.length, Math.max(1, Math.floor(period / 30000)));
    let misses = 0;
    for (let n = 0; n < count; ++n) {
      if (n) await wait();
      if (signal?.aborted) return;
      const ticker = tickers[cursor++ % tickers.length];
      next = Date.now() + 30_000;
      const data = await read({ ticker, amount: board.probeUsd, side: 'buy' }).catch(() => null);
      if (signal?.aborted) return;
      if (await recordIssuerSample(ticker, board.probeUsd, data)) misses = 0;
      else if (++misses >= 2) { next = Date.now() + 5 * minute; return; }
    }
  };
}

import { db } from '../db/db';
import { env } from '../config/env';
import { getTicker } from '../config/registry';
import { readMark } from '../markets/mark';
import { markTickers, type Estimate, type MarkResult, type MarkTicker } from '../markets/mark-model';
import { sessionAt } from './session';

const minute = 60000;
// An isolated key keeps estimates out of reference prices, trading, issuer
// charts, premium statistics and corporate-action detection. Reuse retention.
const key = (ticker: string) => 'mark:v1:' + ticker;

export async function storeEstimate(estimate: Estimate, now = Date.now()) {
  const stamp = Date.parse(estimate.asOf);
  if (!env().DATA_ONLY || estimate.status !== 'available' || !estimate.value ||
      !(stamp <= now && now < Date.parse(estimate.expiresAt)) ||
      new Set(estimate.sources.map(s => s.issuer)).size < 2) return;
  const asOf = new Date(Math.floor(stamp / minute) * minute);
  const session = sessionAt(asOf);
  if (session === 'regular') return;
  const rows = estimate.sources.map(s => ({ issuer: s.issuer, network: s.network, bid: s.bid, ask: s.ask, depth: s.depth }));
  await (await db()).query(
    `INSERT INTO premium_obs(ts,ticker,symbol,issuer,reference_mid,buy_per_share,sell_per_share,session,flags)
     SELECT $1::timestamptz,$2,r.issuer || ':' || r.network,r.issuer,$3::numeric,
            r.ask::numeric,r.bid::numeric,$4,ARRAY['KERB_MARK_V1','DEPTH_' || r.depth::text]
     FROM jsonb_to_recordset($5::jsonb) AS r(issuer text,network text,bid text,ask text,depth int)
     ON CONFLICT (ticker,symbol,ts) DO NOTHING`,
    [asOf.toISOString(), key(estimate.ticker), estimate.value, session, JSON.stringify(rows)],
  );
}

export async function recentMarks(ticker: MarkTicker, now = Date.now()): Promise<MarkResult['recent']> {
  const rows = await (await db()).query<{ ts: string | Date; value: string; sources: number }>(
    `SELECT ts, min(reference_mid)::text AS value, count(DISTINCT issuer)::int AS sources FROM premium_obs
     WHERE ticker = $1 AND ts >= $2::timestamptz AND ts <= $3::timestamptz AND reference_mid > 0
     GROUP BY ts HAVING count(DISTINCT issuer) >= 2 AND min(reference_mid) = max(reference_mid)
     ORDER BY ts DESC LIMIT 48`, [key(ticker), new Date(now - 7 * 86400000).toISOString(), new Date(now).toISOString()],
  );
  return rows.map(r => ({ time: new Date(r.ts).toISOString(), value: r.value, sources: r.sources }));
}

// Sample one eligible ticker per recorder cycle, at most once every five
// minutes. No dependency on visitor traffic and no historical backfill.
export function markRecorder(collect = readMark, store = storeEstimate, clock = Date.now) {
  let next = 0, cursor = 0;
  return async (signal?: AbortSignal) => {
    if (!env().DATA_ONLY || signal?.aborted || process.env.RUN_MARK_HISTORY === 'false') return;
    const now = clock();
    if (now < next || sessionAt(new Date(now)) === 'regular') return;
    const available = markTickers.filter(t => getTicker(t));
    if (!available.length) return;
    next = now + 5 * minute;
    const estimate = await collect(available[cursor++ % available.length]);
    if (!signal?.aborted && estimate.status === 'available') await store(estimate, clock());
  };
}

import { enabledTickers } from '../config/registry';
import { db } from '../db/db';
import { gapIndexSchema, indexDays, type DailyGap, type GapIndex } from './gap-model';

const dayMs = 86_400_000;
type Observation = Omit<DailyGap, 'day' | 'last'> & { bucket: Date | string; last: Date | string };

// Calculate each gap against its own contemporaneous reference before taking
// the daily median. Missing minutes and stale reference marks carry no weight.
export async function readGapIndex(now = Date.now()): Promise<GapIndex> {
  const asOf = new Date(now).toISOString();
  const from = new Date((Math.floor(now / dayMs) - indexDays + 1) * dayMs).toISOString();
  const assets = enabledTickers();
  const tickers = assets.map(t => t.ticker);
  if (!tickers.length) return { asOf, rows: [] };
  const listings = new Set(assets.flatMap(t => t.listings.map(l => [t.ticker, l.issuer, l.symbol].join(':'))));
  const data = await (await db()).query<Observation>(
    `WITH matched AS (
       SELECT date_bin('1 day', ts, TIMESTAMPTZ 'epoch') AS bucket, ts, ticker, symbol, issuer,
              probe.side, probe.gap::float8 AS gap
       FROM premium_obs
       CROSS JOIN LATERAL (VALUES ('buy', buy_per_share, buy_vs_ref_bps),
                                  ('sell', sell_per_share, sell_vs_ref_bps)) AS probe(side, px, gap)
       WHERE ticker = ANY($1::text[]) AND ts >= $2::timestamptz AND ts <= $3::timestamptz
         AND reference_mid > 0 AND reference_stale_s BETWEEN 0 AND 89 AND shares_per_token > 0
         AND probe.px > 0 AND probe.gap IS NOT NULL
         AND NOT flags && ARRAY['REFERENCE_STALE','REFERENCE_UNAVAILABLE','REFERENCE_SPREAD','TRADING_HALT',
           'CORPORATE_ACTION_PENDING','IMPACT_HIGH']::text[]
     )
     SELECT bucket, ticker, symbol, issuer, side, count(*)::int AS samples, max(ts) AS last,
       min(gap) AS low, max(gap) AS high, percentile_cont(0.5) WITHIN GROUP (ORDER BY gap) AS median
     FROM matched GROUP BY bucket, ticker, symbol, issuer, side ORDER BY bucket DESC, ticker, symbol, side`,
    [tickers, from, asOf],
  );
  const rows = data.filter(r => listings.has([r.ticker, r.issuer, r.symbol].join(':')))
    .map(({ bucket, last, ...r }) => ({ ...r, day: new Date(bucket).toISOString().slice(0, 10),
      last: new Date(last).toISOString() }));
  return gapIndexSchema.parse({ asOf, rows });
}

// All visitors share one bounded read per minute. A failed query can be retried.
export function gapIndexReader(read = readGapIndex, clock = Date.now) {
  let pending: Promise<GapIndex> | undefined;
  let cached: GapIndex | undefined;
  return async () => {
    const now = clock();
    const start = cached ? Date.parse(cached.asOf) : NaN;
    if (cached && now >= start && now - start < 60_000 &&
        Math.floor(start / dayMs) === Math.floor(now / dayMs)) return cached;
    return pending ??= read(now).then(index => cached = index).finally(() => { pending = undefined; });
  };
}

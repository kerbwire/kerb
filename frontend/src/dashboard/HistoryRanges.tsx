import { localize } from '../locale';
import { useEffect, useState } from 'react';
import { createKerbClient, type PremiumHistory } from '../../../src/client';

const client = createKerbClient();
const hour = 3_600_000;
const date = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
export const ranges = {
  '1H': 'Last hour', '4H': 'Last 4 hours', '1D': 'Last 24 hours', '1W': 'Last 7 days',
  '1M': 'Last month', '3M': 'Last 3 months', '1Y': 'Last year',
} as const;
export type ChartRange = keyof typeof ranges;

// UTC calendar windows clamp the day at month end (Mar 31 → Feb 28 or 29).
export function historyWindow(range: ChartRange, now = Date.now()) {
  const from = new Date(now);
  let interval: PremiumHistory['interval'];
  if (range === '1M' || range === '3M' || range === '1Y') {
    const day = from.getUTCDate();
    const months = range === '1Y' ? 12 : range === '3M' ? 3 : 1;
    from.setUTCMonth(from.getUTCMonth() - months + 1, 0);
    from.setUTCDate(Math.min(day, from.getUTCDate()));
    interval = '1d';
  } else {
    from.setTime(now - hour * ({ '1H': 1, '4H': 4, '1D': 24, '1W': 168 }[range]));
    interval = range === '1W' ? '1h' : '1m';
  }
  return { from: from.toISOString(), interval };
}

// Limit the axis to recorded coverage on long ranges. Preserve missing points
// inside the window and always show the actual start when we shorten the axis.
export function recordedWindow(history: PremiumHistory) {
  const first = Math.min(...history.points.map(p => Date.parse(p.t)).filter(Number.isFinite));
  const step = history.interval === '1d' ? 24 * hour : history.interval === '1h' ? hour : 0;
  if (step && Number.isFinite(first) && first - Date.parse(history.from) >= step) {
    return { data: { ...history, from: new Date(first).toISOString() }, since: 'Since ' + date.format(first) };
  }
  return { data: history, since: '' };
}

type Result = { key: string; data: PremiumHistory | null; since: string };
export function usePriceWindow(ticker: string, initial: ChartRange) {
  const [range, select] = useState<ChartRange>(initial);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Result>();
  const key = [ticker, range, attempt].join('/');
  useEffect(() => {
    if (!ticker) return;
    let pending: AbortController | undefined;
    let active = true;
    async function load() {
      if (document.hidden || pending || !active) return;
      const controller = new AbortController();
      pending = controller;
      const timeout = window.setTimeout(() => controller.abort(), 30_000);
      try {
        const history = await client.history(ticker, { ...historyWindow(range), issuers: 'all' }, controller.signal);
        if (active) setResult(history.ticker === ticker
          ? { key, ...recordedWindow(history) } : { key, data: null, since: '' });
      } catch {
        if (active) setResult({ key, data: null, since: '' });
      } finally {
        window.clearTimeout(timeout);
        pending = undefined;
      }
    }
    void load();
    const refresh = historyWindow(range).interval === '1m' ? 60_000 : 600_000;
    const timer = window.setInterval(load, refresh);
    document.addEventListener('visibilitychange', load);
    return () => {
      active = false;
      pending?.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', load);
    };
  }, [key, ticker, range]);
  const current = result?.key === key ? result : undefined;
  return { range, select, data: current?.data, since: current?.since, retry: () => setAttempt(n => n + 1) };
}

export type PriceWindow = ReturnType<typeof usePriceWindow>;

export function HistoryRanges({ range, select }: Pick<PriceWindow, 'range' | 'select'>) {
  return <div role="group" aria-label={localize("Chart time range")} className="history-ranges">
    {(Object.keys(ranges) as ChartRange[]).map(r => <button type="button" key={r} title={ranges[r]}
      aria-pressed={range === r} onClick={() => select(r)}>{r}</button>)}
  </div>;
}

import { localize } from '../locale';
import { Decimal } from '../../../src/normalize/units';
import { decimal } from '../live';
import './history-pair.css';

export type Observation = { time: number; iso: string; values: Map<string, { price: number; raw: string }> };
type Choice = { key: string; label: string; className: string };
export type Pair = [string, string];

const issuer = (key: string) => key.split(':')[0];
export function initialPair(choices: Choice[]): Pair | null {
  const first = choices[0];
  const other = choices.find(c => issuer(c.key) !== issuer(first.key));
  return first && other ? [first.key, other.key] : null;
}

// Selecting the other issuer swaps the two sides, including for a two-line chart.
export function changePair(pair: Pair, index: number, key: string): Pair {
  const next: Pair = [...pair];
  if (issuer(pair[1 - index]) === issuer(key)) next[1 - index] = pair[index];
  next[index] = key;
  return next;
}

// The history service bins at UTC boundaries. Empty bins must be selectable
// without snapping the cursor to a price from another minute, hour or day.
export function pairTimeline(observed: Observation[], start: number, end: number, step: number) {
  const first = Math.floor(start / step) * step;
  const count = Math.ceil((end - first) / step);
  // The server caps history at 2,000 bins. Include partial endpoints.
  if (!Number.isFinite(count) || count < 1 || count > 2002) return null;
  const points = new Map(observed.map(o => [o.time, o]));
  for (let i = 0; i < count; i++) {
    const time = first + i * step;
    if (!points.has(time)) points.set(time, { time, iso: new Date(time).toISOString(), values: new Map() });
  }
  return [...points.values()].sort((a,b) => a.time - b.time);
}

export function quote(sample: Observation, key: string) {
  const raw = sample.values.get(key)?.raw;
  return typeof raw === 'string' && /^\d+(\.\d+)?$/.test(raw) && Number.isFinite(+raw) && +raw > 0 ? raw : undefined;
}

export function pairNavigation(points: Observation[], [a, b]: Pair, time: number) {
  let count = 0;
  let previous: Observation | undefined;
  let next: Observation | undefined;
  let latest: Observation | undefined;
  if (issuer(a) !== issuer(b)) {
    for (const point of points) {
      if (!quote(point, a) || !quote(point, b)) continue;
      count++;
      latest = point;
      if (point.time < time) previous = point;
      if (point.time > time && !next) next = point;
    }
  }
  return { count, previous, next, latest };
}

// Cover both integer and fractional spans without changing global precision.
// The CSV and chart must agree even when displayed values round to a tie.
export function pairChange(base: string, second: string) {
  const precision = base.length + second.length;
  const Exact = precision > Decimal.precision ? Decimal.clone({ precision }) : Decimal;
  return new Exact(second).minus(base);
}

export function pairSummary(points: readonly Observation[], [a, b]: Pair) {
  let widest: Observation | undefined;
  let largest = new Decimal(0);
  if (issuer(a) !== issuer(b)) {
    for (const point of points) {
      const base = quote(point, a);
      const second = quote(point, b);
      if (!base || !second) continue;
      const size = pairChange(base, second).abs();
      if (!widest || size.gt(largest) || (size.eq(largest) && point.time > widest.time)) {
        widest = point;
        largest = size;
      }
    }
  }
  return { widest };
}

export function pairDifference(sample: Observation, [a, b]: Pair) {
  const base = quote(sample, a);
  const other = quote(sample, b);
  if (issuer(a) === issuer(b) || !base || !other) return null;
  const change = pairChange(base, other);
  const pct = change.abs().times(100).div(base);
  const sign = change.isZero() ? '' : change.isNegative() ? '−' : '+';
  const short = change.abs().gte('0.001') ? change.abs().toDecimalPlaces(4, Decimal.ROUND_HALF_UP) : change.abs();
  const amount = short.toFixed(Math.max(2, short.decimalPlaces()));
  const percent = pct.gt(0) && pct.lt('0.001') ? pct.toSignificantDigits(2, Decimal.ROUND_HALF_UP).toFixed()
    : pct.toFixed(3, Decimal.ROUND_HALF_UP);
  return { usd: sign + '$' + decimal(amount), percent: sign + decimal(percent) + '%' };
}

export type PairView = { choices: Choice[]; keys: Pair; select: (pair: Pair) => void };

export function HistoryPair({ view, sample }: { view: PairView; sample: Observation }) {
  const { choices, keys, select } = view;
  const diff = pairDifference(sample, keys);
  const picked = keys.map(key => choices.find(c => c.key === key)!);
  const name = (line: Choice) => line.label.replace(/ [^ ]+ (buy|sell)$/, '');
  const prices = picked.map(line => quote(sample, line.key));
  const rounded = prices.map(raw => raw && new Decimal(raw).toFixed(4, Decimal.ROUND_HALF_UP));
  const exact = (rounded[0] === rounded[1] && prices[0] !== prices[1]) || rounded.includes('0.0000');
  return <div className="history-pair" role="group" aria-label={localize("Paired prices per share")}>
    {picked.map((line, i) => {
      const price = exact ? prices[i] : rounded[i];
      return <div key={i} className={line.className}>
        <label><i aria-hidden/>
          <select aria-label={i === 0 ? localize("Base issuer") : localize("Second issuer")} value={line.key}
            onChange={event => select(changePair(keys, i, event.target.value))}>
            {choices.map(c => <option key={c.key} value={c.key}>
              {choices.some(o => o !== c && issuer(o.key) === issuer(c.key)) ? c.label : name(c)}
            </option>)}
          </select>
        </label>
        <strong title={prices[i] ? '$' + decimal(prices[i]) + ' per share' : undefined}>
          {price ? '$' + decimal(price) : localize("No sample")}
        </strong>
      </div>;
    })}
    <div className="pair-difference">
      <span>{localize("vs")} {name(picked[0])}</span>
      {diff ? <strong>{diff.usd} <small>{diff.percent}</small></strong> : <strong>{localize("No pair")}</strong>}
    </div>
  </div>;
}

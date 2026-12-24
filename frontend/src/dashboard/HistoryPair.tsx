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

const relations = ['Below', 'Equal', 'Above'] as const;
type Relation = typeof relations[number];
type Crossing = { time: number; to: 'Below' | 'Above' };
type Groups = Record<Relation, { count: number; latest?: Observation }>;

function emptyGroups(): Groups {
  return { Below: { count: 0 }, Equal: { count: 0 }, Above: { count: 0 } };
}

export function pairSummary(points: readonly Observation[], [a, b]: Pair, step?: number) {
  let widest: Observation | undefined;
  let largest = new Decimal(0);
  const groups = emptyGroups();
  const runs = emptyGroups();
  const crossings: Crossing[] = [];
  let previous: { time: number; relation: Relation } | undefined;
  let length = 0;
  if (issuer(a) !== issuer(b)) {
    for (const point of points) {
      const base = quote(point, a);
      const second = quote(point, b);
      if (!base || !second) {
        previous = undefined;
        continue;
      }
      const change = pairChange(base, second);
      const relation = change.isZero() ? 'Equal' : change.isNegative() ? 'Below' : 'Above';
      const group = groups[relation];
      group.count++;
      if (!group.latest || point.time > group.latest.time) group.latest = point;
      // A run follows actual UTC bins, even if a missing bin was omitted from the data.
      const adjacent = previous && step !== undefined && step > 0 && point.time - previous.time === step;
      length = adjacent && previous?.relation === relation ? length + 1 : 1;
      const run = runs[relation];
      if (length > run.count || (length === run.count && (!run.latest || point.time > run.latest.time))) {
        runs[relation] = { count: length, latest: point };
      }
      if (adjacent && previous && previous.relation !== 'Equal' && relation !== 'Equal' && previous.relation !== relation) {
        crossings.push({ time: point.time, to: relation });
      }
      previous = { time: point.time, relation };
      const size = change.abs();
      if (!widest || size.gt(largest) || (size.eq(largest) && point.time > widest.time)) {
        widest = point;
        largest = size;
      }
    }
  }
  return { widest, groups, runs, crossings };
}

// Crossings are recorded on the latter bin in the chart’s chronological order.
export function crossingNavigation(crossings: readonly Crossing[], time: number) {
  let previous: Crossing | undefined;
  let current: Crossing | undefined;
  let next: Crossing | undefined;
  for (const crossing of crossings) {
    if (crossing.time > time) {
      next = crossing;
      break;
    }
    if (crossing.time === time) current = crossing;
    else previous = crossing;
  }
  return { previous, current, next };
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

const name = (line: Choice) => line.label.replace(/ [^ ]+ (buy|sell)$/, '');
function choiceLabel(line: Choice, choices: Choice[]) {
  return choices.some(o => o !== line && issuer(o.key) === issuer(line.key)) ? line.label : name(line);
}

export function PairBreakdown({ view, summary, time, jump, id }: {
  view: PairView; summary: ReturnType<typeof pairSummary>; time: number; jump: (time: number) => void; id: string;
}) {
  const { groups, runs, crossings } = summary;
  const { previous, current, next } = crossingNavigation(crossings, time);
  const labels = view.keys.map(key => choiceLabel(view.choices.find(line => line.key === key)!, view.choices));
  return <div className="pair-breakdown" id={id} role="group" aria-labelledby={id + '-direction'} aria-describedby={id + '-hint'}>
    <strong className="pair-direction" id={id + '-direction'}>{labels[1]} {localize("vs")} {labels[0]}</strong>
    <span id={id + '-hint'}>{localize("Paired intervals only. Select a count to jump to the latest match.")}</span>
    <div className="pair-groups pair-counts">
      {relations.map(label => {
        const { count, latest } = groups[label];
        return <button type="button" key={label} disabled={!latest} aria-describedby={id + '-direction'}
          onClick={() => latest && jump(latest.time)}>
          {localize(label)} <strong>{count}</strong>
          {latest && <span className="sr-only">{localize("Jump to latest match")}</span>}
        </button>;
      })}
    </div>
    <div className="pair-runs" role="group" aria-labelledby={id + '-run'} aria-describedby={id + '-run-hint'}>
      <strong className="pair-subtitle" id={id + '-run'}>{localize("Longest run")}</strong>
      <span id={id + '-run-hint'}>{localize("Count adjacent UTC intervals. A change of group or a missing pair breaks the run. Jump to its end, latest on ties.")}</span>
      <div className="pair-counts">
        {relations.map(label => {
          const { count, latest } = runs[label];
          return <button type="button" key={label} disabled={!latest} aria-describedby={id + '-direction'}
            onClick={() => latest && jump(latest.time)}>
            <span className="sr-only">{localize("Longest run")} </span>
            {localize(label)} <strong>{count}</strong>
            {latest && <span className="sr-only">{localize("Jump to end of run")}</span>}
          </button>;
        })}
      </div>
    </div>
    <div className="pair-crossings" role="group" aria-labelledby={id + '-crossings'} aria-describedby={id + '-cross-hint'}>
      <div>
        <strong className="pair-subtitle" id={id + '-crossings'}>{localize("Direct crossings")} · {crossings.length}</strong>
        <span className="pair-crossing-now" role="status" aria-atomic="true">{current && <>
          {localize(current.to === 'Above' ? "Below → Above" : "Above → Below")} · {new Date(time).toISOString().slice(0, 16).replace('T', ' ')} UTC
        </>}</span>
        <span id={id + '-cross-hint'}>{localize("Only direct switches between Below and Above in adjacent intervals count. Equal, missing or invalid prices break the sequence. Jump to the second interval.")}</span>
      </div>
      <div className="pair-crossing-actions">
        <button type="button" disabled={!previous} aria-describedby={id + '-direction'}
          onClick={() => previous && jump(previous.time)}>{localize("Previous crossing")}</button>
        <button type="button" disabled={!next} aria-describedby={id + '-direction'}
          onClick={() => next && jump(next.time)}>{localize("Next crossing")}</button>
      </div>
    </div>
  </div>;
}

export function HistoryPair({ view, sample }: { view: PairView; sample: Observation }) {
  const { choices, keys, select } = view;
  const diff = pairDifference(sample, keys);
  const picked = keys.map(key => choices.find(c => c.key === key)!);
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
              {choiceLabel(c, choices)}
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

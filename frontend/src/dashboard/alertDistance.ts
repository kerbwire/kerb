import type { Decimal } from '../../../src/normalize/units';
import type { alertValue, PriceAlert } from './alertRules';

// Use the panel's own observation, including its source timestamp. A threshold
// may already be crossed while the one-shot hit is still being recorded.
export function alertProgress(rule: PriceAlert, reading: ReturnType<typeof alertValue> | undefined) {
  if (rule.paused || rule.hit || !reading ||
      (rule.after && Date.parse(reading.at) <= Date.parse(rule.after))) return null;
  const delta = reading.value.minus(rule.target);
  const remaining = rule.condition === 'below' ? delta : delta.negated();
  return { value: reading.value, remaining: remaining.isFinite() && remaining.gt(0) ? remaining : null };
}

export type AlertRow = { rule: PriceAlert; progress: ReturnType<typeof alertProgress> };
type Target = { rule: PriceAlert; remaining: Decimal };

export function closestTargets(rows: readonly AlertRow[]) {
  const result: { price?: Target; gap?: Target } = {};
  for (const { rule, progress } of rows) {
    const remaining = progress?.remaining;
    if (!remaining) continue;
    const unit = rule.condition === 'gap' ? 'gap' : 'price';
    const best = result[unit];
    // Strict comparisons preserve the first visible rule on a tie.
    if (!best || remaining.lt(best.remaining)) result[unit] = { rule, remaining };
  }
  return result;
}

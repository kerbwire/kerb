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

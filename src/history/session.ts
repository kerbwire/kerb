/**
 * US equity session classification, in New York time.
 *   regular   Mon-Fri 09:30-16:00 America/New_York
 *   weekend   Saturday or Sunday (New York calendar day)
 *   off_hours every other moment (weekday pre-market, after-hours, overnight)
 *
 * The scheduled holiday and early-close calendar overrides normal weekday hours.
 * DST is handled by Intl via the IANA zone, so no offsets are hard-coded.
 */
import { closingHour } from './market-calendar';

export type Session = 'regular' | 'off_hours' | 'weekend';

const nyFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  weekday: 'short', year: 'numeric', month: 'numeric', day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const OPEN_MIN = 9 * 60 + 30;

export function sessionAt(date: Date): Session {
  if (Number.isNaN(date.getTime())) throw new Error('sessionAt: invalid date');
  let weekday = '';
  const et = { year: 0, month: 0, day: 0 };
  let hour = 0;
  let minute = 0;
  for (const p of nyFormat.formatToParts(date)) {
    if (p.type === 'year' || p.type === 'month' || p.type === 'day') et[p.type] = Number(p.value);
    if (p.type === 'weekday') weekday = p.value;
    else if (p.type === 'hour') hour = Number(p.value) % 24;
    else if (p.type === 'minute') minute = Number(p.value);
  }
  if (weekday === 'Sat' || weekday === 'Sun') return 'weekend';
  const m = hour * 60 + minute;
  return m >= OPEN_MIN && m < closingHour(et) * 60 ? 'regular' : 'off_hours';
}

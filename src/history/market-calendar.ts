// Scheduled US equity holidays and 13:00 ET closes, 2026–2028.
// https://www.nyse.com/markets/hours-calendars
// This schedule does not predict unscheduled closures or venue-specific halts.
const holidays = new Set([
  20260101, 20260119, 20260216, 20260403, 20260525, 20260619, 20260703, 20260907, 20261126, 20261225,
  20270101, 20270118, 20270215, 20270326, 20270531, 20270618, 20270705, 20270906, 20271125, 20271224,
  20280117, 20280221, 20280414, 20280529, 20280619, 20280704, 20280904, 20281123, 20281225,
]);
const early = new Set([20261127, 20261224, 20271126, 20280703, 20281124]);
export function closingHour({ year, month, day }: { year: number; month: number; day: number }) {
  const key = year * 10000 + month * 100 + day;
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  if (weekday === 0 || weekday === 6 || holidays.has(key)) return 0;
  return early.has(key) ? 13 : 16;
}

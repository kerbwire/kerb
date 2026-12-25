import type { AfterHoursFilter } from './afterHoursModel';

export const viewKey = 'kerb.tape-views.v1';
export const maxViews = 8;
export const tapeTabs: readonly { key: AfterHoursFilter; label: string }[] = [
  { key: 'all', label: 'All 24/7' },
  { key: 'discounts', label: 'Discounts' },
  { key: 'gaps', label: 'Biggest Gaps' },
  { key: 'tightest', label: 'Tightest Spreads' },
];
export const minimumGaps = [25, 50, 100, 200];

export type TapeSettings = { filter: AfterHoursFilter; savedOnly: boolean; search: string; minimumGap: number };
export type TapeView = TapeSettings & { name: string };
type Store = Pick<Storage, 'getItem' | 'setItem'>;

const identity = (name: string) => name.normalize('NFKC').replace(/\s+/g, ' ').toUpperCase();
const validName = (name: string) => name.length <= 64 && Array.from(name).length <= 32 &&
  /[\p{L}\p{N}]/u.test(name) && /^[\p{L}\p{M}\p{N} ._&+()%-]+$/u.test(name);
export const validSearch = (text: string) => text.length <= 512 && Array.from(text).length <= 256 &&
  !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(text);

function validView(value: unknown): value is TapeView {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 5) return false;
  const v = value as Partial<TapeView>;
  return typeof v.name === 'string' && v.name === v.name.trim() && validName(v.name) &&
    typeof v.search === 'string' && validSearch(v.search) && typeof v.savedOnly === 'boolean' &&
    tapeTabs.some(tab => tab.key === v.filter) && typeof v.minimumGap === 'number' &&
    (v.minimumGap === 0 || minimumGaps.includes(v.minimumGap));
}

// Reject the whole record, including unknown fields, rather than stripping data on the next save.
export function parseViews(raw: string | null): TapeView[] | null {
  if (raw === null) return [];
  if (raw.length > 32768) return null;
  try {
    const views: unknown = JSON.parse(raw);
    if (!Array.isArray(views) || views.length > maxViews || !views.every(validView)) return null;
    return new Set(views.map(v => identity(v.name))).size === views.length ? views : null;
  } catch { return null; }
}

function candidate(views: TapeView[], input: string, settings: TapeSettings, editing = -1) {
  const name = input.trim();
  if (!validName(name)) return 'Use 1–32 characters with a letter or number. Simple punctuation is allowed.';
  if (typeof settings.search !== 'string' || !validSearch(settings.search)) return 'Use up to 256 search characters without control characters.';
  if (views.some((view, i) => i !== editing && identity(view.name) === identity(name))) return 'Choose a different view name.';
  const { filter, savedOnly, search, minimumGap } = settings;
  const next = { name, filter, savedOnly, search, minimumGap };
  return validView(next) ? next : 'Invalid view filters.';
}

export function addView(views: TapeView[], input: string, settings: TapeSettings) {
  const view = candidate(views, input, settings);
  if (typeof view === 'string') return view;
  if (views.length >= maxViews) return 'Remove a view before saving another.';
  return [...views, view];
}

export function editView(views: TapeView[], index: number, input: string, replacement?: TapeSettings) {
  const prior = views[index];
  if (!prior) return 'Views changed in another tab. Reload before continuing.';
  const view = candidate(views, input, replacement ?? prior, index);
  if (typeof view === 'string') return view;
  return views.map((existing, i) => i === index ? view : existing);
}

export async function writeViews(storage: Store, locks: LockManager | undefined, expected: string | null, views: TapeView[]) {
  const raw = JSON.stringify(views);
  if (!parseViews(raw) || !parseViews(expected)) throw new Error('Invalid views');
  if (!locks) throw new Error('View coordination unavailable');
  // Another tab may have written before its storage event reached this dialog.
  return locks.request(viewKey, { ifAvailable: true }, lock => {
    if (!lock || storage.getItem(viewKey) !== expected) return null;
    storage.setItem(viewKey, raw);
    return raw;
  });
}

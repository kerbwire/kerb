import type { Asset, AssetListing, Board, BoardListing } from '../../../src/client';
import { parseReview, reviewPath } from '../../../src/markets/review';

export const BASKET_MIN_AMOUNT = 10;
export const BASKET_MAX_AMOUNT = 50_000;
export const BASKET_DEFAULT_AMOUNT = 1000;
export const BASKET_MAX_LEGS = 12;
export const BASKET_MIN_WEIGHT = 1;
export const BASKET_MAX_WEIGHT = 100;
export const BASKET_MAX_NAME_LENGTH = 48;
export const BASKET_BUDGET_PRESETS = [500, 1000, 2500, 5000] as const;
export const BASKET_QUEUE_STORAGE_KEY = 'kerb-basket-queue-v1';

export type BasketPresetId = 'mag7' | 'ai' | 'beta' | 'core';

export type BasketLegInput = {
  ticker: string;
  weight: number;
};

export type BasketPreset = {
  id: BasketPresetId;
  name: string;
  shortName: string;
  tagline: string;
  legs: readonly BasketLegInput[];
};

export type BasketDraft = {
  preset: BasketPresetId | null;
  name: string;
  amount: number;
  legs: BasketLegInput[];
};

export type RoutedIssuerQuote = {
  listingId: string;
  issuer: 'robinhood' | 'ondo';
  symbol: string;
  token: string;
  buyPerShare: string;
  buyPrice: number;
  buyVsRefBps: number | null;
  flags: string[];
};

export type RoutedBasketLeg = {
  ticker: string;
  name: string;
  weight: number;
  weightPct: number;
  usdAmount: number;
  amountParam: string;
  estimatedShares: number | null;
  best: RoutedIssuerQuote | null;
  worst: RoutedIssuerQuote | null;
  issuerCount: number;
  savingsBps: number;
  savingsUsd: number;
  unavailableReason: string | null;
  reviewHref: string | null;
  compareHref: string;
  exceedsMaxTradeUsd: boolean;
  belowMinTradeUsd: boolean;
};

export type RoutedBasket = {
  draft: BasketDraft;
  totalBudget: number;
  totalWeight: number;
  isEqualWeighted: boolean;
  legs: RoutedBasketLeg[];
  routedCount: number;
  comparedCount: number;
  totalSavingsUsd: number;
  weightedSavingsBps: number;
  issuersUsed: ('robinhood' | 'ondo')[];
  firstReviewHref: string | null;
  firstRoutedTicker: string | null;
  hasLimitWarning: boolean;
};

export type BasketQueueItem = {
  ticker: string;
  name: string;
  issuer: 'robinhood' | 'ondo';
  symbol: string;
  token: string;
  usdAmount: number;
  amountParam: string;
  reviewHref: string;
};

export type BasketQueue = {
  version: 1;
  basketName: string;
  preset: BasketPresetId | null;
  totalAmount: number;
  returnHref: string;
  activeIndex: number;
  items: BasketQueueItem[];
  createdAt: string;
};

const TICKER_RE = /^[A-Z0-9.]{1,10}$/;
const POSITIVE_INT_RE = /^\d+$/;
const FINITE_DECIMAL_RE = /^\s*-?\d+(?:\.\d+)?\s*$/;
const ISSUER_ORDER: readonly ('robinhood' | 'ondo')[] = ['robinhood', 'ondo'];

function isSupportedIssuer(value: string): value is 'robinhood' | 'ondo' {
  return value === 'robinhood' || value === 'ondo';
}

export function equalizeLegs(tickers: readonly string[]): BasketLegInput[] {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of tickers) {
    const ticker = raw.trim().toUpperCase();
    if (!TICKER_RE.test(ticker) || seen.has(ticker)) continue;
    seen.add(ticker);
    unique.push(ticker);
    if (unique.length >= BASKET_MAX_LEGS) break;
  }
  if (!unique.length) return [];
  const equalWeight = Math.max(
    BASKET_MIN_WEIGHT,
    Math.min(BASKET_MAX_WEIGHT, Math.round(100 / unique.length)),
  );
  return unique.map((ticker) => ({ ticker, weight: equalWeight }));
}

export const BASKET_PRESETS: readonly BasketPreset[] = [
  {
    id: 'mag7',
    name: 'Magnificent 7',
    shortName: 'Mag 7',
    tagline: 'Mega-cap US tech leaders, equal-weighted across 7 stocks.',
    legs: equalizeLegs(['NVDA', 'AAPL', 'MSFT', 'META', 'GOOGL', 'AMZN', 'TSLA']),
  },
  {
    id: 'ai',
    name: 'AI Infrastructure',
    shortName: 'AI Infra',
    tagline: 'Compute, cloud, and enterprise AI leaders.',
    legs: equalizeLegs(['NVDA', 'MSFT', 'META', 'GOOGL', 'PLTR', 'AMZN']),
  },
  {
    id: 'beta',
    name: 'Crypto & High-Beta',
    shortName: 'High-Beta',
    tagline: 'Digital-asset proxies and high-momentum equities.',
    legs: equalizeLegs(['MSTR', 'COIN', 'TSLA', 'CRCL', 'PLTR', 'GME']),
  },
  {
    id: 'core',
    name: 'Index Core',
    shortName: 'Index Core',
    tagline: 'Broad S&P 500 and Nasdaq ETFs paired with mega-cap weights.',
    legs: equalizeLegs(['SPY', 'QQQ', 'AAPL', 'MSFT', 'NVDA']),
  },
] as const;

export function getBasketPreset(id: string | null | undefined): BasketPreset | undefined {
  if (!id) return undefined;
  const key = id.trim().toLowerCase();
  return BASKET_PRESETS.find((preset) => preset.id === key);
}

export function sanitizeBasketName(raw: string | null | undefined, fallback = 'Custom Basket'): string {
  if (typeof raw !== 'string') return fallback;
  let cleaned = '';
  for (const ch of raw) {
    const code = ch.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) continue;
    if (ch === '<' || ch === '>' || ch === '"' || ch === '`') continue;
    cleaned += ch;
  }
  const normalized = cleaned.replace(/\s+/g, ' ').trim().slice(0, BASKET_MAX_NAME_LENGTH).trim();
  return normalized || fallback;
}

export function sanitizeBasketAmount(
  raw: number | string | null | undefined,
  fallback = BASKET_DEFAULT_AMOUNT,
): number {
  let num: number;
  if (typeof raw === 'number') {
    num = raw;
  } else if (typeof raw === 'string' && FINITE_DECIMAL_RE.test(raw)) {
    num = Number(raw.trim());
  } else {
    return fallback;
  }
  if (!Number.isFinite(num) || num <= 0) return fallback;
  const clamped = Math.min(BASKET_MAX_AMOUNT, Math.max(BASKET_MIN_AMOUNT, num));
  return Math.round(clamped * 100) / 100;
}

export function sanitizeWeight(raw: number | string | null | undefined): number | null {
  if (typeof raw === 'number') {
    if (!Number.isInteger(raw) || raw < BASKET_MIN_WEIGHT) return null;
    return Math.min(BASKET_MAX_WEIGHT, raw);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!POSITIVE_INT_RE.test(trimmed)) return null;
    const parsed = Number(trimmed);
    if (!Number.isInteger(parsed) || parsed < BASKET_MIN_WEIGHT) return null;
    return Math.min(BASKET_MAX_WEIGHT, parsed);
  }
  return null;
}

export function formatAmountParam(amount: number): string {
  const fixed = amount.toFixed(2);
  return fixed.replace(/\.?0+$/, '');
}

export function formatReviewAmount(usdAmount: number): string | null {
  if (!Number.isFinite(usdAmount) || usdAmount <= 0) return null;
  const decimals = usdAmount >= 0.01 ? 2 : 6;
  const trimmed = usdAmount.toFixed(decimals).replace(/\.?0+$/, '');
  if (!/^\d+(?:\.\d+)?$/.test(trimmed) || !/[1-9]/.test(trimmed)) return null;
  return trimmed;
}

export function presetToDraft(
  id: BasketPresetId,
  amount = BASKET_DEFAULT_AMOUNT,
  allowedTickers?: readonly string[],
): BasketDraft {
  const preset = getBasketPreset(id) ?? BASKET_PRESETS[0];
  const allowed = allowedTickers?.length
    ? new Set(allowedTickers.map((t) => t.trim().toUpperCase()))
    : null;
  const filtered = allowed
    ? preset.legs.filter((leg) => allowed.has(leg.ticker))
    : preset.legs;
  const legs = filtered.length
    ? equalizeLegs(filtered.map((leg) => leg.ticker))
    : preset.legs.map((leg) => ({ ...leg }));
  return {
    preset: preset.id,
    name: preset.name,
    amount: sanitizeBasketAmount(amount),
    legs,
  };
}

function legsMatchPreset(draft: BasketDraft, preset: BasketPreset): boolean {
  if (draft.legs.length !== preset.legs.length) return false;
  return draft.legs.every(
    (leg, idx) =>
      leg.ticker.toUpperCase() === preset.legs[idx].ticker &&
      leg.weight === preset.legs[idx].weight,
  );
}

function extractQueryString(search: string): string {
  const withoutHash = search.split('#')[0] ?? '';
  const qIndex = withoutHash.indexOf('?');
  return qIndex >= 0 ? withoutHash.slice(qIndex + 1) : withoutHash;
}

export function parseBasketQuery(
  search: string,
  allowedTickers?: readonly string[],
): BasketDraft {
  const params = new URLSearchParams(extractQueryString(search));
  const amount = sanitizeBasketAmount(params.get('amount'), BASKET_DEFAULT_AMOUNT);
  const allowed = allowedTickers?.length
    ? new Set(allowedTickers.map((t) => t.trim().toUpperCase()))
    : null;

  const rawLegs = params.get('legs');
  if (rawLegs !== null) {
    const parsedLegs: BasketLegInput[] = [];
    const seen = new Set<string>();
    for (const part of rawLegs.split(',')) {
      const piece = part.trim();
      if (!piece) continue;
      const segments = piece.split(':');
      if (segments.length !== 2) continue;
      const ticker = segments[0].trim().toUpperCase();
      if (!TICKER_RE.test(ticker) || seen.has(ticker)) continue;
      if (allowed && !allowed.has(ticker)) continue;
      const weight = sanitizeWeight(segments[1]);
      if (weight === null) continue;
      seen.add(ticker);
      parsedLegs.push({ ticker, weight });
      if (parsedLegs.length >= BASKET_MAX_LEGS) break;
    }

    if (parsedLegs.length > 0) {
      return {
        preset: null,
        name: sanitizeBasketName(params.get('name'), 'Custom Basket'),
        amount,
        legs: parsedLegs,
      };
    }
  }

  const preset = getBasketPreset(params.get('preset'));
  if (preset) {
    return presetToDraft(preset.id, amount, allowedTickers);
  }

  return presetToDraft('mag7', amount, allowedTickers);
}

export function encodeBasketQuery(draft: BasketDraft): string {
  const amount = sanitizeBasketAmount(draft.amount);
  const amountStr = formatAmountParam(amount);

  if (draft.preset) {
    const preset = getBasketPreset(draft.preset);
    if (preset && legsMatchPreset(draft, preset) && sanitizeBasketName(draft.name, preset.name) === preset.name) {
      return `?preset=${preset.id}&amount=${amountStr}`;
    }
  }

  const cleanLegs: BasketLegInput[] = [];
  const seen = new Set<string>();
  for (const leg of draft.legs) {
    const ticker = leg.ticker.trim().toUpperCase();
    const weight = sanitizeWeight(leg.weight);
    if (!TICKER_RE.test(ticker) || weight === null || seen.has(ticker)) continue;
    seen.add(ticker);
    cleanLegs.push({ ticker, weight });
    if (cleanLegs.length >= BASKET_MAX_LEGS) break;
  }

  if (!cleanLegs.length) {
    return `?preset=mag7&amount=${amountStr}`;
  }

  const params = new URLSearchParams();
  params.set('name', sanitizeBasketName(draft.name, 'Custom Basket'));
  params.set('amount', amountStr);
  const legsParam = cleanLegs.map((leg) => `${leg.ticker}:${leg.weight}`).join(',');
  return `?${params.toString()}&legs=${legsParam}`;
}

export function basketPath(draft: BasketDraft): string {
  return `/dashboard/baskets${encodeBasketQuery(draft)}`;
}

function matchAssetListing(asset: Asset | undefined, boardListing: BoardListing): AssetListing | undefined {
  if (!asset) return undefined;
  return (
    asset.listings.find((item) => item.listingId === boardListing.listingId) ??
    asset.listings.find(
      (item) =>
        item.issuer === boardListing.issuer &&
        item.symbol.toUpperCase() === boardListing.symbol.toUpperCase(),
    ) ??
    asset.listings.find((item) => item.issuer === boardListing.issuer)
  );
}

function parsePositivePrice(value: string | null | undefined): number | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}

function compareIssuerQuotes(a: RoutedIssuerQuote, b: RoutedIssuerQuote): number {
  if (a.buyPrice !== b.buyPrice) return a.buyPrice - b.buyPrice;
  const orderA = ISSUER_ORDER.indexOf(a.issuer);
  const orderB = ISSUER_ORDER.indexOf(b.issuer);
  if (orderA !== orderB) return orderA - orderB;
  return a.listingId.localeCompare(b.listingId);
}

function buildSafeReviewHref(
  ticker: string,
  amountParam: string | null,
  best: RoutedIssuerQuote | null,
): string | null {
  if (!best || !amountParam || !best.token) return null;
  try {
    const href = reviewPath({
      ticker,
      side: 'buy',
      amount: amountParam,
      issuer: best.issuer,
      token: best.token,
    });
    const verified = parseReview(href);
    return verified && verified !== 'invalid' ? href : null;
  } catch {
    return null;
  }
}

export function routeBasket(
  draft: BasketDraft,
  assets: readonly Asset[],
  board: Board | null,
  options?: { maxTradeUsd?: number },
): RoutedBasket {
  const totalBudget = sanitizeBasketAmount(draft.amount);
  const maxTradeUsd =
    options?.maxTradeUsd && Number.isFinite(options.maxTradeUsd) && options.maxTradeUsd > 0
      ? options.maxTradeUsd
      : undefined;

  const assetByTicker = new Map<string, Asset>();
  for (const asset of assets) {
    assetByTicker.set(asset.ticker.toUpperCase(), asset);
  }

  const rowByTicker = new Map<string, Board['rows'][number]>();
  if (board) {
    for (const row of board.rows) {
      rowByTicker.set(row.ticker.toUpperCase(), row);
    }
  }

  const sanitizedLegs: BasketLegInput[] = [];
  const seen = new Set<string>();
  for (const leg of draft.legs) {
    const ticker = leg.ticker.trim().toUpperCase();
    const weight = sanitizeWeight(leg.weight);
    if (!TICKER_RE.test(ticker) || weight === null || seen.has(ticker)) continue;
    seen.add(ticker);
    sanitizedLegs.push({ ticker, weight });
    if (sanitizedLegs.length >= BASKET_MAX_LEGS) break;
  }

  const totalWeight = sanitizedLegs.reduce((sum, leg) => sum + leg.weight, 0);
  const isEqualWeighted =
    sanitizedLegs.length > 0 &&
    sanitizedLegs.every((leg) => leg.weight === sanitizedLegs[0].weight);

  let routedCount = 0;
  let comparedCount = 0;
  let totalSavingsUsd = 0;
  let comparedUsd = 0;
  const usedIssuerSet = new Set<'robinhood' | 'ondo'>();

  const legs: RoutedBasketLeg[] = sanitizedLegs.map((leg) => {
    const asset = assetByTicker.get(leg.ticker);
    const row = rowByTicker.get(leg.ticker);
    const shareRatio = totalWeight > 0 ? leg.weight / totalWeight : 0;
    const weightPct = shareRatio * 100;
    const rawUsd = totalBudget * shareRatio;
    const usdAmount = rawUsd >= 0.01 ? roundCents(rawUsd) : Math.round(rawUsd * 1_000_000) / 1_000_000;
    const amountParam = formatReviewAmount(usdAmount) ?? '0';
    const canonicalTicker = asset?.ticker ?? leg.ticker;
    const compareHref = `/dashboard/compare?ticker=${encodeURIComponent(canonicalTicker)}`;

    const priced: RoutedIssuerQuote[] = [];
    let unavailableReason: string | null = null;

    if (row && row.error == null) {
      for (const listing of row.listings) {
        if (listing.unavailable != null) {
          if (!unavailableReason) unavailableReason = listing.unavailable;
          continue;
        }
        const buyPrice = parsePositivePrice(listing.buyPerShare);
        if (buyPrice === null || !listing.buyPerShare) continue;
        const matched = matchAssetListing(asset, listing);
        const issuer = matched?.issuer ?? (isSupportedIssuer(listing.issuer) ? listing.issuer : null);
        if (!issuer) continue;
        priced.push({
          listingId: matched?.listingId ?? listing.listingId,
          issuer,
          symbol: matched?.symbol ?? listing.symbol,
          token: matched?.address ?? '',
          buyPerShare: listing.buyPerShare,
          buyPrice,
          buyVsRefBps: listing.buyVsRefBps,
          flags: listing.flags,
        });
      }
    } else if (row?.error) {
      unavailableReason = row.error;
    }

    priced.sort(compareIssuerQuotes);

    const best = priced[0] ?? null;
    const worst = priced.length >= 2 ? priced[priced.length - 1] : null;
    const estimatedShares = best ? usdAmount / best.buyPrice : null;

    let savingsBps = 0;
    let savingsUsd = 0;
    if (best && worst && worst.buyPrice > best.buyPrice) {
      const ratio = (worst.buyPrice - best.buyPrice) / worst.buyPrice;
      savingsBps = Math.round(ratio * 10_000);
      savingsUsd = usdAmount * ratio;
    }

    if (best) {
      routedCount += 1;
      usedIssuerSet.add(best.issuer);
      unavailableReason = null;
    }
    if (best && worst) {
      comparedCount += 1;
      comparedUsd += usdAmount;
      totalSavingsUsd += savingsUsd;
    }

    const reviewHref = buildSafeReviewHref(canonicalTicker, formatReviewAmount(usdAmount), best);
    const exceedsMaxTradeUsd = maxTradeUsd !== undefined && usdAmount > maxTradeUsd;
    const belowMinTradeUsd = usdAmount < 1;

    return {
      ticker: canonicalTicker,
      name: asset?.name ?? row?.name ?? canonicalTicker,
      weight: leg.weight,
      weightPct,
      usdAmount,
      amountParam,
      estimatedShares,
      best,
      worst,
      issuerCount: priced.length,
      savingsBps,
      savingsUsd,
      unavailableReason,
      reviewHref,
      compareHref,
      exceedsMaxTradeUsd,
      belowMinTradeUsd,
    };
  });

  const issuersUsed = ISSUER_ORDER.filter((issuer) => usedIssuerSet.has(issuer));
  const weightedSavingsBps =
    comparedUsd > 0 ? Math.round((totalSavingsUsd / comparedUsd) * 10_000) : 0;
  const firstRoutable = legs.find((leg) => leg.reviewHref !== null) ?? null;

  return {
    draft: {
      preset: draft.preset,
      name: sanitizeBasketName(draft.name, 'Custom Basket'),
      amount: totalBudget,
      legs: sanitizedLegs,
    },
    totalBudget,
    totalWeight,
    isEqualWeighted,
    legs,
    routedCount,
    comparedCount,
    totalSavingsUsd,
    weightedSavingsBps,
    issuersUsed,
    firstReviewHref: firstRoutable?.reviewHref ?? null,
    firstRoutedTicker: firstRoutable?.ticker ?? null,
    hasLimitWarning: legs.some((leg) => leg.exceedsMaxTradeUsd || leg.belowMinTradeUsd),
  };
}

export function createBasketQueue(
  routed: RoutedBasket,
  startTickerOrIndex?: string | number,
  now = new Date().toISOString(),
): BasketQueue | null {
  const items: BasketQueueItem[] = [];
  for (const leg of routed.legs) {
    if (!leg.best || !leg.reviewHref) continue;
    items.push({
      ticker: leg.ticker,
      name: leg.name,
      issuer: leg.best.issuer,
      symbol: leg.best.symbol,
      token: leg.best.token,
      usdAmount: leg.usdAmount,
      amountParam: leg.amountParam,
      reviewHref: leg.reviewHref,
    });
  }
  if (!items.length) return null;

  let activeIndex = 0;
  if (typeof startTickerOrIndex === 'number' && Number.isInteger(startTickerOrIndex)) {
    activeIndex = Math.max(0, Math.min(items.length - 1, startTickerOrIndex));
  } else if (typeof startTickerOrIndex === 'string' && startTickerOrIndex.trim()) {
    const key = startTickerOrIndex.trim().toUpperCase();
    const found = items.findIndex((item) => item.ticker.toUpperCase() === key);
    if (found >= 0) activeIndex = found;
  }

  const preset = routed.draft.preset ? getBasketPreset(routed.draft.preset) : undefined;
  const basketName = preset ? preset.shortName : sanitizeBasketName(routed.draft.name, 'Custom Basket');

  return {
    version: 1,
    basketName,
    preset: preset?.id ?? null,
    totalAmount: routed.totalBudget,
    returnHref: basketPath(routed.draft),
    activeIndex,
    items,
    createdAt: now,
  };
}

function getDefaultSessionStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

function isValidQueueItem(value: unknown): value is BasketQueueItem {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  if (
    typeof item.ticker !== 'string' ||
    typeof item.name !== 'string' ||
    (item.issuer !== 'robinhood' && item.issuer !== 'ondo') ||
    typeof item.symbol !== 'string' ||
    typeof item.token !== 'string' ||
    typeof item.usdAmount !== 'number' ||
    !Number.isFinite(item.usdAmount) ||
    item.usdAmount <= 0 ||
    typeof item.amountParam !== 'string' ||
    typeof item.reviewHref !== 'string'
  ) {
    return false;
  }
  const parsed = parseReview(item.reviewHref);
  if (!parsed || parsed === 'invalid') return false;
  return (
    parsed.ticker === item.ticker &&
    parsed.issuer === item.issuer &&
    parsed.token.toLowerCase() === item.token.toLowerCase()
  );
}

export function readBasketQueue(
  storage?: Pick<Storage, 'getItem'> | null,
): BasketQueue | null {
  const target = storage === undefined ? getDefaultSessionStorage() : storage;
  if (!target) return null;
  try {
    const raw = target.getItem(BASKET_QUEUE_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const obj = parsed as Record<string, unknown>;
    if (obj.version !== 1) return null;
    if (typeof obj.basketName !== 'string' || !obj.basketName.trim()) return null;
    if (typeof obj.totalAmount !== 'number' || !Number.isFinite(obj.totalAmount) || obj.totalAmount <= 0) {
      return null;
    }
    if (typeof obj.returnHref !== 'string' || !obj.returnHref.startsWith('/dashboard/baskets')) {
      return null;
    }
    if (!Array.isArray(obj.items) || obj.items.length === 0 || obj.items.length > BASKET_MAX_LEGS) {
      return null;
    }
    if (!obj.items.every(isValidQueueItem)) return null;
    const preset =
      obj.preset === null
        ? null
        : typeof obj.preset === 'string' && getBasketPreset(obj.preset)
          ? (obj.preset as BasketPresetId)
          : null;
    const activeIndex =
      typeof obj.activeIndex === 'number' && Number.isInteger(obj.activeIndex)
        ? Math.max(0, Math.min(obj.items.length - 1, obj.activeIndex))
        : 0;
    const createdAt = typeof obj.createdAt === 'string' ? obj.createdAt : '';
    return {
      version: 1,
      basketName: sanitizeBasketName(obj.basketName, 'Custom Basket'),
      preset,
      totalAmount: obj.totalAmount,
      returnHref: obj.returnHref,
      activeIndex,
      items: obj.items,
      createdAt,
    };
  } catch {
    return null;
  }
}

export function saveBasketQueue(
  queue: BasketQueue,
  storage?: Pick<Storage, 'setItem'> | null,
): boolean {
  const target = storage === undefined ? getDefaultSessionStorage() : storage;
  if (!target) return false;
  try {
    target.setItem(BASKET_QUEUE_STORAGE_KEY, JSON.stringify(queue));
    return true;
  } catch {
    return false;
  }
}

export function clearBasketQueue(
  storage?: Pick<Storage, 'removeItem'> | null,
): boolean {
  const target = storage === undefined ? getDefaultSessionStorage() : storage;
  if (!target) return false;
  try {
    target.removeItem(BASKET_QUEUE_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

export function syncQueueIndexForUrl(queue: BasketQueue, url?: string): number {
  if (!url) return queue.activeIndex;
  const parsed = parseReview(url);
  if (parsed && parsed !== 'invalid') {
    const exact = queue.items.findIndex(
      (item) =>
        item.ticker === parsed.ticker &&
        item.issuer === parsed.issuer &&
        item.token.toLowerCase() === parsed.token.toLowerCase() &&
        item.amountParam === parsed.amount,
    );
    if (exact >= 0) return exact;
    const byTicker = queue.items.findIndex((item) => item.ticker === parsed.ticker);
    if (byTicker >= 0) return byTicker;
  }
  const ticker = new URLSearchParams(extractQueryString(url)).get('ticker')?.trim().toUpperCase();
  if (ticker) {
    const byTicker = queue.items.findIndex((item) => item.ticker.toUpperCase() === ticker);
    if (byTicker >= 0) return byTicker;
  }
  return queue.activeIndex;
}

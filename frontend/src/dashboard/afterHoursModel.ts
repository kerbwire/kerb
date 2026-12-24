import type { Asset, Board, BoardListing, BoardRow } from '../../../src/client';
import { closingHour } from '../../../src/history/market-calendar';
import { extraAssets } from '../../../src/markets/model';
import { Decimal } from '../../../src/normalize/units';
import { boardRow, decimal } from '../live';
import { issuerName } from './presentation';
import { referenceStatus } from './priceAvailability';
import { isReference } from './references';
import { tickerList } from './tickerList';

export type UsMarketSessionState =
  | 'CLOSED_HOLIDAY'
  | 'CLOSED_WEEKEND'
  | 'CLOSED_OVERNIGHT'
  | 'PRE_MARKET'
  | 'REGULAR'
  | 'AFTER_HOURS';

export type UsMarketSession = {
  state: UsMarketSessionState;
  isClosed: boolean;
  headline: string;
  badge: string;
  sessionLabel: string;
  etClock: string;
  countdownLabel: string;
  nextChangeAt: string;
};

export type AfterHoursStatus = 'discount' | 'near' | 'premium' | 'unavailable';
export type AfterHoursFilter = 'all' | 'discounts' | 'gaps' | 'tightest';
export type ReferenceFlag = ReturnType<typeof referenceStatus>;

export type AfterHoursTapeRow = {
  ticker: string;
  name: string;
  referenceMid: string | null;
  referenceAgeSec: number | null;
  referenceSource: string | null;
  referenceGeneratedAt: string | null;
  referenceStatus: ReferenceFlag;
  bestBuyPerShare: string | null;
  bestIssuer: string | null;
  bestIssuerName: string | null;
  bestSymbol: string | null;
  bestBuyVsRefBps: number | null;
  bestSellPerShare: string | null;
  tightestSpreadBps: number | null;
  gapBps: number | null;
  gapQuotes: { listingId: string; symbol: string; issuer: string; price: string; bps: number; lowest: boolean }[];
  savingsPer1k: number | null;
  liveIssuerCount: number;
  totalIssuerCount: number;
  status: AfterHoursStatus;
  error: string | null;
};

export type AfterHoursTape = {
  rows: AfterHoursTapeRow[];
  biggestDiscount: AfterHoursTapeRow | null;
  widestGap: AfterHoursTapeRow | null;
  tightestSpread: AfterHoursTapeRow | null;
  activeCount: number;
  totalCount: number;
  discountCount: number;
  gapCount: number;
};

export type BuildAfterHoursTapeOptions = {
  now?: number;
  boardError?: boolean;
};

type EtParts = {
  year: number;
  month: number;
  day: number;
  weekday: number;
  weekdayShort: string;
  hour: number;
  minute: number;
  second: number;
  tzName: string;
};

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const EXTRA_TICKERS = new Set<string>(extraAssets.map((item) => item.ticker.toUpperCase()));

const ET_PARTS_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  weekday: 'short',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
  timeZoneName: 'short',
});

function readEtParts(date: Date): EtParts {
  const parts = ET_PARTS_FORMATTER.formatToParts(date);
  let year = 1970;
  let month = 1;
  let day = 1;
  let weekdayShort = 'Thu';
  let hour = 0;
  let minute = 0;
  let second = 0;
  let tzName = 'ET';

  for (const part of parts) {
    switch (part.type) {
      case 'year':
        year = Number(part.value);
        break;
      case 'month':
        month = Number(part.value);
        break;
      case 'day':
        day = Number(part.value);
        break;
      case 'weekday':
        weekdayShort = part.value;
        break;
      case 'hour':
        hour = Number(part.value) % 24;
        break;
      case 'minute':
        minute = Number(part.value);
        break;
      case 'second':
        second = Number(part.value);
        break;
      case 'timeZoneName':
        tzName = part.value;
        break;
      default:
        break;
    }
  }

  return {
    year,
    month,
    day,
    weekday: WEEKDAY_INDEX[weekdayShort] ?? 0,
    weekdayShort,
    hour,
    minute,
    second,
    tzName,
  };
}

function addCalendarDays(year: number, month: number, day: number, deltaDays: number) {
  const shifted = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  };
}

/**
 * Convert an America/New_York wall-clock timestamp into an exact UTC epoch ms,
 * staying exact across EST/EDT daylight saving transitions with zero external deps.
 */
function etWallClockToUtcMs(year: number, month: number, day: number, hour: number, minute: number): number {
  const desiredWallMs = Date.UTC(year, month - 1, day, hour, minute, 0);
  // Start with standard EST offset (UTC-5) and refine against Intl's ET wall clock.
  let utcMs = desiredWallMs + 5 * 3_600_000;
  for (let i = 0; i < 3; i++) {
    const observed = readEtParts(new Date(utcMs));
    const observedWallMs = Date.UTC(
      observed.year,
      observed.month - 1,
      observed.day,
      observed.hour,
      observed.minute,
      observed.second,
    );
    const diffMs = desiredWallMs - observedWallMs;
    if (diffMs === 0) break;
    utcMs += diffMs;
  }
  return utcMs;
}

function formatEtClock(et: EtParts): string {
  const period = et.hour >= 12 ? 'PM' : 'AM';
  const hour12 = et.hour % 12 || 12;
  const paddedMin = String(et.minute).padStart(2, '0');
  return `${et.weekdayShort} ${hour12}:${paddedMin} ${period} ${et.tzName}`;
}

function formatCountdownDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '<1m';
  const totalMinutes = Math.floor(ms / 60_000);
  if (totalMinutes < 1) return '<1m';
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) {
    if (minutes > 0) return `${days}d ${hours}h ${minutes}m`;
    if (hours > 0) return `${days}d ${hours}h`;
    return `${days}d`;
  }
  if (hours > 0) {
    return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  }
  return `${minutes}m`;
}

/**
 * Determine the current US equity market session in America/New_York time
 * and compute an exact DST-safe countdown to the next regular open or close.
 */
export function getUsMarketSession(now: Date = new Date()): UsMarketSession {
  const safeNow = Number.isFinite(now.getTime()) ? now : new Date();
  const nowMs = safeNow.getTime();
  const et = readEtParts(safeNow);
  const minuteOfDay = et.hour * 60 + et.minute;
  const etClock = formatEtClock(et);

  const nextRegularOpenMs = (deltaDays: number) => {
    let targetDay = addCalendarDays(et.year, et.month, et.day, deltaDays);
    while (!closingHour(targetDay)) targetDay = addCalendarDays(et.year, et.month, et.day, ++deltaDays);
    return etWallClockToUtcMs(targetDay.year, targetDay.month, targetDay.day, 9, 30);
  };

  if (et.weekday === 0 || et.weekday === 6) {
    const daysToMonday = et.weekday === 6 ? 2 : 1;
    const targetMs = nextRegularOpenMs(daysToMonday);
    return {
      state: 'CLOSED_WEEKEND',
      isClosed: true,
      headline: 'Wall Street is closed for the weekend.',
      badge: '24/7 ON-CHAIN LIVE',
      sessionLabel: 'Weekend',
      etClock,
      countdownLabel: `Opens in ${formatCountdownDuration(targetMs - nowMs)}`,
      nextChangeAt: new Date(targetMs).toISOString(),
    };
  }

  const close = closingHour(et);
  if (!close) {
    const targetMs = nextRegularOpenMs(1);
    return {
      state: 'CLOSED_HOLIDAY', isClosed: true, headline: 'US market holiday.',
      badge: '24/7 ON-CHAIN LIVE', sessionLabel: 'Holiday', etClock,
      countdownLabel: 'Opens in ' + formatCountdownDuration(targetMs - nowMs),
      nextChangeAt: new Date(targetMs).toISOString(),
    };
  }
  if (minuteOfDay < 4 * 60) {
    const targetMs = nextRegularOpenMs(0);
    return {
      state: 'CLOSED_OVERNIGHT',
      isClosed: true,
      headline: 'Wall Street is closed.',
      badge: '24/7 ON-CHAIN LIVE',
      sessionLabel: 'Overnight',
      etClock,
      countdownLabel: `Opens in ${formatCountdownDuration(targetMs - nowMs)}`,
      nextChangeAt: new Date(targetMs).toISOString(),
    };
  }

  if (minuteOfDay < 9 * 60 + 30) {
    const targetMs = nextRegularOpenMs(0);
    return {
      state: 'PRE_MARKET',
      isClosed: true,
      headline: 'US pre-market · On-chain 24/7',
      badge: 'PRE-MARKET · 24/7 ON-CHAIN LIVE',
      sessionLabel: 'Pre-market',
      etClock,
      countdownLabel: `Opens in ${formatCountdownDuration(targetMs - nowMs)}`,
      nextChangeAt: new Date(targetMs).toISOString(),
    };
  }

  if (minuteOfDay < close * 60) {
    const targetMs = etWallClockToUtcMs(et.year, et.month, et.day, close, 0);
    return {
      state: 'REGULAR',
      isClosed: false,
      headline: 'US markets open · On-chain live',
      badge: 'US SESSION · 24/7 ON-CHAIN LIVE',
      sessionLabel: 'Regular hours',
      etClock,
      countdownLabel: `Closes in ${formatCountdownDuration(targetMs - nowMs)}`,
      nextChangeAt: new Date(targetMs).toISOString(),
    };
  }

  const daysToNextOpen = et.weekday === 5 ? 3 : 1;
  const targetMs = nextRegularOpenMs(daysToNextOpen);

  if (minuteOfDay < 20 * 60) {
    return {
      state: 'AFTER_HOURS',
      isClosed: true,
      headline: 'Wall Street after-hours · On-chain live',
      badge: 'AFTER-HOURS · 24/7 ON-CHAIN LIVE',
      sessionLabel: 'After-hours',
      etClock,
      countdownLabel: `Opens in ${formatCountdownDuration(targetMs - nowMs)}`,
      nextChangeAt: new Date(targetMs).toISOString(),
    };
  }

  return {
    state: 'CLOSED_OVERNIGHT',
    isClosed: true,
    headline: 'Wall Street is closed.',
    badge: '24/7 ON-CHAIN LIVE',
    sessionLabel: 'Overnight',
    etClock,
    countdownLabel: `Opens in ${formatCountdownDuration(targetMs - nowMs)}`,
    nextChangeAt: new Date(targetMs).toISOString(),
  };
}

function isPositiveDecimal(value: string | null | undefined): value is string {
  if (!value) return false;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0;
}

function formatIssuerDisplay(issuerId: string): string {
  if (issuerId === 'robinhood' || issuerId === 'ondo') return issuerName(issuerId);
  return issuerId || 'Issuer';
}

function isStockAsset(asset: Asset): boolean {
  return !isReference(asset) && !EXTRA_TICKERS.has(asset.ticker.toUpperCase());
}

export function selectTapeAssets(assets: Asset[]): Asset[] {
  return assets.filter(isStockAsset);
}

function computeBps(numerator: string, denominator: string): number {
  return new Decimal(numerator)
    .div(denominator)
    .minus(1)
    .mul(10_000)
    .toDecimalPlaces(1, Decimal.ROUND_HALF_UP)
    .toNumber();
}

function listingSpreadBps(listing: BoardListing): number | null {
  if (listing.spreadBps !== null && Number.isFinite(listing.spreadBps)) {
    return listing.spreadBps;
  }
  if (!listing.unavailable && isPositiveDecimal(listing.buyPerShare) && isPositiveDecimal(listing.sellPerShare)) {
    return computeBps(listing.buyPerShare, listing.sellPerShare);
  }
  return null;
}

function classifyStatus(bestBuyPerShare: string | null, bestBuyVsRefBps: number | null, rowError: string | null): AfterHoursStatus {
  if (rowError || !bestBuyPerShare || bestBuyVsRefBps === null || !Number.isFinite(bestBuyVsRefBps)) {
    return 'unavailable';
  }
  if (bestBuyVsRefBps <= -1) return 'discount';
  if (bestBuyVsRefBps < 15) return 'near';
  return 'premium';
}

function buildRow(
  ticker: string,
  name: string,
  declaredListings: number,
  row: BoardRow | undefined,
  effectiveNow: number,
  boardError: boolean,
): AfterHoursTapeRow {
  const refStatus = referenceStatus(row?.reference, row?.listings ?? [], effectiveNow, boardError);
  const reference = row?.reference ?? null;
  const hasUsableReference =
    refStatus === null &&
    reference !== null &&
    isPositiveDecimal(reference.mid);

  const referenceMid = hasUsableReference ? reference.mid : null;
  const referenceAgeSec =
    reference && Number.isFinite(reference.staleSeconds) && reference.staleSeconds >= 0
      ? reference.staleSeconds
      : null;
  const referenceSource = reference?.source ?? null;
  const referenceGeneratedAt = reference?.generatedAt ?? null;
  const rowError = row?.error ?? null;

  const listings = row && !rowError ? row.listings : [];
  const totalIssuerCount = Math.max(declaredListings, listings.length);

  const liveBuys = listings.filter((listing): listing is BoardListing & { buyPerShare: string } =>
    !listing.unavailable && isPositiveDecimal(listing.buyPerShare));

  let bestBuyListing: BoardListing | null = null;
  let bestBuyDec: Decimal | null = null;

  for (const listing of liveBuys) {
    const px = new Decimal(listing.buyPerShare);
    if (!bestBuyDec || px.lt(bestBuyDec)) {
      bestBuyDec = px;
      bestBuyListing = listing;
    } else if (px.eq(bestBuyDec) && bestBuyListing) {
      if (listing.issuer === 'robinhood' && bestBuyListing.issuer !== 'robinhood') {
        bestBuyListing = listing;
      } else if (listing.symbol.localeCompare(bestBuyListing.symbol) < 0 && bestBuyListing.issuer === listing.issuer) {
        bestBuyListing = listing;
      }
    }
  }

  let bestSellPerShare: string | null = null;
  let bestSellDec: Decimal | null = null;
  for (const listing of listings) {
    if (!isPositiveDecimal(listing.sellPerShare)) continue;
    const px = new Decimal(listing.sellPerShare);
    if (!bestSellDec || px.gt(bestSellDec)) {
      bestSellDec = px;
      bestSellPerShare = listing.sellPerShare;
    }
  }

  let tightestSpreadBps: number | null = null;
  for (const listing of listings) {
    const spread = listingSpreadBps(listing);
    if (spread === null) continue;
    if (tightestSpreadBps === null || spread < tightestSpreadBps) {
      tightestSpreadBps = spread;
    }
  }

  const bestBuyPerShare = bestBuyListing?.buyPerShare ?? null;
  let bestBuyVsRefBps: number | null = null;
  if (bestBuyListing && bestBuyPerShare && referenceMid) {
    if (bestBuyListing.buyVsRefBps !== null && Number.isFinite(bestBuyListing.buyVsRefBps)) {
      bestBuyVsRefBps = bestBuyListing.buyVsRefBps;
    } else {
      bestBuyVsRefBps = computeBps(bestBuyPerShare, referenceMid);
    }
  }

  // Keep every eligible listing. Equal prices stay in board order, including
  // multiple listings from the same issuer. The last difference is the Tape gap.
  const gapQuotes = liveBuys.length >= 2 && bestBuyPerShare ? liveBuys
    .sort((a, b) => new Decimal(a.buyPerShare).cmp(b.buyPerShare))
    .map(({ listingId, symbol, issuer, buyPerShare }) => ({
      listingId, symbol, issuer: formatIssuerDisplay(issuer), price: buyPerShare,
      bps: computeBps(buyPerShare, bestBuyPerShare),
      lowest: new Decimal(buyPerShare).eq(bestBuyPerShare),
    })) : [];
  const gapBps = gapQuotes.at(-1)?.bps ?? null;
  let savingsPer1k: number | null = null;
  if (gapBps !== null) {
    savingsPer1k = new Decimal(gapBps)
      .div(10_000)
      .mul(1000)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      .toNumber();
  }

  const status = classifyStatus(bestBuyPerShare, bestBuyVsRefBps, rowError);

  return {
    ticker,
    name,
    referenceMid,
    referenceAgeSec,
    referenceSource,
    referenceGeneratedAt,
    referenceStatus: refStatus,
    bestBuyPerShare,
    bestIssuer: bestBuyListing?.issuer ?? null,
    bestIssuerName: bestBuyListing ? formatIssuerDisplay(bestBuyListing.issuer) : null,
    bestSymbol: bestBuyListing?.symbol ?? null,
    bestBuyVsRefBps,
    bestSellPerShare,
    tightestSpreadBps,
    gapBps,
    gapQuotes,
    savingsPer1k,
    liveIssuerCount: liveBuys.length,
    totalIssuerCount,
    status,
    error: rowError,
  };
}

/**
 * Build the ranked 24/7 after-hours & weekend live tape model from Kerb's board snapshot and asset catalog.
 */
export function buildAfterHoursTape(
  board: Board | null,
  assets: Asset[],
  options?: BuildAfterHoursTapeOptions,
): AfterHoursTape {
  const boardAsOfMs = board && Number.isFinite(Date.parse(board.asOf)) ? Date.parse(board.asOf) : Date.now();
  const effectiveNow = options?.now ?? boardAsOfMs;
  const boardError = !!options?.boardError;

  const stockAssets = selectTapeAssets(assets);
  const seen = new Set<string>();
  const rows: AfterHoursTapeRow[] = [];

  for (const asset of stockAssets) {
    const key = asset.ticker.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(buildRow(asset.ticker, asset.name, asset.listings.length, boardRow(board, asset.ticker), effectiveNow, boardError));
  }

  for (const row of board?.rows ?? []) {
    const key = row.ticker.toUpperCase();
    if (seen.has(key) || EXTRA_TICKERS.has(key)) continue;
    seen.add(key);
    rows.push(buildRow(row.ticker, row.name, row.listings.length, row, effectiveNow, boardError));
  }

  return summarizeTape(rows);
}

// Apply the inclusive cutoff to the displayed gap, after ranking and search.
export function filterTapeGap<T extends Pick<AfterHoursTapeRow, 'gapBps'>>(rows: T[], minimum: number) {
  if (!minimum) return rows;
  return rows.filter(({ gapBps }) => gapBps !== null && Number.isFinite(gapBps) && gapBps >= minimum);
}

// Search the already ranked rows, leaving the Tape summaries and filter counts intact.
export function searchTape<T extends Pick<AfterHoursTapeRow, 'ticker' | 'name'>>(rows: T[], search: string) {
  const list = tickerList(search, rows);
  if (list) return rows.filter(row => list.matched.has(row.ticker));
  const term = search.trim().replace(/^\$\s*/, '').toUpperCase();
  if (!term || /^[,;，；\s]+$/.test(term)) return rows;
  return rows.filter(row => row.ticker.toUpperCase().includes(term) || row.name.toUpperCase().includes(term));
}

export function savedTape(rows: AfterHoursTapeRow[], watch: readonly string[]) {
  const saved = new Set(watch);
  return summarizeTape(rows.filter(row => saved.has(row.ticker)));
}

function summarizeTape(rows: AfterHoursTapeRow[]): AfterHoursTape {
  let biggestDiscount: AfterHoursTapeRow | null = null;
  let widestGap: AfterHoursTapeRow | null = null;
  let tightestSpread: AfterHoursTapeRow | null = null;
  let activeCount = 0;
  let discountCount = 0;
  let gapCount = 0;

  for (const row of rows) {
    if (row.bestBuyPerShare !== null && !row.error) activeCount++;
    if (row.status === 'discount') discountCount++;
    if (row.gapBps !== null) gapCount++;

    if (row.bestBuyVsRefBps !== null) {
      if (
        !biggestDiscount ||
        biggestDiscount.bestBuyVsRefBps === null ||
        row.bestBuyVsRefBps < biggestDiscount.bestBuyVsRefBps ||
        (row.bestBuyVsRefBps === biggestDiscount.bestBuyVsRefBps && row.ticker.localeCompare(biggestDiscount.ticker) < 0)
      ) {
        biggestDiscount = row;
      }
    }

    if (row.gapBps !== null) {
      if (
        !widestGap ||
        widestGap.gapBps === null ||
        row.gapBps > widestGap.gapBps ||
        (row.gapBps === widestGap.gapBps && row.ticker.localeCompare(widestGap.ticker) < 0)
      ) {
        widestGap = row;
      }
    }

    if (row.tightestSpreadBps !== null) {
      if (
        !tightestSpread ||
        tightestSpread.tightestSpreadBps === null ||
        row.tightestSpreadBps < tightestSpread.tightestSpreadBps ||
        (row.tightestSpreadBps === tightestSpread.tightestSpreadBps && row.ticker.localeCompare(tightestSpread.ticker) < 0)
      ) {
        tightestSpread = row;
      }
    }
  }

  return {
    rows,
    biggestDiscount,
    widestGap,
    tightestSpread,
    activeCount,
    totalCount: rows.length,
    discountCount,
    gapCount,
  };
}

/**
 * Filter and rank tape rows for the active tab ('all', 'discounts', 'gaps', 'tightest').
 */
export function filterAndSortTape(rows: AfterHoursTapeRow[], filter: AfterHoursFilter): AfterHoursTapeRow[] {
  if (filter === 'discounts') {
    return rows
      .filter((row) => row.status === 'discount' && row.bestBuyVsRefBps !== null)
      .sort((a, b) => (a.bestBuyVsRefBps! - b.bestBuyVsRefBps!) || a.ticker.localeCompare(b.ticker));
  }

  if (filter === 'gaps') {
    return rows
      .filter((row) => row.gapBps !== null)
      .sort((a, b) => (b.gapBps! - a.gapBps!) || a.ticker.localeCompare(b.ticker));
  }

  if (filter === 'tightest') {
    return rows
      .filter((row) => row.tightestSpreadBps !== null)
      .sort((a, b) => (a.tightestSpreadBps! - b.tightestSpreadBps!) || a.ticker.localeCompare(b.ticker));
  }

  // Default ('all'): live on-chain markets first, ranked by best vs Wall Street bps (discounts at top).
  return [...rows].sort((a, b) => {
    const aLive = a.bestBuyPerShare !== null && !a.error ? 0 : 1;
    const bLive = b.bestBuyPerShare !== null && !b.error ? 0 : 1;
    if (aLive !== bLive) return aLive - bLive;

    const aHasBps = a.bestBuyVsRefBps !== null ? 0 : 1;
    const bHasBps = b.bestBuyVsRefBps !== null ? 0 : 1;
    if (aHasBps !== bHasBps) return aHasBps - bHasBps;

    if (a.bestBuyVsRefBps !== null && b.bestBuyVsRefBps !== null && a.bestBuyVsRefBps !== b.bestBuyVsRefBps) {
      return a.bestBuyVsRefBps - b.bestBuyVsRefBps;
    }

    const aGap = a.gapBps ?? -1;
    const bGap = b.gapBps ?? -1;
    if (aGap !== bGap) return bGap - aGap;

    return a.ticker.localeCompare(b.ticker);
  });
}

/**
 * Compute centered diverging bar geometry (0..50% of track width from center axis).
 */
export function vsRefBarGeometry(bps: number | null, maxBps = 100): {
  direction: 'discount' | 'premium' | 'zero';
  widthPct: number;
} {
  if (bps === null || !Number.isFinite(bps) || Math.abs(bps) < 0.05) {
    return { direction: 'zero', widthPct: 0 };
  }
  const scaled = Math.min(1, Math.abs(bps) / maxBps);
  const widthPct = Math.round(Math.max(4, scaled * 50) * 10) / 10;
  return {
    direction: bps < 0 ? 'discount' : 'premium',
    widthPct,
  };
}

export function formatShareUsd(value: string | null): string {
  if (!isPositiveDecimal(value)) return '—';
  const n = new Decimal(value);
  const rounded = n.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  return '$' + decimal(rounded.toFixed(2));
}

export function formatSignedBps(bps: number | null): string {
  if (bps === null || !Number.isFinite(bps)) return '—';
  const rounded = Math.round(bps * 10) / 10;
  const safe = Object.is(rounded, -0) ? 0 : rounded;
  const sign = safe > 0 ? '+' : '';
  return `${sign}${safe.toFixed(1)} bps`;
}

export function formatUsdSavings(usd: number | null): string {
  if (usd === null || !Number.isFinite(usd) || usd <= 0) return '$0.00';
  return `$${usd.toFixed(2)}`;
}

import { localize } from '../locale';
import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import {
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Layers,
  Link2,
  Plus,
  RefreshCw,
  Scale,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { ApiConfig, Asset, Board } from '../../../src/client';
import { AssetLogo, IssuerLogo } from '../components/AssetLogo';
import { issuerName, relativeAge } from './presentation';
import {
  BASKET_BUDGET_PRESETS,
  BASKET_MAX_AMOUNT,
  BASKET_MAX_LEGS,
  BASKET_MAX_NAME_LENGTH,
  BASKET_MAX_WEIGHT,
  BASKET_MIN_AMOUNT,
  BASKET_MIN_WEIGHT,
  BASKET_PRESETS,
  basketPath,
  clearBasketQueue,
  createBasketQueue,
  equalizeLegs,
  formatAmountParam,
  getBasketPreset,
  parseBasketQuery,
  presetToDraft,
  readBasketQueue,
  routeBasket,
  sanitizeBasketAmount,
  sanitizeBasketName,
  saveBasketQueue,
  syncQueueIndexForUrl,
  type BasketDraft,
  type BasketPresetId,
  type BasketQueue,
} from './basketsModel';
import './baskets.css';

export type BasketsProps = {
  assets: Asset[];
  board: Board | null;
  boardLoading?: boolean;
  boardError?: string;
  refreshBoard?: () => void;
  boardRefreshing?: boolean;
  config?: ApiConfig | null;
  url?: string;
  onNavigate?: (href: string) => void;
};

export type BasketQueueBarProps = {
  url?: string;
  queue?: BasketQueue | null;
  onNavigate?: (href: string) => void;
  onExit?: () => void;
};

const usdFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const wholeUsdFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

const priceFormatter = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function formatUsd(value: number): string {
  return usdFormatter.format(value);
}

function formatBudgetHeadline(value: number): string {
  return Number.isInteger(value) ? wholeUsdFormatter.format(value) : usdFormatter.format(value);
}

function formatShares(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '—';
  if (value < 0.0001) return '<0.0001';
  const decimals = value >= 100 ? 2 : value >= 1 ? 4 : 5;
  return value.toFixed(decimals).replace(/\.?0+$/, '');
}

async function copyText(value: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Fall back to temporary textarea below.
  }
  if (typeof document === 'undefined') return false;
  const area = document.createElement('textarea');
  area.value = value;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    document.body.removeChild(area);
  }
  return ok;
}

function initialSearch(url?: string): string {
  if (url !== undefined) return url;
  if (typeof window !== 'undefined') return window.location.search;
  return '';
}

export function Baskets({
  assets,
  board,
  boardLoading = false,
  boardError = '',
  refreshBoard,
  boardRefreshing = false,
  config,
  url,
  onNavigate,
}: BasketsProps) {
  const tradeableAssets = useMemo(
    () => assets.filter((asset) => asset.listings.length > 0),
    [assets],
  );
  const tradeableTickers = useMemo(
    () => tradeableAssets.map((asset) => asset.ticker),
    [tradeableAssets],
  );

  const [draft, setDraft] = useState<BasketDraft>(() =>
    parseBasketQuery(initialSearch(url), tradeableTickers),
  );
  const [amountInput, setAmountInput] = useState<string>(() => formatAmountParam(draft.amount));
  const [amountHint, setAmountHint] = useState('');
  const [weightInputs, setWeightInputs] = useState<Record<string, string>>({});
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastParsedUrl = useRef<string | undefined>(url);

  useEffect(() => {
    if (url === undefined || url === lastParsedUrl.current) return;
    lastParsedUrl.current = url;
    const next = parseBasketQuery(url, tradeableTickers);
    setDraft(next);
    setAmountInput(formatAmountParam(next.amount));
    setAmountHint('');
    setWeightInputs({});
  }, [url, tradeableTickers]);

  useEffect(() => {
    return () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (window.location.pathname !== '/dashboard/baskets') return;
    const nextPath = basketPath(draft);
    if (window.location.pathname + window.location.search === nextPath) return;
    try {
      window.history.replaceState(null, '', nextPath);
    } catch {
      // Ignore history restrictions in sandboxed environments.
    }
  }, [draft]);

  const routed = useMemo(
    () => routeBasket(draft, tradeableAssets, board, { maxTradeUsd: config?.maxTradeUsd }),
    [draft, tradeableAssets, board, config?.maxTradeUsd],
  );

  const activePreset = draft.preset ? getBasketPreset(draft.preset) : undefined;
  const availableToAdd = useMemo(() => {
    const existing = new Set(draft.legs.map((leg) => leg.ticker.toUpperCase()));
    return tradeableAssets.filter((asset) => !existing.has(asset.ticker.toUpperCase()));
  }, [tradeableAssets, draft.legs]);

  function selectPreset(id: BasketPresetId) {
    const next = presetToDraft(id, draft.amount, tradeableTickers);
    setDraft(next);
    setWeightInputs({});
  }

  function enterCustomMode() {
    setDraft((current) => ({
      ...current,
      preset: null,
      name: current.preset ? 'Custom Basket' : current.name,
    }));
  }

  function setBudget(value: number) {
    const clean = sanitizeBasketAmount(value);
    setDraft((current) => ({ ...current, amount: clean }));
    setAmountInput(formatAmountParam(clean));
    setAmountHint('');
  }

  function handleAmountChange(raw: string) {
    setAmountInput(raw);
    const trimmed = raw.trim();
    if (!trimmed) {
      setAmountHint(`Enter between $${BASKET_MIN_AMOUNT} and $${BASKET_MAX_AMOUNT.toLocaleString('en-US')}.`);
      return;
    }
    if (!/^\d+(?:\.\d{0,2})?$/.test(trimmed)) {
      setAmountHint('Enter a numeric USD budget.');
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < BASKET_MIN_AMOUNT || parsed > BASKET_MAX_AMOUNT) {
      setAmountHint(
        `Budget must be between $${BASKET_MIN_AMOUNT} and $${BASKET_MAX_AMOUNT.toLocaleString('en-US')}.`,
      );
      return;
    }
    setAmountHint('');
    setDraft((current) => ({ ...current, amount: Math.round(parsed * 100) / 100 }));
  }

  function handleAmountBlur() {
    const clean = sanitizeBasketAmount(amountInput, draft.amount);
    setDraft((current) => ({ ...current, amount: clean }));
    setAmountInput(formatAmountParam(clean));
    setAmountHint('');
  }

  function handleWeightChange(ticker: string, raw: string) {
    setWeightInputs((current) => ({ ...current, [ticker]: raw }));
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return;
    const parsed = Number(trimmed);
    if (!Number.isInteger(parsed) || parsed < BASKET_MIN_WEIGHT) return;
    const weight = Math.min(BASKET_MAX_WEIGHT, parsed);
    setDraft((current) => ({
      ...current,
      preset: null,
      name: current.preset ? `${current.name} (Custom)` : current.name,
      legs: current.legs.map((leg) =>
        leg.ticker === ticker ? { ...leg, weight } : leg,
      ),
    }));
  }

  function handleWeightBlur(ticker: string) {
    setWeightInputs((current) => {
      if (!(ticker in current)) return current;
      const next = { ...current };
      delete next[ticker];
      return next;
    });
  }

  function handleAddTicker(ticker: string) {
    if (!ticker || draft.legs.length >= BASKET_MAX_LEGS) return;
    const upper = ticker.toUpperCase();
    setDraft((current) => {
      if (current.legs.some((leg) => leg.ticker === upper)) return current;
      const suggestedWeight = Math.max(
        BASKET_MIN_WEIGHT,
        Math.min(BASKET_MAX_WEIGHT, Math.round(100 / (current.legs.length + 1))),
      );
      return {
        ...current,
        preset: null,
        name: current.preset ? `${current.name} (Custom)` : current.name,
        legs: [...current.legs, { ticker: upper, weight: suggestedWeight }],
      };
    });
  }

  function handleRemoveTicker(ticker: string) {
    if (draft.legs.length <= 1) return;
    setDraft((current) => ({
      ...current,
      preset: null,
      name: current.preset ? `${current.name} (Custom)` : current.name,
      legs: current.legs.filter((leg) => leg.ticker !== ticker),
    }));
  }

  function handleEqualize() {
    setWeightInputs({});
    setDraft((current) => ({
      ...current,
      legs: equalizeLegs(current.legs.map((leg) => leg.ticker)),
    }));
  }

  async function handleCopyShareLink() {
    const path = basketPath(draft);
    const fullUrl =
      typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null'
        ? `${window.location.origin}${path}`
        : path;
    if (await copyText(fullUrl)) {
      setCopied(true);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 1800);
    }
  }

  function handleLaunchReview(
    href: string,
    startTicker: string,
    event?: MouseEvent<HTMLAnchorElement>,
  ) {
    const queue = createBasketQueue(routed, startTicker);
    if (queue) {
      saveBasketQueue(queue);
    }
    if (onNavigate) {
      event?.preventDefault();
      onNavigate(href);
    }
  }

  const issuersSummary =
    routed.issuersUsed.length > 0
      ? routed.issuersUsed.map(issuerName).join(' & ')
      : boardLoading && !board
        ? 'Checking live issuers…'
        : 'No live buy routes';

  const savingsDisplay =
    routed.comparedCount === 0
      ? '—'
      : routed.totalSavingsUsd > 0 && routed.totalSavingsUsd < 0.01
        ? '<$0.01'
        : formatUsd(routed.totalSavingsUsd);

  const skippedCount = routed.legs.length - routed.routedCount;
  const maxTradeLimit = config?.maxTradeUsd;

  return (
    <section className="desk-baskets" aria-label={localize("Stock Baskets")}>
      <header className="basket-hero">
        <div className="basket-hero-copy">
          <h2>{localize("Stock Baskets")}</h2>
          <p>{localize("Split one budget across multiple stocks — every leg auto-routes to the cheapest live issuer.")}</p>
        </div>
        <button
          type="button"
          className="basket-share-btn"
          data-copied={copied ? 'true' : 'false'}
          onClick={() => void handleCopyShareLink()}
          aria-label={copied ? localize("Basket link copied") : localize("Copy share link")}
        >
          {copied ? <Check size={16} aria-hidden="true" /> : <Link2 size={16} aria-hidden="true" />}
          <span>{copied ? 'Copied ✓' : localize("Copy share link")}</span>
          <span className="sr-only" aria-live="polite">
            {copied ? localize("Share link copied to clipboard") : ''}
          </span>
        </button>
      </header>

      <div className="basket-controls">
        <div className="basket-control-row">
          <div className="basket-presets" role="group" aria-label={localize("Basket presets")}>
            {BASKET_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="basket-preset-pill"
                aria-pressed={draft.preset === preset.id}
                onClick={() => selectPreset(preset.id)}
              >
                {preset.name}
              </button>
            ))}
            <button
              type="button"
              className="basket-preset-pill"
              aria-pressed={draft.preset === null}
              onClick={enterCustomMode}
            >
              {localize("Custom")}
            </button>
          </div>

          {draft.preset === null ? (
            <div className="basket-custom-name">
              <label htmlFor="basket-name-input">{localize("Name")}</label>
              <input
                id="basket-name-input"
                type="text"
                maxLength={BASKET_MAX_NAME_LENGTH}
                value={draft.name}
                placeholder={localize("Custom Basket")}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, name: event.target.value }))
                }
                onBlur={() =>
                  setDraft((current) => ({
                    ...current,
                    name: sanitizeBasketName(current.name, 'Custom Basket'),
                  }))
                }
              />
            </div>
          ) : (
            activePreset && <span className="basket-preset-tagline">{activePreset.tagline}</span>
          )}
        </div>

        <div className="basket-budget-bar">
          <div className="basket-budget-label">
            <span>{localize("Total budget (USDG)")}</span>
            <small>
              {amountHint ? (
                <span className="field-error" role="alert">{amountHint}</span>
              ) : (
                `Split proportionally across ${routed.legs.length} ${routed.legs.length === 1 ? 'stock' : 'stocks'}`
              )}
            </small>
          </div>

          <div className="basket-budget-inputs">
            <div className="basket-budget-pills" role="group" aria-label={localize("Budget presets")}>
              {BASKET_BUDGET_PRESETS.map((presetAmount) => (
                <button
                  key={presetAmount}
                  type="button"
                  aria-pressed={draft.amount === presetAmount}
                  onClick={() => setBudget(presetAmount)}
                >
                  {wholeUsdFormatter.format(presetAmount)}
                </button>
              ))}
            </div>

            <label className="basket-amount-field" aria-label={localize("Custom budget in USD")}>
              <span aria-hidden="true">$</span>
              <input
                type="text"
                inputMode="decimal"
                autoComplete="off"
                value={amountInput}
                onChange={(event) => handleAmountChange(event.target.value)}
                onBlur={handleAmountBlur}
              />
            </label>
          </div>
        </div>
      </div>

      {boardError && (
        <div className="basket-board-status" role="status">
          <span>{boardError}</span>
          {refreshBoard && (
            <button type="button" onClick={refreshBoard} disabled={boardRefreshing}>
              <RefreshCw size={14} aria-hidden="true" />
              {boardRefreshing ? localize("Refreshing…") : localize("Refresh prices")}
            </button>
          )}
        </div>
      )}

      <div className="basket-summary-grid" aria-label={localize("Basket summary")}>
        <div className="basket-stat-card">
          <span className="basket-stat-label">{localize("Total Budget")}</span>
          <strong className="basket-stat-value">{formatBudgetHeadline(routed.totalBudget)}</strong>
          <span className="basket-stat-sub">
            {routed.legs.length} {routed.legs.length === 1 ? localize("stock") : localize("stocks")} ·{' '}
            {routed.isEqualWeighted ? localize("Equal weight") : localize("Custom weights")}
          </span>
        </div>

        <div className="basket-stat-card">
          <span className="basket-stat-label">{localize("Active Routed Legs")}</span>
          <strong className="basket-stat-value">
            {boardLoading && !board ? (
              <span className="price-placeholder" aria-label={localize("Loading routed legs")} />
            ) : (
              `${routed.routedCount} / ${routed.legs.length}`
            )}
          </strong>
          <span className="basket-stat-sub">{issuersSummary}</span>
        </div>

        <div
          className="basket-stat-card"
          data-accent={routed.totalSavingsUsd > 0 ? 'jade' : undefined}
        >
          <span className="basket-stat-label">{localize("Est. Savings vs Costliest Issuer")}</span>
          <strong className="basket-stat-value">
            <span>{savingsDisplay}</span>
            {routed.weightedSavingsBps > 0 && (
              <span className="basket-bps-pill">+{routed.weightedSavingsBps} {localize("bps")}</span>
            )}
          </strong>
          <span className="basket-stat-sub">
            {routed.comparedCount > 0
              ? `${routed.comparedCount} multi-issuer ${routed.comparedCount === 1 ? 'leg' : 'legs'} compared`
              : routed.routedCount > 0
                ? localize("Single-issuer legs only")
                : localize("Waiting for live board")}
          </span>
        </div>
      </div>

      <div className="basket-action-bar">
        <div className="basket-action-copy">
          {routed.firstReviewHref && routed.firstRoutedTicker ? (
            <>
              <strong>
                {localize("Ready to review")} {routed.routedCount} {routed.routedCount === 1 ? localize("leg") : localize("legs")} {localize("in sequence")}
              </strong>
              <p>
                {skippedCount > 0
                  ? `${skippedCount} ${skippedCount === 1 ? 'leg has' : 'legs have'} no live buy quote right now and will be skipped.`
                  : localize("Opens Compare on leg 1 with the cheapest live issuer pre-selected. Step through each leg at your own pace.")}
              </p>
              {routed.hasLimitWarning && maxTradeLimit && (
                <p className="basket-action-warning">
                  {localize("One or more legs exceed the")} {wholeUsdFormatter.format(maxTradeLimit)} {localize("single-trade limit or sit below $1.")}
                </p>
              )}
            </>
          ) : boardLoading && !board ? (
            <>
              <strong>{localize("Fetching live issuer quotes…")}</strong>
              <p>{localize("Checking Robinhood Chain buy prices across supported issuers.")}</p>
            </>
          ) : (
            <>
              <strong>{localize("Live basket routing unavailable")}</strong>
              <p>{localize("No legs currently have an active live buy quote. Refresh prices or inspect an individual ticker in Compare.")}</p>
            </>
          )}
        </div>

        {routed.firstReviewHref && routed.firstRoutedTicker ? (
          <a
            href={routed.firstReviewHref}
            className="basket-start-cta"
            onClick={(event) =>
              handleLaunchReview(routed.firstReviewHref!, routed.firstRoutedTicker!, event)
            }
          >
            <span>{localize("Start Basket Review (1/")}{routed.routedCount})</span>
            <ArrowRight size={17} aria-hidden="true" />
          </a>
        ) : (
          <button
            type="button"
            className="basket-start-cta"
            disabled={boardLoading || !refreshBoard || boardRefreshing}
            onClick={() => refreshBoard?.()}
          >
            {boardLoading && !board
              ? localize("Loading live prices…")
              : refreshBoard
                ? boardRefreshing
                  ? localize("Refreshing prices…")
                  : localize("Refresh live prices")
                : localize("Live quotes unavailable")}
          </button>
        )}
      </div>

      <div className="basket-table-section">
        <div className="basket-table-toolbar">
          <div className="basket-table-heading">
            <h3>{localize("Legs & Auto-Routing")}</h3>
            <span className="basket-leg-count">
              {routed.legs.length} / {BASKET_MAX_LEGS} {localize("legs")}
            </span>
            {routed.totalWeight !== 100 && !routed.isEqualWeighted && (
              <span className="basket-weight-note">
                {localize("Normalized from")} {routed.totalWeight} {localize("weight pts")}
              </span>
            )}
          </div>

          <div className="basket-table-actions">
            <div className="basket-add-select">
              <select
                aria-label={localize("Add stock to basket")}
                value=""
                disabled={draft.legs.length >= BASKET_MAX_LEGS || availableToAdd.length === 0}
                onChange={(event) => handleAddTicker(event.target.value)}
              >
                <option value="">
                  {draft.legs.length >= BASKET_MAX_LEGS
                    ? localize("Max 12 legs reached")
                    : availableToAdd.length === 0
                      ? localize("All stocks added")
                      : localize("Add stock…")}
                </option>
                {availableToAdd.map((asset) => (
                  <option key={asset.ticker} value={asset.ticker}>
                    {asset.ticker} — {asset.name}
                  </option>
                ))}
              </select>
              <Plus size={15} className="basket-add-icon" aria-hidden="true" />
            </div>

            <button
              type="button"
              className="basket-equalize-btn"
              onClick={handleEqualize}
              disabled={routed.legs.length <= 1}
            >
              <Scale size={15} aria-hidden="true" />
              <span>{localize("Equalize")}</span>
            </button>
          </div>
        </div>

        <div className="basket-table" role="region" aria-label={localize("Basket legs")}>
          <div className="basket-table-head" aria-hidden="true">
            <span>{localize("Stock")}</span>
            <span>{localize("Weight")}</span>
            <span>{localize("USD share")}</span>
            <span>{localize("Best live issuer")}</span>
            <span>{localize("Spread saved")}</span>
            <span>{localize("Action")}</span>
          </div>

          {routed.legs.map((leg) => {
            const bestName = leg.best ? issuerName(leg.best.issuer) : null;
            const worstName = leg.worst ? issuerName(leg.worst.issuer) : null;
            const showEffective =
              routed.totalWeight !== 100 || Math.abs(leg.weightPct - leg.weight) >= 0.05;

            return (
              <div className="basket-row" key={leg.ticker}>
                <div className="basket-asset-cell">
                  <AssetLogo ticker={leg.ticker} />
                  <div className="basket-asset-meta">
                    <strong>
                      <span>{leg.ticker}</span>
                      {leg.exceedsMaxTradeUsd && (
                        <span className="basket-limit-tag">{localize("Above limit")}</span>
                      )}
                      {leg.belowMinTradeUsd && (
                        <span className="basket-limit-tag">{localize("Under $1")}</span>
                      )}
                    </strong>
                    <small title={leg.name}>{leg.name}</small>
                  </div>
                </div>

                <div className="basket-weight-cell">
                  <label className="basket-weight-input">
                    <span className="sr-only">{localize("Weight for")} {leg.ticker}</span>
                    <input
                      type="number"
                      min={BASKET_MIN_WEIGHT}
                      max={BASKET_MAX_WEIGHT}
                      step={1}
                      value={weightInputs[leg.ticker] ?? String(leg.weight)}
                      onChange={(event) => handleWeightChange(leg.ticker, event.target.value)}
                      onBlur={() => handleWeightBlur(leg.ticker)}
                    />
                    <span aria-hidden="true">%</span>
                  </label>
                  {showEffective && (
                    <span className="basket-effective-pct">
                      {leg.weightPct.toFixed(1)}{localize("% share")}
                    </span>
                  )}
                </div>

                <div className="basket-usd-cell">{formatUsd(leg.usdAmount)}</div>

                <div className="basket-issuer-cell">
                  {leg.best && bestName ? (
                    <>
                      <IssuerLogo issuer={bestName} />
                      <div className="basket-issuer-meta">
                        <div className="basket-issuer-top">
                          <strong>{bestName}</strong>
                          {leg.issuerCount >= 2 ? (
                            <span className="basket-cheapest-tag">{localize("Cheapest")}</span>
                          ) : (
                            <span className="basket-single-tag">{localize("Single issuer")}</span>
                          )}
                        </div>
                        <span className="basket-issuer-price">
                          ${priceFormatter.format(leg.best.buyPrice)} {localize("/ sh · ≈")}{' '}
                          {formatShares(leg.estimatedShares ?? 0)} {localize("sh")}
                        </span>
                      </div>
                    </>
                  ) : boardLoading && !board ? (
                    <span className="price-placeholder" aria-label={localize("Loading live issuer price")} />
                  ) : (
                    <span className="basket-unavailable">
                      {leg.unavailableReason ? `Unavailable · ${leg.unavailableReason}` : localize("No live buy quote")}
                    </span>
                  )}
                </div>

                <div className="basket-savings-cell">
                  {leg.best && leg.worst && worstName ? (
                    leg.savingsBps > 0 ? (
                      <>
                        <span className="basket-savings-positive">
                          +{leg.savingsUsd < 0.01 ? '<$0.01' : formatUsd(leg.savingsUsd)} ({leg.savingsBps} {localize("bps)")}
                        </span>
                        <span className="basket-savings-sub">
                          {localize("vs")} {worstName} (${priceFormatter.format(leg.worst.buyPrice)})
                        </span>
                      </>
                    ) : (
                      <>
                        <span className="basket-savings-muted">{localize("Tied")}</span>
                        <span className="basket-savings-sub">{localize("vs")} {worstName}</span>
                      </>
                    )
                  ) : (
                    <span className="basket-savings-muted">—</span>
                  )}
                </div>

                <div className="basket-row-actions">
                  {leg.reviewHref ? (
                    <a
                      href={leg.reviewHref}
                      className="basket-review-link"
                      aria-label={`Review ${leg.ticker} via ${bestName}`}
                      onClick={(event) => handleLaunchReview(leg.reviewHref!, leg.ticker, event)}
                    >
                      {localize("Review")}
                    </a>
                  ) : (
                    <a
                      href={leg.compareHref}
                      className="basket-review-link"
                      data-muted="true"
                      aria-label={`Compare ${leg.ticker}`}
                      onClick={(event) => {
                        if (onNavigate) {
                          event.preventDefault();
                          onNavigate(leg.compareHref);
                        }
                      }}
                    >
                      {localize("Compare")}
                    </a>
                  )}
                  <button
                    type="button"
                    className="basket-remove-btn"
                    aria-label={`Remove ${leg.ticker} from basket`}
                    disabled={draft.legs.length <= 1}
                    onClick={() => handleRemoveTicker(leg.ticker)}
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <footer className="basket-foot-note">
        <span>
          <ShieldCheck size={16} aria-hidden="true" />
          {localize("Non-custodial: each stock is reviewed and signed individually in your own wallet.")}
        </span>
        {board?.asOf && <span>{localize("Live board snapshot ·")} {relativeAge(board.asOf)}</span>}
      </footer>
    </section>
  );
}

export function BasketQueueBar({
  url,
  queue: controlledQueue,
  onNavigate,
  onExit,
}: BasketQueueBarProps) {
  const [storedQueue, setStoredQueue] = useState<BasketQueue | null>(() =>
    controlledQueue !== undefined ? controlledQueue : readBasketQueue(),
  );

  const activeQueue = controlledQueue !== undefined ? controlledQueue : storedQueue;

  const syncedIndex = useMemo(
    () => (activeQueue ? syncQueueIndexForUrl(activeQueue, url) : 0),
    [activeQueue, url],
  );

  useEffect(() => {
    if (controlledQueue !== undefined) return;
    const current = readBasketQueue();
    if (!current) {
      setStoredQueue(null);
      return;
    }
    const nextIdx = syncQueueIndexForUrl(current, url);
    const updated = nextIdx !== current.activeIndex ? { ...current, activeIndex: nextIdx } : current;
    if (nextIdx !== current.activeIndex) {
      saveBasketQueue(updated);
    }
    setStoredQueue(updated);
  }, [controlledQueue, url]);

  if (!activeQueue || activeQueue.items.length === 0) return null;

  const index = Math.max(0, Math.min(activeQueue.items.length - 1, syncedIndex));
  const total = activeQueue.items.length;
  const currentItem = activeQueue.items[index];
  const prevItem = index > 0 ? activeQueue.items[index - 1] : null;
  const nextItem = index + 1 < total ? activeQueue.items[index + 1] : null;
  const progressPct = Math.round(((index + 1) / total) * 100);

  function stepTo(targetIndex: number, href: string, event: MouseEvent<HTMLAnchorElement>) {
    const updated: BasketQueue = { ...activeQueue!, activeIndex: targetIndex };
    saveBasketQueue(updated);
    if (controlledQueue === undefined) {
      setStoredQueue(updated);
    }
    if (onNavigate) {
      event.preventDefault();
      onNavigate(href);
    }
  }

  function handleExit() {
    clearBasketQueue();
    if (controlledQueue === undefined) {
      setStoredQueue(null);
    }
    onExit?.();
  }

  return (
    <div className="basket-queue-bar" role="region" aria-label={localize("Active basket review queue")}>
      <div className="basket-queue-progress" aria-hidden="true">
        <span style={{ width: `${progressPct}%` }} />
      </div>

      <div className="basket-queue-info">
        <span className="basket-queue-step">
          <Layers size={14} aria-hidden="true" />
          {localize("Step")} {index + 1} {localize("of")} {total}
        </span>
        <span className="basket-queue-sep" aria-hidden="true">·</span>
        <a
          href={activeQueue.returnHref}
          className="basket-queue-name"
          onClick={(event) => {
            if (onNavigate) {
              event.preventDefault();
              onNavigate(activeQueue.returnHref);
            }
          }}
        >
          {activeQueue.basketName}
        </a>
        <span className="basket-queue-sep" aria-hidden="true">·</span>
        <span className="basket-queue-next">
          {nextItem ? (
            <>
              {localize("Next:")} <strong>{nextItem.ticker}</strong> ({formatUsd(nextItem.usdAmount)})
            </>
          ) : (
            <>
              {localize("Final leg:")} <strong>{currentItem.ticker}</strong> ({formatUsd(currentItem.usdAmount)})
            </>
          )}
        </span>
      </div>

      <div className="basket-queue-controls">
        {prevItem ? (
          <a
            href={prevItem.reviewHref}
            className="basket-queue-btn"
            onClick={(event) => stepTo(index - 1, prevItem.reviewHref, event)}
          >
            <ChevronLeft size={15} aria-hidden="true" />
            <span>{localize("Previous")}</span>
          </a>
        ) : (
          <button type="button" className="basket-queue-btn" disabled>
            <ChevronLeft size={15} aria-hidden="true" />
            <span>{localize("Previous")}</span>
          </button>
        )}

        {nextItem ? (
          <a
            href={nextItem.reviewHref}
            className="basket-queue-btn"
            data-primary="true"
            onClick={(event) => stepTo(index + 1, nextItem.reviewHref, event)}
          >
            <span>{localize("Next leg")}</span>
            <ChevronRight size={15} aria-hidden="true" />
          </a>
        ) : (
          <a
            href={activeQueue.returnHref}
            className="basket-queue-btn"
            data-primary="true"
            onClick={(event) => {
              handleExit();
              if (onNavigate) {
                event.preventDefault();
                onNavigate(activeQueue.returnHref);
              }
            }}
          >
            <span>{localize("Finish basket")}</span>
          </a>
        )}

        <button
          type="button"
          className="basket-queue-exit"
          onClick={handleExit}
          aria-label={localize("Exit queue")}
        >
          <X size={14} aria-hidden="true" />
          <span>{localize("Exit queue")}</span>
        </button>
      </div>
    </div>
  );
}

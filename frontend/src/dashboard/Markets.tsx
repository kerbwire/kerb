import { localize } from '../locale';
import { useEffect, useRef, useState } from 'react';
import { ChevronDown, LockKeyhole, RefreshCw, Search, ShieldCheck, Star } from 'lucide-react';
import { createKerbClient, type Asset, type Eligibility, type Markets, type Offer } from '../../../src/client';
import { cleanSymbol, extraAssets, offerKey, quoteCurrency, resolveMarket } from '../../../src/markets/model';
import { OfferLine, shortValue } from './OfferLine';
import { AssetLogo } from '../components/AssetLogo';
import { Dialog } from '../components/ui/dialog';
import { decimal } from '../live';
import { compactDecimal } from './presentation';
import { isReference } from './references';

const client = createKerbClient();
export const allAssets = (stocks: Asset[]): Asset[] => [
  ...stocks,
  ...extraAssets.map(({ ticker, name }) => ({ ticker, name, isin: '', listings: [] })),
];
export function matchesAsset(asset: Asset, term: string) {
  const key = cleanSymbol(term);
  return (
    !key ||
    (asset.ticker + ' ' + asset.name).toUpperCase().includes(key) ||
    (isReference(asset) ? asset.isin === key : resolveMarket(key, [asset.ticker]) === asset.ticker)
  );
}

export function useOtherMarkets(
  ticker: string,
  side: Markets['side'],
  amount: string,
  refresh: number,
  enabled: boolean,
) {
  const key = [ticker, side, amount, refresh].join('/');
  const [state, setState] = useState<{ key: string; data: Markets | null }>();
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      client
        .markets({ ticker, side, amount }, controller.signal)
        .then((data) => {
          if (!controller.signal.aborted) setState({ key, data });
        })
        .catch(() => {
          if (!controller.signal.aborted) setState({ key, data: null });
        });
    }, 350);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [key, enabled, ticker, side, amount]);
  const current = enabled && state?.key === key ? state : null;
  const previous =
    enabled && state?.data?.ticker === ticker && state.data.side === side && state.data.amount === amount
      ? state.data
      : undefined;
  return {
    data: current ? current.data : previous,
    loading: enabled && !current,
    failed: !!current && !current.data,
  };
}

type ControlsProps = {
  asset: Asset;
  assets: Asset[];
  watch: string[];
  onStar: (t: string) => void;
  onPick: (t: string) => void;
  side: Markets['side'];
  onSide: (side: Markets['side']) => void;
  amount: string;
  onAmount: (v: string) => void;
  unit: string;
  loading: boolean;
  refresh: () => void;
  error: string;
  reference?: string;
  priceStatus?: 'Stale' | 'Halted' | 'Unavailable' | null;
};

export function CompareControls(p: ControlsProps) {
  const [open, setOpen] = useState(false),
    [search, setSearch] = useState(''),
    [category, setCategory] = useState('All');
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    requestAnimationFrame(() => trigger.current?.focus());
  };
  const choose = (t: string) => {
    close();
    p.onPick(t);
  };
  const rows = p.assets.filter(
    (a) =>
      matchesAsset(a, search) &&
      (category === 'All' ||
        (category === 'Saved'
          ? p.watch.includes(a.ticker)
          : category === (extraAssets.find((x) => x.ticker === a.ticker)?.category ?? 'Stocks'))),
  );
  const saved = p.watch.includes(p.asset.ticker);
  const [editing, setEditing] = useState(false);
  const amount = !editing && /^\d+(\.\d+)?$/.test(p.amount) ? decimal(p.amount) : p.amount;
  const buy = p.side === 'buy';
  return (
    <>
      <div className="deal-start">
        <div className="desk-segments" role="group" aria-label={localize("Direction")}>
          {(['buy', 'sell'] as const).map(s => <button key={s} aria-pressed={p.side === s}
            onClick={() => { if (s !== p.side) p.onSide(s); }}>{s === 'buy' ? localize("Buy") : localize("Sell")}</button>)}
        </div>
        <button className="deal-refresh" aria-label={localize("Refresh quotes")} title={localize("Refresh quotes")}
          disabled={p.loading} onClick={p.refresh}>
          <RefreshCw aria-hidden="true" size={17}/><span>{localize("Refresh quotes")}</span>
        </button>
      </div>
      <div className="deal-input">
        <div className="deal-source" data-selling={!buy}>
          <label className="deal-amount" data-size={amount.length > 10 ? 'long' : amount.length > 6 ? 'medium' : 'short'}>
            {buy && '$'}
            <input autoComplete="off" inputMode="decimal" maxLength={32} aria-label={localize("Comparison amount")} aria-invalid={!!p.error}
              aria-describedby={p.error ? 'amount-error' : 'deal-unit'}
              placeholder="0" value={amount} onFocus={() => setEditing(true)} onBlur={() => setEditing(false)}
              onChange={e => p.onAmount(e.target.value.replace(/,/g, ''))} />
            <span id="deal-unit">{buy ? localize("Amount in USD") : 'Amount in ' + (p.unit === 'share' ? 'shares' : p.unit)}</span>
          </label>
          <span className="deal-link" data-buy={buy}>{buy ? localize("in") : p.unit === 'share' ? localize("shares") : p.unit === 'vault share' ? localize("units") : p.unit}</span>
          <div className="deal-picker">
            <button className="deal-instrument" ref={trigger} aria-haspopup="dialog"
              aria-label={p.asset.ticker + ' ' + p.asset.name} data-length={p.asset.ticker.length > 5 ? 'long' : 'short'}
              onClick={() => { setSearch(''); setCategory('All'); setOpen(true); }}>
              <AssetLogo ticker={p.asset.ticker} /><span>{p.asset.ticker}</span><ChevronDown size={20}/>
            </button>
            {!p.priceStatus && p.reference && <span title={'$' + p.reference}>${shortValue(p.reference,2,2)} {localize("reference")}</span>}
          </div>
        </div>
        {p.error ? <p id="amount-error" className="field-error" role="alert">{p.error}</p> :
          p.priceStatus ? <p className="deal-hint" role="status">{localize("Reference price")} {p.priceStatus.toLowerCase()}.</p> :
          <p className="deal-hint">{localize("Each offer uses the full amount.")}</p>}
      </div>
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!value) close();
        }}
        title={localize("Choose an asset")}
        description={localize("Search by name, ticker or token symbol.")}
      >
        <div className="market-chooser">
          <button className="picker-save" aria-pressed={saved} onClick={() => p.onStar(p.asset.ticker)}>
            <Star size={16} fill={saved ? 'currentColor' : 'none'}/>
            {saved ? 'Remove ' + p.asset.ticker + ' from watchlist' : 'Save ' + p.asset.ticker + ' to watchlist'}
          </button>
          <label>
            <Search size={17} />
            <input
              aria-label={localize("Search tickers")}
              placeholder={localize("NVDA, gold, USDY…")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && rows.length) choose((rows.find(a => a.ticker.toUpperCase() === cleanSymbol(search)) ?? rows[0]).ticker);
              }}
            />
          </label>
          <div className="direction">
            {['All', 'Stocks', 'Gold', 'Credit', 'Saved'].map((c) => (
              <button key={c} aria-pressed={category === c} onClick={() => setCategory(c)}>
                {c}
              </button>
            ))}
          </div>
          <div className="instrument-list">
            {rows.map((a) => (
              <button key={a.ticker} onClick={() => choose(a.ticker)}>
                <AssetLogo ticker={a.ticker} />
                <b>{a.ticker}</b>
                <span>{isReference(a) ? localize("Reference only ·") : ''}{a.name}</span>
              </button>
            ))}
            {!rows.length && <p>{category === 'Saved' ? localize("No matching saved assets.") : localize("No matching assets.")}</p>}
          </div>
        </div>
      </Dialog>
    </>
  );
}

export function OtherRows({
  data,
  loading,
  failed,
  active,
  pick,
  cost,
  now,
}: {
  data?: Markets | null;
  loading: boolean;
  failed: boolean;
  active: string;
  pick: (id: string) => void;
  cost: boolean;
  now: number;
}) {
  if (loading && !data)
    return (
      <p className="quote-pending" role="status">
        {localize("Checking other markets…")}
      </p>
    );
  if (failed)
    return (
      <p className="quote-pending" role="status">
        {localize("Other markets unavailable. Try refreshing.")}
      </p>
    );
  if (!data) return null;
  return (
    <div className="quote-bars other-rows">
      {data.offers.map((o) => {
        const r = o.result;
        const id = offerKey(o);
        const currency = quoteCurrency(o);
        const stale = r && !(Date.parse(r.expiresAt) > now);
        const value = r && (cost ? r.price : r.output);
        return (
          <button
            key={id}
            disabled={!r || !!stale}
            className={active === id ? 'selected' : ''}
            aria-pressed={active === id}
            onClick={() => pick(id)}
          >
            <OfferLine issuer={o.issuer} symbol={o.symbol} network={o.network} currency={currency}
              unit={data.unit} price={r?.price ?? null} output={r?.output ?? null} networkUsd={r?.gasUsd ?? null}
              cost={cost} active={active === id} expired={!!stale}
              exact={value ? decimal(value) + ' ' + (cost ? 'USD / ' + data.unit : data.side === 'sell' ? currency : data.unit) : undefined}/>
          </button>
        );
      })}
    </div>
  );
}

export function OtherDetails({
  offer,
  unit,
  now,
  buy,
}: {
  offer: Offer;
  unit: string;
  now: number;
  buy: boolean;
}) {
  const r = offer.result;
  if (!r || !(Date.parse(r.expiresAt) > now)) return <p className="quote-status">{localize("Refresh for a current estimate.")}</p>;
  return (
    <>
      <div className="receive-box">
        <span>
          {buy ? localize("Estimated output") : localize("You sell")} <small>{offer.network}</small>
        </span>
        <strong className="estimated-output">
          {compactDecimal(decimal(r.tokens), 8)} <small>{offer.symbol}</small>
        </strong>
        <p>
          {buy
            ? unit === 'share'
              ? compactDecimal(decimal(r.output), 8) + ' shares of exposure'
              : offer.issuer
            : 'Estimated proceeds · ' + compactDecimal(decimal(r.output)) + ' ' + quoteCurrency(offer)}
        </p>
      </div>
      <div className="dashboard-disclosure market-disclosure">
        <dl className="quote-details">
          <div>
            <dt>{localize("Source")}</dt>
            <dd>{offer.source}</dd>
          </div>
          <div>
            <dt>{localize("Quote time")}</dt>
            <dd>{new Date(r.observedAt).toLocaleTimeString()}</dd>
          </div>
          <div>
            <dt>{localize("Price per")} {unit}</dt>
            <dd>{decimal(r.price)} {quoteCurrency(offer)}</dd>
          </div>
          <div>
            <dt>{localize("Network fee")}</dt>
            <dd>{r.gasUsd === null ? localize("Unavailable") : decimal(r.gasUsd) + ' USD'}</dd>
          </div>
          {unit === 'share' && (
            <div>
              <dt>{localize("Shares per token")}</dt>
              <dd>{r.multiplier}</dd>
            </div>
          )}
          <div>
            <dt>{localize("Exact output")}</dt>
            <dd>
              {r.output} {buy ? unit : quoteCurrency(offer)}
            </dd>
          </div>
          <div>
            <dt>{localize("Exact token units")}</dt>
            <dd>{r.tokens}</dd>
          </div>
          <div>
            <dt>{localize("Token address")}</dt>
            <dd>{offer.address}</dd>
          </div>
        </dl>
        <p>{localize("Venue fees are included. Network costs are separate. No funds move between chains.")}</p>
      </div>
    </>
  );
}

const examples = [
  ['Permitted region', 'A supported route can proceed to wallet review after the required checks.'],
  ['Excluded region', 'The regional restriction blocks trade preparation.'],
  ['Unknown location', 'No trusted location is available, so trading stays locked.'],
  ['Different network', 'The price is visible. Kerb cannot move your funds to another network.'],
  ['Missing declaration', 'The wallet owner must sign the eligibility declaration first.'],
];
export function Access({
  eligibility: e,
  external,
  error,
  trade,
}: {
  eligibility: Eligibility | null;
  external: boolean;
  error: string;
  trade: boolean;
}) {
  const [example, setExample] = useState('');
  const label = external
    ? 'Compare only'
    : e?.regionExcluded
      ? 'Region restricted'
      : !trade
        ? 'Trading is off'
        : e?.canTrade
          ? 'Region check passed'
          : 'Trading locked';
  return (
    <div className="access-card">
      <details>
        <summary>
          {!external && trade && e?.canTrade ? <ShieldCheck size={15} /> : <LockKeyhole size={14} />} {label}
        </summary>
        <p>
          {!trade
            ? localize("This dashboard is view only. Trading is disabled.")
            : external
              ? localize("Only Robinhood Chain supports wallet review. Other networks are for comparison.")
              : error ||
              (!e
                ? 'Checking access…'
                : e.regionExcluded
                  ? 'This region is excluded.'
                  : !e.regionKnown
                    ? 'Your location could not be verified. Trading stays locked.'
                    : e.paused
                      ? 'An operator has paused trading.'
                      : !e.legalSignOffCoversRegion
                        ? 'This region has no active trading approval.'
                        : e.canTrade
                          ? 'Your declaration and route will be checked again before signing.'
                          : 'Wallet or trading checks are incomplete.')}
        </p>
        {!external && e?.regionKnown && <p>{localize("Network region ·")} {e.country}</p>}
        <label>
          {localize("Test a scenario")}
          <select
            aria-label={localize("Test a scenario")}
            value={example}
            onChange={(event) => setExample(event.target.value)}
          >
            <option value="">{localize("Choose an example")}</option>
            {examples.map(([name], i) => (
              <option key={name} value={i}>
                {name}
              </option>
            ))}
          </select>
        </label>
        {example !== '' && (
          <p role="status">{localize("Example only.")} {examples[Number(example)][1]} {localize("Your access is unchanged.")}</p>
        )}
      </details>
    </div>
  );
}

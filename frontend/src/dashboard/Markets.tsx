import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, LockKeyhole, RefreshCw, Search, ShieldCheck, Star } from 'lucide-react';
import { createKerbClient, type Asset, type Eligibility, type Markets, type Offer } from '../../../src/client';
import { cleanSymbol, extraAssets, resolveMarket } from '../../../src/markets/model';
import { AssetLogo, IssuerLogo } from '../components/AssetLogo';
import { Dialog } from '../components/ui/dialog';
import { decimal } from '../live';
import { Decimal } from '../../../src/normalize/units';
import { compactDecimal } from './presentation';

export function concise(value: string) {
  const n = new Decimal(value);
  const rounded = n.toSignificantDigits(6, Decimal.ROUND_HALF_UP);
  return (n.eq(rounded) ? '' : '≈') + decimal(rounded.toFixed());
}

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
    resolveMarket(key, [asset.ticker]) === asset.ticker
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
  return (
    <>
      <div className="market-controls">
        <div className="asset-choice">
          <button
            className="instrument"
            ref={trigger}
            aria-haspopup="dialog"
            onClick={() => {
              setSearch('');
              setCategory('All');
              setOpen(true);
            }}
          >
            <AssetLogo ticker={p.asset.ticker} />
            <span>
              {p.asset.ticker}
              <small>{p.asset.name}</small>
            </span>
            <ChevronDown size={16} />
          </button>
          <button
            className="pin-market"
            aria-label="Save to watchlist"
            aria-pressed={saved}
            onClick={() => p.onStar(p.asset.ticker)}
          >
            <Star size={16} fill={saved ? 'currentColor' : 'none'} />
          </button>
        </div>
        <div className="direction">
          {(['buy', 'sell'] as const).map((s) => (
            <button
              key={s}
              aria-pressed={s === p.side}
              onClick={() => {
                if (s !== p.side) p.onSide(s);
              }}
            >
              {s === 'buy' ? 'Buy' : 'Sell'}
            </button>
          ))}
        </div>
        <label className="market-amount">
          <span>{p.side === 'buy' ? 'Spend' : 'Sell'}</span>
          <input
            inputMode="decimal"
            maxLength={32}
            aria-label="Comparison amount"
            aria-invalid={!!p.error}
            aria-describedby={p.error ? 'amount-error' : undefined}
            placeholder="0"
            value={p.amount}
            onChange={(e) => p.onAmount(e.target.value.replace(/,/g, ''))}
          />
          <strong>{p.side === 'buy' ? 'USD' : p.unit}</strong>
        </label>
        <button
          className="market-refresh"
          aria-label="Refresh quotes"
          title="Refresh quotes"
          disabled={p.loading}
          onClick={p.refresh}
        >
          <RefreshCw size={16} />
        </button>
      </div>
      {p.error && (
        <p id="amount-error" className="field-error" role="alert">
          {p.error}
        </p>
      )}
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!value) close();
        }}
        title="Choose an asset"
        description="Search by name, ticker or token symbol."
      >
        <div className="market-chooser">
          <label>
            <Search size={17} />
            <input
              aria-label="Search tickers"
              placeholder="NVDA, gold, USDY…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && rows.length) choose(rows[0].ticker);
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
                <span>{a.name}</span>
                <ChevronRight size={15} />
              </button>
            ))}
            {!rows.length && <p>{category === 'Saved' ? 'No matching saved assets.' : 'No matching assets.'}</p>}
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
        Checking other markets…
      </p>
    );
  if (failed)
    return (
      <p className="quote-pending" role="status">
        Other markets unavailable. Try refreshing.
      </p>
    );
  if (!data) return null;
  return (
    <div className="quote-bars other-rows">
      {data.offers.map((o) => {
        const r = o.result;
        const stale = r && Date.parse(r.expiresAt) <= now;
        const value = r && (cost ? r.price : r.output);
        return (
          <button
            key={o.address}
            disabled={!r}
            className={active === o.address ? 'selected' : ''}
            aria-pressed={active === o.address}
            onClick={() => pick(o.address)}
          >
            <span className="quote-bar-label">
              <IssuerLogo issuer={o.issuer} />
              <span>
                {o.issuer} · {o.symbol}
                <small>{o.network} · USDC</small>
              </span>
              <strong title={value ?? undefined}>
                {!value ? (
                  'Unavailable'
                ) : stale ? (
                  'Expired'
                ) : (
                  <>
                    {concise(value)}{' '}
                    <span>
                      {cost
                        ? 'USD / ' + data.unit
                        : data.side === 'sell'
                          ? 'USDC'
                          : data.unit === 'share'
                            ? 'shares'
                            : data.unit}
                    </span>
                  </>
                )}
              </strong>
            </span>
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
  if (!r || Date.parse(r.expiresAt) <= now) return <p className="quote-status">Refresh for a current estimate.</p>;
  return (
    <>
      <div className="receive-box">
        <span>
          {buy ? 'Estimated output' : 'You sell'} <small>{offer.network}</small>
        </span>
        <strong className="estimated-output">
          {compactDecimal(decimal(r.tokens), 8)} <small>{offer.symbol}</small>
        </strong>
        <p>
          {buy
            ? unit === 'share'
              ? compactDecimal(decimal(r.output), 8) + ' shares of exposure'
              : offer.issuer
            : 'Estimated proceeds · ' + compactDecimal(decimal(r.output)) + ' USDC'}
        </p>
      </div>
      <details className="dashboard-disclosure market-disclosure">
        <summary>Price and fees</summary>
        <dl className="quote-details">
          <div>
            <dt>Source</dt>
            <dd>{offer.source}</dd>
          </div>
          <div>
            <dt>Quote time</dt>
            <dd>{new Date(r.observedAt).toLocaleTimeString()}</dd>
          </div>
          <div>
            <dt>Price per {unit}</dt>
            <dd>{decimal(r.price)} USDC</dd>
          </div>
          <div>
            <dt>Network fee</dt>
            <dd>{r.gasUsd === null ? 'Unavailable' : decimal(r.gasUsd) + ' USD'}</dd>
          </div>
          {unit === 'share' && (
            <div>
              <dt>Shares per token</dt>
              <dd>{r.multiplier}</dd>
            </div>
          )}
          <div>
            <dt>Exact output</dt>
            <dd>
              {r.output} {buy ? unit : 'USDC'}
            </dd>
          </div>
          <div>
            <dt>Exact token units</dt>
            <dd>{r.tokens}</dd>
          </div>
          <div>
            <dt>Token address</dt>
            <dd>{offer.address}</dd>
          </div>
        </dl>
        <p>Venue fees are included. Network costs are separate. No funds move between chains.</p>
      </details>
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
          <ChevronDown size={14} />
        </summary>
        <p>
          {external
            ? 'Only Robinhood Chain supports wallet review. Other networks are for comparison.'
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
                        : !trade
                          ? 'This workspace is in information mode.'
                          : e.canTrade
                            ? 'Your declaration and route will be checked again before signing.'
                            : 'Wallet or trading checks are incomplete.')}
        </p>
        {!external && e?.regionKnown && <p>Network region · {e.country}</p>}
        <label>
          Test a scenario
          <select
            aria-label="Test a scenario"
            value={example}
            onChange={(event) => setExample(event.target.value)}
          >
            <option value="">Choose an example</option>
            {examples.map(([name], i) => (
              <option key={name} value={i}>
                {name}
              </option>
            ))}
          </select>
        </label>
        {example !== '' && (
          <p role="status">Example only. {examples[Number(example)][1]} Your access is unchanged.</p>
        )}
      </details>
    </div>
  );
}

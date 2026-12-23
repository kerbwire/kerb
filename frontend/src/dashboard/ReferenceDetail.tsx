import { localize } from '../locale';
import { useMemo } from 'react';
import { RefreshCw } from 'lucide-react';
import type { Asset } from '../../../src/client';
import { AssetLogo } from '../components/AssetLogo';
import { SaveAsset, type DirectoryProps } from './DirectoryControls';
import { useReferencePrices, type ReferencePrice } from './references';
import './reference-detail.css';

const usd = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 6,
});
const utc = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
});

type SnapshotProps = {
  ticker: string;
  price: ReferencePrice | null | undefined;
  refresh: () => void;
  pending: boolean;
};

function ReferenceSnapshot({ ticker, price, refresh, pending }: SnapshotProps) {
  // A snapshot for a previous selection must never appear under the next ticker.
  const match = price?.ticker === ticker ? price : null;
  const time = match ? Date.parse(match.generatedAt) : NaN;
  const snapshot = match && Number.isFinite(time) &&
    [match.bid, match.mid, match.ask].every(v => Number.isFinite(Number(v)) && Number(v) > 0) &&
    Number(match.bid) <= Number(match.mid) && Number(match.mid) <= Number(match.ask) ? match : null;
  const loading = price === undefined || pending;
  return <div className="reference-snapshot">
    <div className="reference-tools">
      <div className="reference-state" role="status">
        <span>{localize("Reference only")}</span>
        {match?.halted && <span>{localize("Trading halted")}</span>}
        {match?.stale && <span>{localize("Stale price")}</span>}
      </div>
      <button type="button" className="reference-refresh" onClick={refresh} disabled={loading}
        aria-label={snapshot || loading ? localize("Refresh reference price") : localize("Retry reference price")}>
        <RefreshCw size={16} aria-hidden="true"/>{snapshot || loading ? localize("Refresh") : localize("Retry")}
      </button>
    </div>
    <div aria-live="polite" aria-busy={pending}>
      {snapshot ? <dl className="reference-numbers" aria-label={localize("Reference price per share in USD")}>
        <div><dt>{localize("Mid")}</dt><dd>{usd.format(Number(snapshot.mid))}</dd></div>
        <div><dt>{localize("Bid")}</dt><dd>{usd.format(Number(snapshot.bid))}</dd></div>
        <div><dt>{localize("Ask")}</dt><dd>{usd.format(Number(snapshot.ask))}</dd></div>
      </dl> : <p className="reference-empty">{loading ? localize("Loading price…") : localize("Price unavailable")}</p>}
      <p className="reference-source">
        <span>{localize("Robinhood · USD per share")}</span>
        {snapshot && <time dateTime={snapshot.generatedAt}>{utc.format(time)} UTC</time>}
      </p>
    </div>
  </div>;
}

type Props = Pick<DirectoryProps, 'toggleWatch'> & { asset: Asset; saved: boolean; inWatchlist?: boolean };

export function ReferenceDetail({ asset, saved, toggleWatch, inWatchlist = false }: Props) {
  const { ticker, name } = asset;
  const tickers = useMemo(() => [ticker], [ticker]);
  const { prices, refresh, pending } = useReferencePrices(tickers);
  return <div className="reference-detail">
    {!inWatchlist && <a href="/dashboard" className="reference-back">
      {localize("Back to markets")}
    </a>}
    <div className="reference-heading">
      <AssetLogo ticker={ticker}/>
      <div><h2>{ticker}</h2><p>{name.toUpperCase() === ticker && asset.isin ? 'ISIN ' + asset.isin : name}</p></div>
      {!inWatchlist && <SaveAsset ticker={ticker} saved={saved} toggle={toggleWatch}/>}
    </div>
    <ReferenceSnapshot ticker={ticker} price={prices[ticker]} refresh={refresh} pending={pending}/>
  </div>;
}

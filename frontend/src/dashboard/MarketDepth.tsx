import { localize } from '../locale';
import type { Depth } from '../../../src/client';
import { decimal } from '../live';
import { issuerName, relativeAge } from './presentation';
import './market-depth.css';

const sides = [
  { side: 'sell', label: 'Sell', field: 'sellPerShare' },
  { side: 'buy', label: 'Buy', field: 'buyPerShare' },
] as const;

type Listing = Depth['listings'][number];

function listingLabel(listing: Listing) {
  return `${issuerName(listing.issuer)} · ${listing.symbol}`;
}

function DepthTable({ depth }: { depth: Depth }) {
  return <details className="market-disclosure market-depth-details">
    <summary>{localize("View exact prices and methodology")}</summary>
    <p>{depth.note}</p>
    {depth.listings.length > 0 && <div className="market-table-scroll" role="region" aria-label={localize("Depth price table")} tabIndex={0}>
      <table>
        <thead><tr><th scope="col">{localize("Issuer / token")}</th><th scope="col">{localize("Size (USD)")}</th><th scope="col">{localize("Buy (USD/share)")}</th><th scope="col">{localize("Sell (USD/share)")}</th></tr></thead>
        <tbody>{depth.listings.flatMap(listing => listing.levels.length ? listing.levels.map(level =>
          <tr key={`${listing.listingId}-${level.usd}`}><th scope="row">{listingLabel(listing)}</th><td>{decimal(level.usd)}</td><td>{decimal(level.buyPerShare)}</td><td>{decimal(level.sellPerShare)}</td></tr>
        ) : [<tr key={listing.listingId}><th scope="row">{listingLabel(listing)}</th><td>—</td><td>—</td><td>—</td></tr>])}</tbody>
      </table>
    </div>}
  </details>;
}

export function MarketDepth({ depth }: { depth: Depth | null }) {
  if (!depth) return <div className="market-section market-depth"><h4>{localize("Depth")}</h4><p>{localize("Depth unavailable.")}</p></div>;

  const sizes = depth.sizesUsd;
  let low = Infinity;
  let high = -Infinity;
  const listings = depth.listings.map(listing => {
    const levels = new Map(listing.levels.map(level => [level.usd, level]));
    const series = sides.map(({ field, ...key }) => {
      let hasPrices = false;
      const prices = sizes.map(size => {
        const raw = levels.get(size)?.[field];
        if (raw == null) return null;
        const price = Number(raw);
        if (!Number.isFinite(price)) return null;
        hasPrices = true;
        low = Math.min(low, price);
        high = Math.max(high, price);
        return price;
      });
      return { ...key, prices, hasPrices };
    });
    return { listing, series };
  });
  const showPlots = low <= high;
  const flat = low === high;
  const x = (index: number) => (index + 0.5) / sizes.length * 100;
  const y = (price: number) => flat ? 50 : (high - price) / (high - low) * 100;

  return <div className="market-section market-depth">
    <h4>{localize("Depth")} <small>· {relativeAge(depth.asOf)}</small></h4>
    {showPlots && <div className="market-depth-key">
      <p>{localize("Pool prices at sampled trade sizes · USD/share before fees and gas")}</p>
      <div className="market-depth-legend">{[...sides].reverse().map(({ side, label }) =>
        listings.some(({ series }) => series.some(line => line.side === side && line.hasPrices)) &&
        <span key={side}><i className={`market-depth-mark is-${side}`} aria-hidden="true" />{label}</span>
      )}</div>
    </div>}
    {listings.length ? <div className="market-depth-list">
      {listings.map(({ listing, series }) => <div className="market-depth-listing" key={listing.listingId}>
        <p className="market-depth-name"><strong>{listingLabel(listing)}</strong></p>
        {series.some(line => line.hasPrices) ? <>
          <div className={`market-depth-chart${flat ? ' is-flat' : ''}`} aria-hidden="true">
            <div className="market-depth-range"><span>{decimal(String(high))}</span>{!flat && <span>{decimal(String(low))}</span>}</div>
            <div className="market-depth-plot">
              <svg viewBox="0 0 100 100" preserveAspectRatio="none">
                {series.map(({ side, prices }) => <g key={side} className={`market-depth-line is-${side}`}>
                  {prices.map((price, index) => {
                    const previous = prices[index - 1];
                    return previous != null && price != null ? <line key={sizes[index]} x1={x(index - 1)} x2={x(index)} y1={y(previous)} y2={y(price)} vectorEffect="non-scaling-stroke" /> : null;
                  })}
                </g>)}
              </svg>
              {series.map(({ side, prices }) => prices.map((price, index) => price == null ? null :
                <span key={`${side}-${sizes[index]}`} className={`market-depth-mark is-${side}`} style={{ left: `${x(index)}%`, top: `${y(price)}%` }} />
              ))}
            </div>
            <div className="market-depth-sizes" style={{ gridTemplateColumns: `repeat(${sizes.length}, minmax(0, 1fr))` }}>
              {sizes.map(size => <span key={size}>${decimal(size)}</span>)}
            </div>
          </div>
          {series.map(({ side, label, hasPrices }) => !hasPrices && <p key={side} className="market-depth-status">{label} {localize("prices unavailable.")}</p>)}
        </> : <p className="market-depth-status">{listing.unavailable ? localize("Depth unavailable.") : localize("No price estimates for these trade sizes.")}</p>}
      </div>)}
    </div> : <p>{localize("No depth observations.")}</p>}
    {showPlots && <p className="market-depth-caption">{localize("Same price scale across issuers. Missing estimates are not plotted.")}</p>}
    <DepthTable depth={depth} />
  </div>;
}

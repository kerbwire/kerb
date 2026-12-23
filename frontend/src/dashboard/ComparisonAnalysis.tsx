import { localize } from '../locale';
import { offerKey } from '../../../src/markets/model';
import { OtherRows } from './Markets';
import { groupOffers, NetworkLinks } from './NetworkLinks';
import { useState, type ComponentProps } from 'react';
import { OfferLine } from './OfferLine';
import type { Asset, Quote } from '../../../src/client';
import { Decimal } from '../../../src/normalize/units';
import { decimal } from '../live';
import { QuoteChecks } from './QuoteChecks';
import {
  issuerName,
  quoteRefusalMessage,
  referencePriceLabel,
  relativeAge,
  shareEquivalent,
} from './presentation';

function priceAdvantage(quote: Quote) {
  const best = quote.routes[0];
  if (!best?.allInPricePerShare) return null;
  const other = quote.routes.find((route) => route.issuer !== best.issuer);
  if (!other?.allInPricePerShare) return null;
  const price = new Decimal(best.allInPricePerShare);
  const baseline = new Decimal(other.allInPricePerShare);
  if (price.lte(0) || baseline.lte(0)) return null;
  const buy = quote.side === 'buy';
  const difference = buy ? baseline.minus(price) : price.minus(baseline);
  if (difference.lte(0)) return null;
  const percent = difference.div(baseline).mul(100);
  const label = percent.lt('0.001') ? '<0.001' : percent.toDecimalPlaces(3).toFixed();
  return `${label}% ${buy ? 'lower' : 'higher'} per share than ${issuerName(other.issuer)}, including estimated network costs.`;
}

export function ComparisonAnalysis({
  asset,
  quote,
  reference,
  selectedId,
  onSelect,
  loading,
  error,
  priceLoading = false,
  statusAnnounced = false,
  expired = false,
  other,
  side,
  unit = 'share',
}: {
  asset: Asset;
  quote: Quote | null;
  reference: Quote['reference'];
  selectedId: string;
  onSelect: (id: string) => void;
  loading: boolean;
  error: string;
  priceLoading?: boolean;
  statusAnnounced?: boolean;
  expired?: boolean;
  other?: Omit<ComponentProps<typeof OtherRows>, 'cost'>;
  side?: Quote['side'];
  unit?: string;
}) {
  const [metric, setMetric] = useState<'output' | 'cost'>('output');
  const stocks = unit === 'share';
  const advantage = quote && !expired && !loading && !error ? priceAdvantage(quote) : null;
  const prices = (other?.data?.offers ?? []).flatMap((o) =>
    o.result && Date.parse(o.result.expiresAt) > other!.now ? [new Decimal(o.result.price)] : [],
  );
  if (quote && !expired && !error && !loading) {
    for (const r of quote.routes) prices.push(new Decimal(r.execPricePerShare));
  }
  const wide = prices.length > 1 && Decimal.max(...prices).gt(Decimal.min(...prices).mul('1.03'));
  const cost = metric === 'cost';
  const buy = (side ?? quote?.side) === 'buy';
  const routes = quote?.routes ?? [];
  const offers = groupOffers(other?.failed ? [] : other?.data?.offers ?? []);
  const unavailable = (quote?.refusals ?? []).filter((r,i,all) =>
    !routes.some(route => route.listingId === r.listingId) && all.findIndex(v => v.listingId === r.listingId) === i);
  const selected = [...routes.map(r => r.routeId === selectedId), ...unavailable.map(() => false),
    ...offers.map(o => offerKey(o) === other?.active)];
  const count = selected.length;
  const pending = loading || other?.loading;
  const noPrices = !pending && !!other?.data && !prices.length && !routes.length &&
    offers.every(o => !o.result);
  const missing = 'No current price for ' + asset.ticker + '. Try refreshing in a moment.';
  const showRef = reference && stocks;
  return (
    <section className="desk-analysis" aria-label={localize("Issuer offers")} aria-busy={!!pending}>
      <QuoteChecks wide={wide} refusals={unavailable} selected={routes.find(r => r.routeId === selectedId)}
        current={!expired && !loading && !error} />
      <div className="deal-columns">
        <span>{offers.length ? localize("Network and issuer") : localize("Issuer")}</span>
        <span>{cost ? localize("Network fee") : localize('Price / ') + localize(unit)}</span>
        <div className="desk-segments" role="group" aria-label={localize("Comparison measure")}>
          <button aria-pressed={!cost} onClick={() => setMetric('output')}>
            {buy ? (stocks ? localize('Shares') : unit === 'troy oz' ? 'Oz' : localize('Units')) : 'USD'}
          </button>
          <button aria-pressed={cost} onClick={() => setMetric('cost')}>{localize("Costs")}</button>
        </div>
      </div>
      <div className="deal-offers">
        {count > 0 ? <div className="offer-stack" data-expanded={count > 4}>
          <NetworkLinks native={routes.length + unavailable.length} offers={offers} selected={selected}/>
          {!!quote && !!routes.length && <div className="quote-bars">
            {routes.map(route => {
              const price = new Decimal(route.expectedShares).gt(0)
                ? (buy ? new Decimal(quote.amount) : route.expectedNetUsd ? new Decimal(route.expectedNetUsd) : null)
                    ?.div(route.expectedShares).toSignificantDigits(14).toFixed() ?? null
                : null;
              const output = buy ? route.expectedShares : route.expectedNetUsd;
              const exact = cost ? decimal(price) + ' USD / share' : buy ?
                shareEquivalent(route.expectedShares, asset.ticker) : decimal(output) + ' USDG';
              return <button key={route.routeId} className={selectedId === route.routeId ? 'selected' : ''}
                disabled={expired || !!error} onClick={() => onSelect(route.routeId)} aria-pressed={selectedId === route.routeId}>
                <OfferLine issuer={issuerName(route.issuer)} symbol={route.symbol} network="Robinhood Chain" currency="USDG"
                  unit={unit} price={error ? null : price} output={error ? null : output} networkUsd={route.gas.usd} exact={exact}
                  route={routes.some(r => r !== route && r.listingId === route.listingId) ? route.routeLabel : undefined}
                  cost={cost} active={selectedId === route.routeId} expired={expired}>
                  {!other && advantage && route === routes[0] &&
                    <span className="best-price">{buy ? localize("Lower cost") : localize("Higher return")} · RHC</span>}
                </OfferLine>
              </button>;
            })}
          </div>}
          {!!unavailable.length && <div className="quote-bars">
            {unavailable.map(r => <button disabled key={r.listingId} title={quoteRefusalMessage(r.code)}>
              <OfferLine issuer={issuerName(r.issuer)} symbol={r.symbol} network="Robinhood Chain" currency="USDG"
                unit={unit} price={null} output={null} networkUsd={null} cost={cost} active={false} expired={false}/>
            </button>)}
          </div>}
          {other?.data && offers.length > 0 && <OtherRows {...other} data={{ ...other.data, offers }} cost={cost}/>}
        </div> : <div className="deal-loading" role="status">
          {pending ? localize("Loading live routes…") : noPrices ? missing : !stocks && other?.failed ? localize("Other markets unavailable. Try refreshing.") :
            quote || error || other?.data ? localize("No routes available for this amount.") : localize("Enter an amount to compare quotes.")}
        </div>}
      </div>
      <div className="deal-note">
        {stocks && !statusAnnounced && <span className="sr-only">{showRef ?
          referencePriceLabel(reference.source) + ' · $' + decimal(reference.mid) + ' · ' + relativeAge(reference.generatedAt)
          : priceLoading ? localize("Loading prices…") : localize("Reference price unavailable")}</span>}
        {count > 0 && pending && <p role="status" className="sr-only">{quote ? localize("Refreshing quote…") : localize("Loading live routes…")}</p>}
        {quote && error && !loading && <p role="status">{localize("Refresh failed. Try refreshing the quote.")}</p>}
        {stocks && !quote && error && <p>{localize("No quote for this amount on Robinhood Chain.")}</p>}
        {stocks && !noPrices && !routes.length && !!quote && !!count && <p>{localize("No routes available on Robinhood Chain.")}</p>}
        {other?.failed && !!count && <p role="status">{localize("Other markets unavailable. Try refreshing.")}</p>}
      {noPrices && count > 0 && <p role="status">{missing}</p>}
      {other && prices.length > 0 && (
        <p className="analysis-note">
          {localize("Venue fees included. Network fees are separate.")}
        </p>
      )}
      {!!quote?.routes.length && !other && (
        <p className="analysis-note">
          {advantage
            ? `${issuerName(quote.routes[0].issuer)} is ${advantage}`
            : metric === 'output'
              ? localize("Estimates after fees. Network costs may change.")
              : localize("Includes the Kerb fee and estimated network costs.")}
        </p>
      )}
      {!other && !!quote?.refusals.length && (
        <details className="dashboard-disclosure">
          <summary>{localize("Unavailable options")}</summary>
          {quote.refusals.map((refusal) => (
            <p key={`${refusal.listingId}-${refusal.code}`}>
              {refusal.symbol}: {localize(quoteRefusalMessage(refusal.code))}
            </p>
          ))}
        </details>
      )}
      </div>
    </section>
  );
}

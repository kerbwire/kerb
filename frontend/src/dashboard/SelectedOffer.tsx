import { localize } from '../locale';
import { Info, LockKeyhole, ShieldCheck } from 'lucide-react';
import type { Eligibility, Offer, Quote } from '../../../src/client';
import { quoteCurrency } from '../../../src/markets/model';
import { rawUnits } from '../live';
import { eligibilityMessage, issuerName } from './presentation';
import { networkCost, shortValue } from './OfferLine';

// Presentation only. Dashboard and the server own every trading decision.
type TradeStatus = {
  eligibility: Eligibility | null;
  error: string;
  routingEnabled: boolean;
  external: boolean;
  wallet: boolean;
  unresolved: boolean;
  reviewAllowed: boolean;
  expired: boolean;
  quoting: boolean;
};

function tradingStatus(view: TradeStatus, hasOffer: boolean) {
  const { eligibility: e, error, routingEnabled, wallet } = view;
  if (view.external) return { title: 'Compare only', detail: 'This offer cannot be traded through Kerb.', icon: Info };
  if (error) return { title: 'Eligibility unavailable', detail: error, icon: Info };
  if (!e && routingEnabled) return { title: 'Checking eligibility…', detail: '', icon: Info };
  if (e?.paused) return { title: 'Trading paused', detail: 'The operator has paused trading.', icon: LockKeyhole };
  if (!routingEnabled || !e?.routingEnabled) return { title: 'Trading unavailable', detail: 'You can still compare offers.', icon: LockKeyhole };
  if (!e.canTrade) {
    if (!e.regionKnown && !e.testerMode) return { title: 'Region unknown', detail: 'Your region could not be verified. Trading stays locked.', icon: LockKeyhole };
    const title = e.regionExcluded ? 'Region restricted' : 'Trading locked';
    return { title, detail: eligibilityMessage(e, error, routingEnabled, wallet), icon: LockKeyhole };
  }
  const ready = hasOffer && view.reviewAllowed && wallet && !view.unresolved && !view.expired && !view.quoting;
  const detail = view.unresolved ? 'Check the unresolved request in Receipts before continuing.'
    : view.quoting ? 'Updating the quote…'
    : view.expired ? 'Refresh quotes to review a current offer.'
    : !hasOffer ? 'Choose an available offer on Robinhood Chain.'
    : !wallet ? 'Open Wallet and connect on Robinhood Chain to review the route.'
    : ready ? 'Check the quote, fees and risks before continuing.'
    : 'Check your wallet connection and selected network.';
  return { title: 'Region check passed', detail, icon: ShieldCheck, ready };
}

type Props = {
  trade?: TradeStatus;
  route: Quote['routes'][number] | null;
  offer?: Offer;
  unavailableIssuer?: string;
  side: 'buy' | 'sell';
  expired: boolean;
  unit: string;
  open: boolean;
  onToggle: () => void;
};

export function SelectedOffer({ route, offer, unavailableIssuer, expired, unit, side, open, onToggle, trade }: Props) {
  const buy = side === 'buy';
  const result = offer?.result;
  const name = route ? issuerName(route.issuer) : unavailableIssuer ? issuerName(unavailableIssuer) : offer && offer.issuer + ' · ' + offer.network;
  const token = route ? rawUnits(buy ? route.expectedOutRaw : route.totalInRaw, route.decimals).replaceAll(',', '') : result?.tokens;
  const net = route ? (buy ? route.expectedShares : route.expectedNetUsd) : result?.output;
  const symbol = route?.symbol ?? offer?.symbol;
  const gas = route ? route.gas.usd : result?.gasUsd;
  const unavailable = expired || !name || !token;
  const status = trade && tradingStatus(trade, !!route && !unavailable);
  const region = !trade?.external && !trade?.error && trade?.eligibility?.regionKnown ? trade.eligibility.country : null;
  const review = !!status?.ready;
  return <>
    {status && <div className="offer-access" role="status" aria-atomic="true" data-ready={review}>
      <strong><status.icon aria-hidden="true" size={16}/>{status.title}{region && <span><span className="sr-only">{localize("Network region")} </span>{region}</span>}</strong>
      {status.detail && <p>{status.detail}</p>}
    </div>}
    <div className="picked-offer" data-external={!!offer} data-selling={!buy}>
      <dl>
        <div><dt>{localize("Selected offer")}</dt><dd>{name ?? '—'}</dd></div>
        <div><dt>{buy ? localize("Token amount") : localize("Tokens to sell")}</dt>
          <dd title={unavailable ? undefined : token}>{unavailable ? '—' : shortValue(token, 6) + ' ' + symbol}</dd></div>
        <div><dt>{!buy ? localize("Est. proceeds") : unit === 'share' ? localize("Share equivalent") : 'Output (' + unit + ')'}</dt>
          <dd title={unavailable ? undefined : net ?? undefined}>{unavailable || !net ? '—' : shortValue(net, 5) + (buy ? '' : route ? ' USDG' : offer ? ' ' + quoteCurrency(offer) : '')}</dd></div>
        <div><dt>{localize("Network fee")}</dt><dd title={!unavailable && gas ? '$' + gas : localize("Fee unavailable")}>{unavailable ? '—' : networkCost(gas ?? null)}</dd></div>
      </dl>
      <button type="button" className="desk-cta" onClick={onToggle} aria-controls="desk-quote" aria-expanded={open}>
        {open ? localize("Hide quote details") : review ? localize("Review route and risks") : localize("Quote details and risks")}
      </button>
    </div>
  </>;
}

import type { Offer, Quote } from '../../../src/client';
import { rawUnits } from '../live';
import { issuerName } from './presentation';
import { networkCost, shortValue } from './OfferLine';

type Props = {
  route: Quote['routes'][number] | null;
  offer?: Offer;
  unavailableIssuer?: string;
  side: 'buy' | 'sell';
  expired: boolean;
  unit: string;
  open: boolean;
  onToggle: () => void;
};

export function SelectedOffer({ route, offer, unavailableIssuer, expired, unit, side, open, onToggle }: Props) {
  const buy = side === 'buy';
  const result = offer?.result;
  const name = route ? issuerName(route.issuer) : unavailableIssuer ? issuerName(unavailableIssuer) : offer?.issuer;
  const token = route ? rawUnits(buy ? route.expectedOutRaw : route.totalInRaw, route.decimals).replaceAll(',', '') : result?.tokens;
  const net = route ? (buy ? route.expectedShares : route.expectedNetUsd) : result?.output;
  const symbol = route?.symbol ?? offer?.symbol;
  const gas = route ? route.gas.usd : result?.gasUsd;
  const unavailable = expired || !name || !token;
  return <div className="picked-offer">
    <dl>
      <div><dt>Selected offer</dt><dd>{name ?? '—'}</dd></div>
      <div><dt>{buy ? 'Token amount' : 'Tokens to sell'}</dt>
        <dd title={unavailable ? undefined : token}>{unavailable ? '—' : shortValue(token, 6) + ' ' + symbol}</dd></div>
      <div><dt>{!buy ? 'Est. proceeds' : unit === 'share' ? 'Share equivalent' : 'Output (' + unit + ')'}</dt>
        <dd title={unavailable ? undefined : net ?? undefined}>{unavailable || !net ? '—' : shortValue(net, 5) + (buy ? '' : route ? ' USDG' : ' USDC')}</dd></div>
      <div><dt>Network fee</dt><dd title={!unavailable && gas ? '$' + gas : 'Fee unavailable'}>{unavailable ? '—' : networkCost(gas ?? null)}</dd></div>
    </dl>
    <button className="desk-cta" onClick={onToggle} aria-controls="desk-quote" aria-expanded={open}>
      {open ? 'Hide quote details' : 'Quote details and risks'}
    </button>
  </div>;
}

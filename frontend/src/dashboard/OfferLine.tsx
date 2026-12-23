import { localize } from '../locale';
import { Check } from 'lucide-react';
import type { ReactNode } from 'react';
import { Decimal } from '../../../src/normalize/units';
import { IssuerLogo } from '../components/AssetLogo';
import { decimal } from '../live';

export function shortValue(raw: string | null, digits: number, minDigits = 0) {
  if (!raw) return '—';
  const n = new Decimal(raw);
  // Round the short display only. The quote, route math and exact amounts stay unchanged.
  const rounded = n.toDecimalPlaces(digits, Decimal.ROUND_HALF_UP);
  if (!n.isZero() && rounded.isZero()) return decimal(n.toSignificantDigits(3).toFixed());
  return decimal(rounded.toFixed(Math.max(rounded.decimalPlaces(), minDigits)));
}

export function networkCost(usd: string | null) {
  if (usd === null) return '—';
  if (new Decimal(usd).gt(0) && new Decimal(usd).lt('0.0001')) return '<$0.0001';
  return '$' + shortValue(usd, 4, 2);
}

type LineProps = {
  issuer: string; symbol: string; network: string; currency: string; unit: string;
  price: string | null; output: string | null; networkUsd: string | null; cost: boolean;
  active: boolean; expired: boolean; route?: string; exact?: string; children?: ReactNode;
};
export function OfferLine({ issuer, symbol, network, currency, unit, price, output, networkUsd,
  cost, active, expired, route, exact, children }: LineProps) {
  const perUnit = price ? '$' + shortValue(price, 2, 2) : '—';
  const value = cost ? perUnit : shortValue(output, 5);
  const secondary = cost ? networkCost(networkUsd) : perUnit;
  const status = expired ? 'Expired' : !price || !output ? 'Unavailable' : '';
  return <>
    <span className="offer-name"><IssuerLogo issuer={issuer} />
      <span>
        <strong aria-hidden="true" title={issuer + ' · ' + symbol}>{issuer}</strong><span className="sr-only">{issuer} · {symbol}</span>
        {children}
        <small className="offer-chain">{network} · {currency}</small>
        <small className="offer-token" aria-hidden="true"><span>{symbol} · </span>{currency}</small>
        {route && <small className="offer-path" title={route}>{route}</small>}
      </span>
    </span>
    <span className="offer-numbers">
      {!status && <span className="offer-unit" title={cost ? (networkUsd ? '$' + networkUsd : 'Fee unavailable') : '$' + price}>
        {secondary}<span>{cost ? localize("network fee") : ' / ' + unit}</span>
      </span>}
      <strong data-message={!!status} title={status || exact} aria-label={status || exact}>{localize(status) || value}</strong>
    </span>
    <span className="offer-check" aria-hidden="true">{active && <Check size={14}/>}</span>
  </>;
}

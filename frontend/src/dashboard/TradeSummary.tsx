import { localize } from '../locale';
import type { ReactNode } from 'react';
import { Check } from 'lucide-react';
import { AssetLogo } from '../components/AssetLogo';
import { shareEquivalent } from './presentation';
import './trade-summary.css';

type Props = {
  settled?: boolean;
  ticker: string;
  title: string;
  subtitle: string;
  received: ReactNode;
  paid: ReactNode;
  shares: string | null;
};

export function TradeSummary({ settled, ticker, title, subtitle, received, paid, shares }: Props) {
  return <div className={settled ? 'trade-summary receipt-success' : 'trade-summary'}>
    <div className="trade-summary-heading">
      <span aria-hidden="true"><AssetLogo ticker={ticker} /></span>
      <div>
        <h3>{settled && <Check size={16} aria-hidden="true" />}{title}</h3>
        <small>{subtitle}</small>
      </div>
    </div>
    <dl className="trade-summary-amounts">
      <div><dt>{settled ? localize("Amount received") : 'Estimated to receive'}</dt><dd>{received}</dd></div>
      <div><dt>{settled ? 'Amount paid' : 'You pay'}</dt><dd>{paid}</dd></div>
      {shares !== null && <div><dt>{localize("Share equivalent")}</dt><dd>{shareEquivalent(shares, ticker)}</dd></div>}
    </dl>
  </div>;
}

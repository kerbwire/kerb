import { localize } from '../locale';
import { useEffect, useRef, useState } from 'react';
import { Check, RefreshCw } from 'lucide-react';
import type { QuoteRequest } from '../../../src/client';
import { Decimal } from '../../../src/normalize/units';
import { customer } from '../customer';
import { decimal } from '../live';
import { IssuerLogo } from '../components/AssetLogo';
import { usePinnedComparison } from './PinnedComparison';
import { rankPrices, sampleSizes, sizes, type Sample } from './rankingModel';
import './price-ranking.css';

function fmt(value: Decimal | string, places = 4) {
  const d = new Decimal(value);
  const short = d.toDecimalPlaces(places, Decimal.ROUND_HALF_UP);
  return decimal(short.isZero() && d.gt(0) ? d.toSignificantDigits(3).toFixed() : short.toFixed());
}

type Ranking = ReturnType<typeof rankPrices>;

function leadBy(data: Ranking) {
  const next = data.rows[1];
  if (!data.leader || !next || next.reason) return null;
  const gap = data.leader.price.div(next.price).minus(1).abs().mul(100);
  return gap.lt('0.001') ? '<0.001%' : gap.toFixed(3) + '%';
}

function Breakdown({ data, buy }: { data: Ranking; buy: boolean }) {
  if (!data.rows.length) return <p role="status">{localize("No fresh estimates. Refresh prices to try again.")}</p>;
  const delta = leadBy(data);
  return <>
    <div className="rank-head">
      {data.leader && delta ? <><span>{buy ? localize("Lowest cost") : localize("Highest return")}</span>
        <strong>{data.leader.issuer} · {data.leader.network}</strong>
        <em>{delta} {buy ? localize("lower") : localize("higher")} {localize("than next")}</em></> :
        <span role="status">{data.wide ? localize("Prices differ by over 3%. Check liquidity before comparing.")
          : data.rows.filter(r => !r.reason).length < 2 ? localize("Two quotes with known costs are needed to rank.") : localize("No clear leader")}</span>}
    </div>
    <div className="rank-columns" aria-hidden="true">
      <span>{localize("Issuer and network")}</span><span>{buy ? localize("Shares") : localize("Proceeds")}</span><span>{localize("Gas")}</span>
      <span>{buy ? localize("Cost") : localize("Return")} {localize("/ share")}</span>
    </div>
    <ol>{data.rows.map((r, i) =>
      <li key={r.network + r.issuer + i} data-best={r === data.leader}>
        <span className="rank-issuer"><IssuerLogo issuer={r.issuer}/>
          <span>{r.issuer}<small>{r.network}</small></span></span>
        <span>{fmt(r.output, buy ? 7 : 4)}<span className="rank-mobile"> {buy ? localize("shares") : 'USD'}</span>
          <small>{r.minimum ? 'Min. ' + fmt(r.minimum, buy ? 7 : 4) : localize("No minimum quoted")}</small>
        </span>
        <span>{r.gas === null ? localize("Gas unknown") : '$' + fmt(r.gas, 6)}{r.gas !== null && <span className="rank-mobile"> {localize("gas")}</span>}
          <small>{r.fees == null ? localize("Venue fees included") : '$' + fmt(r.fees, 6) + ' Kerb fee included'}</small>
        </span>
        <span><strong>{r.gas === null ? '—' : '$' + fmt(r.price)}</strong>
          {r.gas !== null && <span className="rank-mobile"> {localize("/ share")}</span>}
          <small>{r.reason || (r.minPrice ? 'At minimum $' + fmt(r.minPrice) : 'Estimate only')}</small>
        </span>
      </li>
    )}</ol>
  </>;
}

export function PriceRanking({ request, current, now }: {
  request: QuoteRequest; current: Sample; now: number;
}) {
  const [samples, setSamples] = useState<Record<string, Sample> | null>(null);
  const [selected, select] = useState(request.amount);
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const buy = request.side === 'buy';
  const currentRank = rankPrices(request, current, now);
  const check = async () => {
    if (controller.current) return;
    const run = new AbortController();
    controller.current = run;
    setBusy(true);
    select(request.amount);
    setSamples({});
    const reuse = current.quote && current.markets && currentRank.rows.length &&
      currentRank.rows.every(r => r.expires - now > 12_000) ? { size: request.amount, sample: current } : undefined;
    try {
      await sampleSizes(customer, request.ticker, run.signal, (size, sample) => {
        if (controller.current === run) setSamples(prev => ({ ...prev, [size]: sample }));
      }, reuse);
    } finally {
      if (!run.signal.aborted) { controller.current = null; setBusy(false); }
    }
  };
  const amounts = [...new Set([request.amount, ...sizes].map(s => new Decimal(s).toFixed()))]
    .sort((a,b) => Number(a) - Number(b));
  const selectedSize = new Decimal(selected).toFixed();
  const rankAt = (size: string) => {
    const sample = samples?.[size];
    const sized = sample && rankPrices({ ...request, amount: size }, sample, now);
    if (new Decimal(request.amount).eq(size) && (!sized?.rows.length || currentRank.rows.length)) return currentRank;
    return sized;
  };
  const active = samples ? rankAt(selectedSize) : currentRank;
  const pin = usePinnedComparison({ ...request, amount: samples ? selectedSize : request.amount }, active, now, busy);
  return <details className="price-ranking" onToggle={e => {
    if (!e.currentTarget.open) {
      controller.current?.abort(); controller.current = null; setBusy(false); setSamples(null);
    }
  }}>
    <summary>{localize("Price ranking")} <span>{active?.leader && localize(buy ? 'Lowest cost' : 'Highest return') + ' · ' +
      active.leader.issuer + ' on ' + active.leader.network}</span></summary>
    <div className="rank-tools">
      <strong>{request.ticker} · {buy ? localize("Buy") : localize("Sell")} {buy && '$'}{decimal(samples ? selectedSize : request.amount)}{!buy && ' shares'}</strong>
      {pin.button}
      {buy && <button type="button" disabled={busy} onClick={check}>
        {samples && <RefreshCw aria-hidden="true" size={14}/>}
        {busy ? localize("Checking sizes…") : samples ? localize("Refresh sizes") : localize("Compare $100, $1,000 and $5,000")}
      </button>}
    </div>
    {samples && <div className="rank-sizes" role="group" aria-label={localize("Inspect a buy size")} aria-busy={busy}>
      {amounts.map(size => {
        const data = rankAt(size);
        const best = data?.leader;
        const chosen = selectedSize === size;
        return <button type="button" key={size} aria-pressed={chosen} disabled={!data} onClick={() => select(size)}>
          <span><strong>${decimal(size)}</strong>{chosen && <Check size={16} aria-hidden="true"/>}</span>
          {best ? <><span><IssuerLogo issuer={best.issuer}/>{best.issuer} · {best.network}</span>
            <small>${fmt(best.price)} {localize("/ share")}</small></> :
            <small>{!data ? localize("Checking…") : data.rows.length ? localize("No clear leader") : localize("Unavailable or expired")}</small>}
        </button>;
      })}
    </div>}
    {pin.error && <p role="alert">{pin.error}</p>}
    {pin.panel ?? (active && <Breakdown data={active} buy={buy}/>)}
    <details className="rank-basis"><summary>{localize("How costs are ranked")}</summary>
      <p>{localize("Estimated")} {buy ? localize("cost") : localize("return")} {localize("per share includes known fees and gas. When available, the minimum shows the effect of slippage. We exclude price warnings and missing gas from the ranking. Stablecoins count as $1. Transfers and approvals may cost extra.")}</p>
    </details>
  </details>;
}

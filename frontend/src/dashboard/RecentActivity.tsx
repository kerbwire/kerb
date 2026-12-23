import { localize } from '../locale';
import { useEffect, useRef, useState } from 'react';
import { Check, CircleCheck, CircleHelp, CircleX, Clock3, Copy, Receipt, SlidersHorizontal, TriangleAlert } from 'lucide-react';
import { customer } from '../customer';
import { verifyReceipt, type ApiConfig, type Asset, type BuildStatusResponse, type SignedReceipt } from '../../../src/client';
import { AssetLogo } from '../components/AssetLogo';
import { Dialog } from '../components/ui/dialog';
import { Filter, SearchBox, utc } from './DirectoryControls';
import { rawUnits, type TrackedBuild } from '../live';
import { compactDecimal, issuerName } from './presentation';
import { settledActivity } from './ReceiptDetails';
import { matchesReconciledReceipt } from './receiptMatch';

const client = customer;
const buildLabels = {
  awaiting_approval: 'Waiting for token approval', awaiting_permit: 'Waiting for wallet authorization',
  ready: 'Ready to send', submitted: 'Submitted', expired: 'Trade request expired',
};

export function tradeStatus(record: BuildStatusResponse, verified: SignedReceipt | null, expectedHash?: string) {
  const body = verified?.body;
  if (verified?.body.status === 'settled') {
    return matchesReconciledReceipt(record, verified, expectedHash) ? 'Trade settled' : 'Settlement needs review';
  }
  const submission = body
    ? record.submissions.find(s => s.id === body.submissionId && s.txHash.toLowerCase() === body.txHash.toLowerCase())
    : record.submissions.find(s => s.status === 'confirmed' || s.status === 'reverted') ?? record.submissions.at(-1);
  // The wallet can return a hash before the server sees it.
  if (expectedHash && !submission && !body) return 'Check saved transaction';
  if (body?.status === 'settled_with_discrepancy' || submission?.reconciliation?.ok === false ||
      (body && (!submission || body.buildId !== record.build.buildId)) ||
      (expectedHash !== undefined && submission && expectedHash.toLowerCase() !== submission.txHash.toLowerCase())) return 'Settlement needs review';
  if (body?.status === 'reverted' || submission?.status === 'reverted') return 'Trade failed on-chain';
  switch (submission?.status) {
    case 'confirmed': return 'Confirmed on-chain';
    case 'replaced': return 'Transaction replaced';
    case 'dropped': return 'Transaction dropped';
    case 'rejected': return 'Transaction not accepted';
    case 'pending': return 'Waiting for confirmation';
    default: return buildLabels[record.build.status];
  }
}

type Props = {
  tracked: TrackedBuild[];
  config: ApiConfig | null;
  assets: Asset[] | null;
  compact: boolean;
  onOpen: (id: string, trigger: HTMLButtonElement) => void;
  latest: BuildStatusResponse | null;
};

export function requestedTrade(build: BuildStatusResponse['build'], config: ApiConfig | null, assets: Asset[] | null) {
  const stock = assets?.find(asset => asset.listings.some(listing => listing.listingId === build.listingId));
  const listing = stock?.listings.find(listing => listing.listingId === build.listingId);
  if (!stock || !listing || !config) return null;
  const buy = build.side === 'buy';
  const input = buy ? config.paymentToken : listing;
  const value = rawUnits(build.totalIn, input.decimals);
  const short = compactDecimal(value, 8);
  return {
    ticker: stock.ticker,
    title: `${buy ? 'Buy' : 'Sell'} ${listing.symbol}`,
    subtitle: `${stock.name} · ${issuerName(listing.issuer)}`,
    amount: `Requested: ${short === '≈0' ? value : short} ${input.symbol}`,
  };
}

type Entry = { value: BuildStatusResponse | null; trusted: SignedReceipt | null; signer?: string | null };
const issueDate = new Intl.DateTimeFormat('en-GB', { month: 'short', day: 'numeric', timeZone: 'UTC' });

function useRecords(items: TrackedBuild[], latest: Props['latest'], config: Props['config']) {
  const signer = config?.receiptSigner;
  const [records, setRecords] = useState<Map<string, Entry>>(new Map());
  const keys = JSON.stringify(items.map(item => item.id));
  useEffect(() => {
    if (config?.mode !== 'trade') return;
    let current = true;
    const ids: string[] = JSON.parse(keys);
    const load = async () => {
      while (current && ids.length) {
        const id = ids.shift()!;
        const previous = records.get(id);
        const newer = latest?.build.buildId === id ? latest : undefined;
        if (previous && (!newer || previous.value === newer) && previous.signer === signer) continue;
        const value = newer ?? previous?.value ?? await client.buildStatus(id).catch(() => null);
        const receipt = value?.receipt;
        const trusted = signer && receipt && await verifyReceipt(receipt,signer).catch(() => false) ? receipt : null;
        if (current) setRecords(map => new Map(map).set(id, { value, trusted, signer }));
      }
    };
    for (let i = 0; i < 3; i++) void load();
    return () => { current = false; };
    // A result should not restart the other requests in this batch.
  }, [keys, latest, signer, config?.mode]);
  return records;
}

function rowInfo(item: TrackedBuild, entry: Entry | undefined, config: Props['config'], assets: Props['assets']) {
  const record = config?.mode === 'data' ? null : entry?.value;
  const trusted = entry?.signer === config?.receiptSigner ? entry?.trusted ?? null : null;
  const status = record && (record.build.buildId !== item.id ? 'Settlement needs review' : tradeStatus(record, trusted, item.txHash));
  const settled = trusted && status === 'Trade settled' && !item.pending ? settledActivity(trusted, config, assets) : null;
  const trade = settled ?? (record && requestedTrade(record.build, config, assets));
  const label = item.pending ? 'Wallet status unknown' : config?.mode === 'data' ? 'Saved on device' : status === 'Trade settled' && !settled ? 'Check receipt' : status ?? (record === null ? 'Status unavailable' : 'Checking status…');
  const group = label === 'Saved on device' ? label : settled ? 'Settled' : /failed|dropped|not accepted|expired/i.test(label) ? 'Failed or expired' :
    /unknown|unavailable|review|check receipt|check saved/i.test(label) ? 'Needs review' : 'In progress';
  const icon = settled ? CircleCheck : item.pending ? CircleHelp : group === 'Needs review' ? TriangleAlert :
    group === 'Saved on device' ? Receipt : group === 'In progress' ? Clock3 : CircleX;
  return { item, trade, label, group, icon, stamp: group === 'Needs review' ? undefined : trusted?.body.issuedAt };
}

function ReferenceCopy({ value, label }: { value: string; label: string }) {
  const [status, setStatus] = useState<'ready'|'copied'|'manual'>('ready');
  useEffect(() => {
    if (status !== 'copied') return;
    const timer = setTimeout(() => setStatus('ready'), 1800);
    return () => clearTimeout(timer);
  }, [status]);
  if (status === 'manual') return <input className="manual-copy" aria-label={label} readOnly value={value}
    autoFocus onFocus={e => e.currentTarget.select()}/>;
  return <button className="ledger-copy" title={value} aria-label={'Copy ' + label + ' ' + value}
    onClick={async () => {
      try { await navigator.clipboard.writeText(value); setStatus('copied'); }
      catch { setStatus('manual'); }
    }}>
    <span aria-live="polite">{status === 'copied' ? localize("Copied") : value.length > 12 ? value.slice(0,4) + '…' + value.slice(-4) : value}</span>
    {status === 'copied' ? <Check size={16}/> : <Copy size={16}/>}
  </button>;
}

type SearchProps = { query: string; onQuery: (id: string) => void; onFind: (trigger: HTMLButtonElement) => void; error: string };
export function Receipts({ search, ...props }: Omit<Props, 'compact'> & { search: SearchProps }) {
  const button = useRef<HTMLButtonElement>(null);
  return <section className="desk-receipts">
    <form className="ledger-find" onSubmit={e => { e.preventDefault(); if (button.current) search.onFind(button.current); }}>
      <SearchBox label="Trade reference" placeholder={props.config?.mode === 'trade' ? localize("Find a trade by reference") : localize("Find a saved reference")} value={search.query} onChange={search.onQuery} />
      <button ref={button} type="submit" className="desk-cta">{localize("Find")}<span> {localize("trade")}</span></button>
    </form>
    {search.error && <p className="field-error" role="alert">{search.error}</p>}
    <RecentActivity {...props} compact={false}/>
  </section>;
}

export function RecentActivity({ tracked, config, assets, compact, onOpen, latest }: Props) {
  const [count, setCount] = useState(10);
  const [approvals, setApprovals] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [status, setStatus] = useState('All statuses');
  const [asset, setAsset] = useState('All assets');
  const eligible = approvals ? tracked.filter(item => item.approvalHash) : tracked;
  const items = eligible.slice(0, compact ? 1 : count);
  const records = useRecords(items, latest, config);
  const rows = items.map(item => rowInfo(item, records.get(item.id), config, assets));
  if (compact) {
    const row = rows[0];
    return row ? <button className="directory-latest" aria-haspopup="dialog" onClick={e => onOpen(row.item.id, e.currentTarget)}>
      {row.trade?.title ?? 'Saved trade'} · {row.label}
    </button> : null;
  }
  const clear = () => { setStatus('All statuses'); setAsset('All assets'); };
  const filtered = rows.filter(r => (status === 'All statuses' || r.group === status) && (asset === 'All assets' || r.trade?.ticker === asset));
  const filters = <>
    <Filter label="Status" value={status} values={['All statuses', ...new Set(rows.map(row => row.group))]} onChange={setStatus}/>
    <Filter label="Asset" value={asset} values={['All assets', ...new Set(rows.flatMap(r => r.trade ? [r.trade.ticker] : []))]} onChange={setAsset}/>
  </>;
  return <>
    <div className="ledger-tools">
      <div className="ledger-tabs" role="group" aria-label={localize("Activity type")}>
        {['Trades','Token approvals'].map((name,i) => <button key={name} aria-pressed={approvals === !!i} onClick={() => {
          setApprovals(!!i); clear(); setCount(10);
        }}>{name}</button>)}
      </div>
      {items.length > 0 && !approvals && <>
        <div className="ledger-filters">{filters}</div>
        <button className="ledger-filter" aria-label={localize("Filter trades")} aria-haspopup="dialog" onClick={() => setShowFilters(true)}><SlidersHorizontal size={18}/></button>
        <Dialog open={showFilters} onOpenChange={setShowFilters} title={localize("Filter trades")} description={localize("Filter the trades loaded on this device.")}>
          <div className="directory-mobile-filters">{filters}
            <button className="desk-cta" onClick={() => setShowFilters(false)}>{localize("Show results")}</button>
          </div>
        </Dialog>
      </>}
    </div>
    {!items.length ? <div className="ledger-empty">
      <img src="/media/mission-poster.jpg" width="270" height="270" alt=""/>
      <h2>{approvals ? localize("No token approvals on this device") : localize("No trades on this device yet")}</h2>
      <p>{approvals ? localize("Wallet approvals are separate from trades.") :
        config?.mode !== 'trade' ? localize("Only trade references saved in this browser are available here.") :
        <><span>{localize("Your receipts will appear here. Use a trade reference to find one.")}</span><span>{localize("Find a missing trade with its reference.")}</span></>}</p>
      <a className="desk-cta" href="/dashboard/compare">Compare stocks</a>
    </div> : approvals ? <div className="ledger-approvals">
      <p>{localize("Approvals are separate from trades. Check each transaction in your wallet.")}</p>
      {items.map(item => <div key={item.id}>
        <button aria-haspopup="dialog" onClick={e => onOpen(item.id, e.currentTarget)}>{localize("Trade")} {item.id}</button>
        <ReferenceCopy label="approval hash" value={item.approvalHash!} />
      </div>)}
    </div> : filtered.length ? <>
      <div className="ledger-labels"><span>{localize("Issued (UTC)")}</span><span>{localize("Activity")}</span><span>{localize("Amount")}</span><span>{localize("Trade reference")}</span><span>{localize("Status")}</span></div>
      {filtered.map(({ item, trade, stamp, label, icon: Icon, group }) =>
        <div key={item.id} className="ledger-row">
          <button className="ledger-open" aria-haspopup="dialog" onClick={e => onOpen(item.id,e.currentTarget)}>
            <span className="ledger-time">{stamp && Number.isFinite(Date.parse(stamp)) ?
              <time dateTime={stamp}>{utc.format(Date.parse(stamp))}<small>{issueDate.format(Date.parse(stamp))}</small></time> : '—'}</span>
            <span className="ledger-identity">{trade ? <AssetLogo ticker={trade.ticker}/> : <Receipt size={24}/>}
              <span><strong>{trade?.title ?? 'Saved trade'}</strong><small>{trade?.subtitle.split(' · ').at(-1) ?? 'Trade details'}</small></span>
            </span>
            <span className="ledger-amount">{trade?.amount.replace(/^Requested: /,'') ?? '—'}</span>
            <span className="ledger-state" data-status={group}><Icon size={18}/>{label}</span>
          </button>
          <ReferenceCopy value={item.id} label="trade reference"/>
        </div>)}
    </> : <div className="desk-empty"><h2>{localize("No matching trades.")}</h2><button onClick={clear}>{localize("Clear filters")}</button></div>}
    {eligible.length > count && <button className="desk-outline" onClick={() => setCount(count + 10)}>{localize("Show more")} {approvals ? localize("approvals") : localize("trades")}</button>}
  </>;
}

import { useEffect, useState } from 'react';
import { ArrowUpRight, Receipt } from 'lucide-react';
import { createKerbClient, verifyReceipt, type ApiConfig, type Asset, type BuildStatusResponse, type SignedReceipt } from '../../../src/client';
import { AssetLogo } from '../components/AssetLogo';
import { Button } from '../components/ui/button';
import { rawUnits, type TrackedBuild } from '../live';
import { compactDecimal, issuerName } from './presentation';
import { settledActivity } from './ReceiptDetails';

const client = createKerbClient();
const buildLabels = {
  awaiting_approval: 'Waiting for token approval', awaiting_permit: 'Waiting for wallet authorization',
  ready: 'Ready to send', submitted: 'Submitted', expired: 'Trade request expired',
};

export function tradeStatus(record: BuildStatusResponse, verified: SignedReceipt | null) {
  const body = verified?.body;
  const submission = body
    ? record.submissions.find(s => s.id === body.submissionId && s.txHash.toLowerCase() === body.txHash.toLowerCase())
    : record.submissions.find(s => s.status === 'confirmed' || s.status === 'reverted') ?? record.submissions.at(-1);
  const confirmed = submission?.status === 'confirmed' && submission.reconciliation?.ok === true;
  if (body?.status === 'settled_with_discrepancy' || submission?.reconciliation?.ok === false || (body?.status === 'settled' && !confirmed)) return 'Settlement needs review';
  if (body?.status === 'reverted' || submission?.status === 'reverted') return 'Trade failed on-chain';
  if (body?.status === 'settled') return 'Trade settled';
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

function ActivityRow({ item, config, assets, onOpen, latest }: Pick<Props, 'config' | 'assets' | 'onOpen' | 'latest'> & { item: TrackedBuild }) {
  const [result, setResult] = useState<BuildStatusResponse | null>();
  const [verified, setVerified] = useState<SignedReceipt | null>(null);
  const record = latest ?? result;
  const receipt = record?.receipt;
  const signer = config?.receiptSigner;
  useEffect(() => {
    if (latest) { setResult(latest); return; }
    if (result !== undefined) return;
    let active = true;
    client.buildStatus(item.id).then(value => { if (active) setResult(value) }, () => { if (active) setResult(null) });
    return () => { active = false };
  }, [item.id, latest, result]);
  useEffect(() => {
    if (!receipt || !signer) return;
    let active = true;
    verifyReceipt(receipt, signer).then(ok => { if (active) setVerified(ok ? receipt : null) }, () => { if (active) setVerified(null) });
    return () => { active = false };
  }, [receipt, signer]);
  const trusted = signer && receipt === verified ? verified : null;
  const status = record && tradeStatus(record, trusted);
  const settled = trusted && status === 'Trade settled' && !item.pending ? settledActivity(trusted, config, assets) : null;
  const trade = settled ?? (record && requestedTrade(record.build, config, assets));
  const label = item.pending ? 'Wallet status unknown' : status === 'Trade settled' && !settled ? 'Check receipt' : status ?? (record === null ? 'Status unavailable' : 'Checking status…');
  return <button className="activity-row" aria-haspopup="dialog" onClick={event => onOpen(item.id, event.currentTarget)}>
    {trade ? <AssetLogo ticker={trade.ticker} /> : <Receipt size={20} aria-hidden="true" />}
    <span><strong>{trade?.title ?? 'Saved trade'}</strong><small>{trade?.subtitle ?? 'Trade details'}</small></span>
    <span className="activity-value"><strong>{trade?.amount}</strong><small>{settled?.quantity ?? label}</small></span>
    <ArrowUpRight size={16} aria-hidden="true" />
  </button>;
}

export function RecentActivity({ tracked, config, assets, compact, onOpen, latest }: Props) {
  const [count, setCount] = useState(10);
  return <div className={compact ? 'activity-list compact-activity' : 'activity-list'}>
    {tracked.slice(0, compact ? 3 : count).map(item => <ActivityRow key={item.id} item={item} config={config} assets={assets} onOpen={onOpen} latest={latest?.build.buildId === item.id ? latest : null} />)}
    {!compact && tracked.length > count && <Button variant="ghost" onClick={() => setCount(count + 10)}>Show more trades</Button>}
  </div>;
}

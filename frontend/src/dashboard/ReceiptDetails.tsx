import type { ApiConfig, Asset, SignedReceipt } from '../../../src/client';
import { decimal, exportRecord, rawUnits } from '../live';
import { Button } from '../components/ui/button';
import { compactDecimal } from './presentation';

export function ReceiptDetails({ receipt, config, assets, verification }: { receipt: SignedReceipt; config: Pick<ApiConfig, 'chainId' | 'chainName' | 'paymentToken'> | null; assets: Asset[] | null; verification: string }) {
  const body = receipt.body;
  const sameAddress = (a: string | null, b: string) => a?.toLowerCase() === b.toLowerCase();
  const chainMatches = config?.chainId === body.chainId;
  const listing = chainMatches ? assets?.flatMap(asset => asset.listings).find(item => item.listingId === body.listing.id && sameAddress(body.listing.address, item.address)) : undefined;
  const payment = chainMatches ? config.paymentToken : undefined;
  const formatAmount = (value: string | null | undefined, address: string, compact = false) => {
    if (value == null) return '—';
    const units = payment && sameAddress(address, payment.address) ? { decimals: payment.decimals, symbol: payment.symbol }
      : listing && sameAddress(address, listing.address) ? { decimals: listing.decimals, symbol: body.listing.symbol ? `${body.listing.symbol} tokens` : 'listing tokens' }
      : null;
    if (!units) return '—';
    const amount = rawUnits(value, units.decimals);
    return `${compact ? compactDecimal(amount) : amount} ${units.symbol}`;
  };
  const recognizedAssets = !!listing && !!payment && (body.side === 'buy'
    ? sameAddress(body.tokenIn, payment.address) && sameAddress(body.tokenOut, listing.address)
    : sameAddress(body.tokenIn, listing.address) && sameAddress(body.tokenOut, payment.address));
  const inconsistent = body.actual && (body.actual.issues.length > 0 || BigInt(body.actual.amountIn) === 0n || BigInt(body.actual.amountOut) === 0n || BigInt(body.actual.amountIn) > BigInt(body.quoted.totalIn) || BigInt(body.actual.amountOut) < BigInt(body.quoted.minOut));
  const status = body.status === 'reverted' ? 'Reverted' : body.status === 'settled_with_discrepancy' ? 'Settled with discrepancy' : !body.actual ? 'Settlement reported; actual amounts unavailable' : inconsistent ? 'Settlement reported with issues' : !recognizedAssets ? 'Settlement reported; asset details unavailable' : 'Settled';
  const normalized = body.underlyingShares == null ? '—' : `${decimal(body.underlyingShares)} underlying shares`;
  const rows: [string, string, string?][] = [
    ['Receipt-reported status', status],
    ['Ticker / listing', `${body.ticker || '—'} / ${body.listing.symbol || '—'}`],
    ['Chain', chainMatches ? `${config.chainName} (${body.chainId})` : `Chain ID ${body.chainId}`],
    ['Side', body.side === 'buy' ? 'Buy' : 'Sell'],
    ['Actual input', formatAmount(body.actual?.amountIn, body.tokenIn, true), formatAmount(body.actual?.amountIn, body.tokenIn)],
    ['Actual output', formatAmount(body.actual?.amountOut, body.tokenOut, true), formatAmount(body.actual?.amountOut, body.tokenOut)],
    [body.side === 'buy' ? 'Normalized output' : 'Normalized input', body.underlyingShares == null ? '—' : `${compactDecimal(decimal(body.underlyingShares))} underlying shares`, normalized],
    ['Fee transferred', body.actual ? formatAmount(body.fee.amount, body.fee.token, true) : '—', body.actual ? formatAmount(body.fee.amount, body.fee.token) : '—'],
  ];
  const technical = [
    ['Actual input (exact)', formatAmount(body.actual?.amountIn, body.tokenIn)],
    ['Actual output (exact)', formatAmount(body.actual?.amountOut, body.tokenOut)],
    [body.side === 'buy' ? 'Normalized output (exact)' : 'Normalized input (exact)', normalized],
    ['Fee transferred (exact)', body.actual ? formatAmount(body.fee.amount, body.fee.token) : '—'],
    ['Quoted input', formatAmount(body.quoted.totalIn, body.tokenIn)],
    ['Quoted output', formatAmount(body.quoted.expectedOut, body.tokenOut)],
    ['Minimum output', formatAmount(body.quoted.minOut, body.tokenOut)],
    ['Shares per token', decimal(body.sharesPerToken)],
    ['Normalization version', body.normalizationVersion || '—'],
    ['Issuer', body.issuer || '—'],
    ['Route', body.route || '—'],
    ['Receipt ID', body.receiptId],
    ['Build ID', body.buildId],
    ['Quote ID', body.quoteId],
    ['Route ID', body.routeId],
    ['Submission ID', body.submissionId],
    ['Listing ID', body.listing.id],
    ['Transaction hash', body.txHash],
    ['Block', body.blockNumber],
  ];
  return <div className="receipt-details">
    <dl>{rows.map(([label, value, exact]) => <div key={label}><dt>{label}</dt><dd>{exact && exact !== value ? <span aria-label={exact} title={exact}>{value}</span> : value}</dd></div>)}</dl>
    <details><summary>Technical and quoted details</summary><dl>{technical.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl></details>
    {inconsistent && !body.actual?.issues.length && <p>Actual amounts are zero or outside the signed input and minimum-output bounds.</p>}
    {body.actual?.issues.map((issue, index) => <p key={index}>Reconciliation issue: {issue}</p>)}
    <p>{verification || 'Checking signature integrity…'}</p>
    <p>A server-advertised signer is not independent proof of settlement.</p>
  </div>;
}

export function TradeReceipt({ receipt, buildId, txHash, config, assets, verified }: { receipt: SignedReceipt | null; buildId: string | undefined; txHash: string | null; config: Pick<ApiConfig, 'chainId' | 'chainName' | 'paymentToken'>; assets: Asset[] | null; verified: boolean | null }) {
  if (!receipt || receipt.body.buildId !== buildId || receipt.body.txHash.toLowerCase() !== txHash?.toLowerCase()) return null;
  const verification = verified === true ? 'Signature and body match the server-advertised signer. This is not independent trust or proof of settlement.' : verified === false ? 'Signature or body could not be verified against the server-advertised signer.' : 'Checking signature integrity…';
  return <section aria-label="Signed receipt">
    <h3>Signed receipt</h3>
    <ReceiptDetails receipt={receipt} config={config} assets={assets} verification={verification}/>
    <Button onClick={() => exportRecord(receipt, receipt.id)}>Export exact receipt</Button>
  </section>;
}

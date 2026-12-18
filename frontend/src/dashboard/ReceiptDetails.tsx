import type { ApiConfig, Asset, SignedReceipt } from '../../../src/client';
import { RHC_CHAIN_ID } from '../../../src/config/constants';
import { decimal, exportRecord, rawUnits } from '../live';
import { Button } from '../components/ui/button';
import { compactDecimal, issuerName } from './presentation';

export function ReceiptDetails({ receipt, config, assets, verification }: { receipt: SignedReceipt; config: Pick<ApiConfig, 'chainId' | 'chainName' | 'paymentToken'> | null; assets: Asset[] | null; verification: boolean | string | null }) {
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
  const verified = verification === true;
  const ticker = body.ticker && body.listing.symbol && body.ticker !== body.listing.symbol ? `${body.ticker} / ${body.listing.symbol}` : body.ticker || body.listing.symbol;
  const issuer = body.issuer === 'robinhood' || body.issuer === 'ondo' ? issuerName(body.issuer) : null;
  const asset = ticker && issuer ? `${ticker} · ${issuer}` : ticker || issuer;
  const spent = formatAmount(body.actual?.amountIn, body.tokenIn);
  const received = formatAmount(body.actual?.amountOut, body.tokenOut);
  const kerbFee = body.actual ? formatAmount(body.fee.amount, body.fee.token) : '—';
  const networkFee = `${decimal(body.gas.ethPaid)} ETH`;
  const feeInEth = Number(body.gas.ethPaid);
  const displayNetworkFee = feeInEth > 0 && feeInEth < 0.000001 ? 'Less than 0.000001 ETH' : networkFee;
  const warning = body.actual?.issues.length ? 'Some recorded amounts or fees do not match the signed terms.'
    : inconsistent ? 'The amount spent or received is zero or falls outside the signed limits.'
      : body.status === 'settled_with_discrepancy' ? 'The receipt reports a discrepancy.' : null;
  const rows: [string, string, string?][] = verified ? [
    ['Amount spent', formatAmount(body.actual?.amountIn, body.tokenIn, true), spent],
    ['Amount received', formatAmount(body.actual?.amountOut, body.tokenOut, true), received],
    ['Kerb fee paid', body.actual ? formatAmount(body.fee.amount, body.fee.token, true) : '—', kerbFee],
    ['Network fee paid', displayNetworkFee, networkFee],
  ] : [];
  const technical = [
    ['Receipt-reported status', status],
    ['Ticker / listing', `${body.ticker || '—'} / ${body.listing.symbol || '—'}`],
    ['Network', chainMatches ? config.chainName : 'Network name unavailable'],
    ['Trade', body.side === 'buy' ? 'Buy' : 'Sell'],
    ['Actual input (exact)', spent],
    ['Actual output (exact)', received],
    [body.side === 'buy' ? 'Normalized output (exact)' : 'Normalized input (exact)', body.underlyingShares == null ? '—' : `${decimal(body.underlyingShares)} underlying shares`],
    ['Fee transferred (exact)', kerbFee],
    ['Network fee paid', networkFee],
    ['Minimum to receive', formatAmount(body.quoted.minOut, body.tokenOut)],
    ['Quoted input', formatAmount(body.quoted.totalIn, body.tokenIn)],
    [body.side === 'buy' ? 'Quoted output' : 'Quoted output before Kerb fee', formatAmount(body.quoted.expectedOut, body.tokenOut)],
    ['Shares per token', decimal(body.sharesPerToken)],
    ['Normalization version', body.normalizationVersion || '—'],
    ['Issuer ID', body.issuer || '—'],
    ['Route', body.route || '—'],
    ['Chain ID', String(body.chainId)],
    ['Recipient address', body.wallet],
    ['Input token address', body.tokenIn],
    ['Output token address', body.tokenOut],
    ['Fee recipient address', body.fee.recipient ?? '—'],
    ['Signer address', receipt.signer],
    ['Receipt body hash', receipt.bodyHash],
    ['Receipt signature', receipt.signature],
    ['Transaction payload hash', body.payloadHash ?? '—'],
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
    <dl>
      <div><dt>Receipt status</dt><dd>{verified ? status : 'Unverified'}</dd></div>
      {verified && asset && <div><dt>Asset / issuer</dt><dd>{asset}</dd></div>}
      {rows.map(([label, value, exact]) => <div key={label}><dt>{label}</dt><dd>{exact && exact !== value ? <span aria-label={exact} title={exact}>{value}</span> : value}</dd></div>)}
    </dl>
    {verified && warning && <p>{warning} Check the transaction in your wallet.</p>}
    <p role="status">{verified ? 'Kerb’s signature matches. Check your wallet for independent confirmation.'
      : verification === false ? 'The receipt signature could not be verified. Check the transaction in your wallet.'
        : verification ?? 'Checking receipt signature…'}</p>
    <details className="market-disclosure">
      <summary>Technical details and signature</summary>
      <dl>{technical.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      {verified && body.chainId === RHC_CHAIN_ID && <a className="text-link" href={`https://robin.etherscan.io/tx/${body.txHash}`} target="_blank" rel="noreferrer">View transaction on explorer</a>}
      {body.actual?.issues.map((issue, index) => <p key={index}>Reconciliation issue: {issue}</p>)}
    </details>
  </div>;
}

export function TradeReceipt({ receipt, buildId, txHash, config, assets, verified }: { receipt: SignedReceipt | null; buildId: string | undefined; txHash: string | null; config: Pick<ApiConfig, 'chainId' | 'chainName' | 'paymentToken'>; assets: Asset[] | null; verified: boolean | null }) {
  if (!receipt || receipt.body.buildId !== buildId || receipt.body.txHash.toLowerCase() !== txHash?.toLowerCase()) return null;
  return <section aria-label="Signed receipt">
    <h3>Signed receipt</h3>
    <ReceiptDetails receipt={receipt} config={config} assets={assets} verification={verified} />
    <Button onClick={() => exportRecord(receipt, receipt.id)}>Export exact receipt</Button>
  </section>;
}

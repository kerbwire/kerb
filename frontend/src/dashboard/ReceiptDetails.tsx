import { localize } from '../locale';
import type { ApiConfig, Asset, SignedReceipt } from '../../../src/client';
import { RHC_CHAIN_ID } from '../../../src/config/constants';
import { decimal, exportRecord, rawUnits } from '../live';
import { TradeSummary } from './TradeSummary';
import { Button } from '../components/ui/button';
import { compactDecimal, issuerName } from './presentation';

type ReceiptConfig = Pick<ApiConfig, 'chainId' | 'chainName' | 'paymentToken'>;

const sameAddress = (a: string | null, b: string) => a?.toLowerCase() === b.toLowerCase();

function shortAmount(value: string) {
  const short = compactDecimal(value);
  return short === '≈0' ? value : short;
}

function receiptContext(body: SignedReceipt['body'], config: ReceiptConfig | null, assets: Asset[] | null) {
  const chainMatches = config?.chainId === body.chainId;
  const matchesListing = (item: Asset['listings'][number]) => item.listingId === body.listing.id && sameAddress(body.listing.address, item.address);
  const stock = chainMatches ? assets?.find(asset => asset.listings.some(matchesListing)) : undefined;
  const listing = stock?.listings.find(matchesListing);
  const payment = chainMatches ? config.paymentToken : undefined;
  const market = stock?.ticker && listing?.symbol && payment?.symbol && stock.ticker === body.ticker
    && listing.symbol === body.listing.symbol && listing.issuer === body.issuer
    && sameAddress(body.fee.token, payment.address) && (body.side === 'buy'
      ? sameAddress(body.tokenIn, payment.address) && sameAddress(body.tokenOut, listing.address)
      : sameAddress(body.tokenIn, listing.address) && sameAddress(body.tokenOut, payment.address))
    ? { stock, listing, payment } : null;
  const { actual } = body;
  const inconsistent = actual !== null && (actual.issues.length > 0
    || BigInt(actual.amountIn) === 0n || BigInt(actual.amountOut) === 0n
    || BigInt(actual.amountIn) > BigInt(body.quoted.totalIn) || BigInt(actual.amountOut) < BigInt(body.quoted.minOut));
  return { listing, payment, market, inconsistent, settled: body.status === 'settled' && !inconsistent ? actual : null };
}

// Call only after verifying the receipt and matching it to a reconciled transaction.
export function settledActivity(receipt: SignedReceipt, config: ReceiptConfig | null, assets: Asset[] | null) {
  const { market, settled } = receiptContext(receipt.body, config, assets);
  if (!market || !settled) return null;
  const { stock, listing, payment } = market;
  const buy = receipt.body.side === 'buy';
  return {
    ticker: stock.ticker,
    title: buy ? `Bought ${listing.symbol}` : `Sold ${listing.symbol}`,
    subtitle: `${stock.name} · ${issuerName(listing.issuer)}`,
    amount: `${shortAmount(rawUnits(buy ? settled.amountIn : settled.amountOut, payment.decimals))} ${payment.symbol}`,
    quantity: `${shortAmount(rawUnits(buy ? settled.amountOut : settled.amountIn, listing.decimals))} ${listing.symbol}`,
  };
}

export function ReceiptDetails({ receipt, config, assets, verification, allowSuccess = true }: { receipt: SignedReceipt; config: ReceiptConfig | null; assets: Asset[] | null; verification: boolean | string | null; allowSuccess?: boolean }) {
  const { body } = receipt;
  const { listing, payment, market, inconsistent, settled } = receiptContext(body, config, assets);
  const verified = verification === true;
  const success = verified && allowSuccess && settled ? market : null;
  const status = body.status === 'reverted' ? 'Trade failed'
    : body.status === 'settled_with_discrepancy' || inconsistent ? 'Settlement needs review'
      : !body.actual ? 'Trade amounts unavailable' : !market ? 'Asset details unavailable' : 'Settlement needs review';
  const warning = body.actual?.issues.length ? 'Some amounts or fees differ from the agreed terms.'
    : inconsistent ? 'An amount is zero or outside the agreed limits.' : null;
  const feeInEth = Number(body.gas.ethPaid);
  const displayNetworkFee = feeInEth > 0 && feeInEth < 0.000001
    ? 'Less than 0.000001 ETH' : `${decimal(body.gas.ethPaid)} ETH`;
  const formatAmount = (value: string | undefined, address: string) => {
    if (value === undefined) return '—';
    const units = payment && sameAddress(address, payment.address) ? payment
      : listing && sameAddress(address, listing.address) ? listing : null;
    if (!units?.symbol) return '—';
    const symbol = units === listing ? `${units.symbol} tokens` : units.symbol;
    const amount = rawUnits(value, units.decimals);
    const short = shortAmount(amount);
    const label = `${short} ${symbol}`;
    if (short === amount) return label;
    const exact = `${amount} ${symbol}`;
    return <span aria-label={exact} title={exact}>{label}</span>;
  };
  return <div className="receipt-details">
    {success && <TradeSummary
      settled ticker={success.stock.ticker} title={body.side === 'buy' ? localize("Buy settled") : localize("Sell settled")}
      subtitle={`${success.stock.name} · ${issuerName(success.listing.issuer)}`}
      received={formatAmount(body.actual?.amountOut, body.tokenOut)}
      paid={formatAmount(body.actual?.amountIn, body.tokenIn)}
      shares={body.underlyingShares}
    />}
    <dl>
      {!success && <div><dt>{localize("Receipt status")}</dt><dd>{verified ? status : localize("Unverified")}</dd></div>}
      {!success && verified && market && <div><dt>{localize("Asset")}</dt><dd>{market.listing.symbol} · {issuerName(market.listing.issuer)}</dd></div>}
      {verified && <>
        {!success && <>
          <div><dt>{localize("Amount spent")}</dt><dd>{formatAmount(body.actual?.amountIn, body.tokenIn)}</dd></div>
          <div><dt>{localize("Amount received")}</dt><dd>{formatAmount(body.actual?.amountOut, body.tokenOut)}</dd></div>
        </>}
        <div><dt>{localize("Kerb fee paid")}</dt><dd>{formatAmount(body.actual ? body.fee.amount : undefined, body.fee.token)}</dd></div>
        <div><dt>{localize("Network fee paid")}</dt><dd>{displayNetworkFee}</dd></div>
      </>}
    </dl>
    {verified && warning && <p>{warning}</p>}
    <p role="status">{verified ? localize("Receipt verified. Check your wallet for independent confirmation.")
      : verification === null ? localize("Verifying receipt…") : localize("The receipt could not be verified. Check the transaction in your wallet.")}</p>
    {verified && body.chainId === RHC_CHAIN_ID && <a className="text-link" href={`https://robin.etherscan.io/tx/${body.txHash}`} target="_blank" rel="noreferrer">{localize("View transaction on explorer")}</a>}
  </div>;
}

export function TradeReceipt({ receipt, buildId, txHash, config, assets, verified, allowSuccess }: { receipt: SignedReceipt | null; buildId: string | undefined; txHash: string | null; config: ReceiptConfig; assets: Asset[] | null; verified: boolean | null; allowSuccess?: boolean }) {
  if (!receipt || receipt.body.buildId !== buildId || receipt.body.txHash.toLowerCase() !== txHash?.toLowerCase()) return null;
  return <section className="trade-signed-receipt" aria-label={localize("Signed receipt")}>
    <h3>{localize("Signed receipt")}</h3>
    <ReceiptDetails receipt={receipt} config={config} assets={assets} verification={verified} allowSuccess={allowSuccess} />
    <Button onClick={() => exportRecord(receipt, receipt.id)}>{localize("Download receipt")}</Button>
  </section>;
}

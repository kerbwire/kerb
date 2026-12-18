import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ApiConfig, Asset, SignedReceipt } from '../../src/client';
import { ReceiptDetails, TradeReceipt } from '../src/dashboard/ReceiptDetails';

const receipt: SignedReceipt = JSON.parse(readFileSync(new URL('./fixtures/recovered-buy-receipt.json', import.meta.url), 'utf8'));
const config: Pick<ApiConfig, 'chainId' | 'chainName' | 'paymentToken'> = {
  chainId: 4663, chainName: 'Robinhood Chain', paymentToken: { symbol: 'USDG', address: receipt.body.tokenIn, decimals: 6 },
};
const assets: Asset[] = [{ ticker: 'TSLA', name: 'Tesla', isin: '', listings: [{ listingId: receipt.body.listing.id, issuer: 'robinhood', symbol: 'TSLA', address: receipt.body.tokenOut, decimals: 18, conversion: 'erc8056_ui_multiplier', verified: true }] }];
const render = (value: SignedReceipt, catalog: Asset[] | null = assets) => renderToStaticMarkup(<ReceiptDetails receipt={value} config={config} assets={catalog} verification={true} />);
const disclosure = '<summary>Technical details and signature</summary>';

describe('signed receipt details', () => {
  test('renders the settled fork buy with actual, quoted and normalized values in their proper units', () => {
    const html = render(receipt);
    const [primary, technical] = html.split(disclosure);
    expect(html.match(/<details\b[^>]*>/)?.[0]).not.toContain(' open');
    expect(primary).toContain('<dt>Receipt status</dt><dd>Settled</dd>');
    expect(primary).toContain('<dt>Asset / issuer</dt><dd>TSLA · Robinhood</dd>');
    expect(primary).toContain('<dt>Amount spent</dt><dd>1,000 USDG</dd>');
    expect(primary).toContain('<dt>Amount received</dt><dd><span aria-label="2.625610819132047125 TSLA tokens" title="2.625610819132047125 TSLA tokens">≈2.62561 TSLA tokens</span></dd>');
    expect(primary).not.toContain('underlying shares');
    expect(primary).toContain('<dt>Kerb fee paid</dt><dd>1 USDG</dd>');
    expect(primary).toContain('Less than 0.000001 ETH');
    expect(primary).not.toContain('Minimum to receive');
    expect(primary).not.toContain(receipt.body.wallet);
    expect(primary).not.toContain(receipt.body.txHash);
    expect(technical).toContain('<dt>Actual output (exact)</dt><dd>2.625610819132047125 TSLA tokens</dd>');
    expect(technical).toContain('<dt>Normalized output (exact)</dt><dd>2.62561081913204 underlying shares</dd>');
    expect(technical).toContain('<dt>Minimum to receive</dt><dd>2.612482765036386889 TSLA tokens</dd>');
    expect(technical).toContain('<dt>Network</dt><dd>Robinhood Chain</dd>');
    expect(technical).toContain(receipt.body.txHash);
    expect(technical).toContain(receipt.body.wallet);
    expect(technical).toContain('<dt>Quoted output</dt><dd>2.625610819132047125 TSLA tokens</dd>');
    expect(primary).toContain('Check your wallet for independent confirmation.');
    expect(primary).not.toContain(receipt.signature);
    expect(technical).toContain(receipt.signature);
    expect(technical).toContain(receipt.bodyHash);
    expect(technical).toContain(`href="https://robin.etherscan.io/tx/${receipt.body.txHash}"`);
    expect(html).not.toContain('2625610819132047125');
  });

  test('renders a synthetic sell with token input, shares and USDG output', () => {
    const sell: SignedReceipt = { ...receipt, body: { ...receipt.body, side: 'sell', tokenIn: receipt.body.tokenOut, tokenOut: receipt.body.tokenIn, actual: { amountIn: '250000000000000000', amountOut: '95904000', issues: [] }, underlyingShares: '0.25', quoted: { totalIn: '250000000000000000', expectedOut: '96000000', minOut: '90000000' }, fee: { ...receipt.body.fee, amount: '96000' } } };
    const html = render(sell);
    expect(html).toContain('<dt>Amount spent</dt><dd>0.25 TSLA tokens</dd>');
    expect(html).toContain('<dt>Amount received</dt><dd>95.904 USDG</dd>');
    expect(html).toContain('<dt>Normalized input (exact)</dt><dd>0.25 underlying shares</dd>');
    expect(html).toContain('<dt>Kerb fee paid</dt><dd>0.096 USDG</dd>');
    expect(html).toContain('<dt>Minimum to receive</dt><dd>90 USDG</dd>');
  });

  test('does not claim settlement for reverted, incomplete or inconsistent records', () => {
    const reverted = render({ ...receipt, body: { ...receipt.body, status: 'reverted', actual: null, underlyingShares: null } });
    expect(reverted).toContain('<dt>Receipt status</dt><dd>Reverted</dd>');
    expect(reverted).toContain('<dt>Amount received</dt><dd>—</dd>');
    expect(reverted).toContain('<dt>Kerb fee paid</dt><dd>—</dd>');
    const legacy = render({ ...receipt, body: { ...receipt.body, actual: null } });
    expect(legacy).toContain('Settlement reported; actual amounts unavailable');
    expect(legacy).toContain('<dt>Amount spent</dt><dd>—</dd>');
    expect(legacy).toContain('<dt>Amount received</dt><dd>—</dd>');
    expect(legacy).toContain('<dt>Kerb fee paid</dt><dd>—</dd>');
    expect(legacy).toContain('Less than 0.000001 ETH');
    expect(render({ ...receipt, body: { ...receipt.body, actual: { amountIn: '1000000000', amountOut: '1', issues: [] } } })).toContain('Settlement reported with issues');
    const unknown = render(receipt, null);
    expect(unknown).toContain('Settlement reported; asset details unavailable');
    expect(unknown).toContain('<dt>Amount received</dt><dd>—</dd>');
  });

  test('warns about a fee discrepancy without exposing raw units in the summary', () => {
    const issue = 'fee 0 != disclosed 1000000';
    const html = render({ ...receipt, body: { ...receipt.body, status: 'settled_with_discrepancy', actual: { ...receipt.body.actual!, issues: [issue] }, fee: { ...receipt.body.fee, amount: '0' } } });
    const [primary, technical] = html.split(disclosure);
    expect(primary).toContain('Settled with discrepancy');
    expect(primary).toContain('Some recorded amounts or fees do not match the signed terms.');
    expect(primary).toContain('<dt>Kerb fee paid</dt><dd>0 USDG</dd>');
    expect(primary).not.toContain(issue);
    expect(technical).toContain(issue);
  });

  test('post-trade view only displays the exact matching receipt and distinguishes verification state', () => {
    const props = { receipt, buildId: receipt.body.buildId, txHash: receipt.body.txHash, config, assets };
    const html = renderToStaticMarkup(<TradeReceipt {...props} verified={true} />);
    expect(html).toContain('<dt>Amount spent</dt><dd>1,000 USDG</dd>');
    expect(html).toContain('≈2.62561 TSLA tokens');
    expect(html).toContain('aria-label="2.625610819132047125 TSLA tokens"');
    expect(html).toContain('Export exact receipt');
    expect(html).toContain('Kerb’s signature matches.');
    const tampered = { ...receipt, body: { ...receipt.body, actual: { ...receipt.body.actual!, amountIn: '1000000' } } };
    const [unverified, technical] = renderToStaticMarkup(<TradeReceipt {...props} receipt={tampered} verified={false} />).split(disclosure);
    expect(unverified).toContain('<dt>Receipt status</dt><dd>Unverified</dd>');
    expect(unverified).toContain('could not be verified');
    expect(unverified).not.toContain('Settled');
    expect(unverified).not.toContain('Amount spent');
    expect(technical).toContain('<dt>Actual input (exact)</dt><dd>1 USDG</dd>');
    expect(technical).not.toContain('View transaction on explorer');
    expect(renderToStaticMarkup(<TradeReceipt {...props} verified={null} />)).toContain('Checking receipt signature');
    expect(renderToStaticMarkup(<TradeReceipt {...props} buildId="another-build" verified={true} />)).toBe('');
    expect(renderToStaticMarkup(<TradeReceipt {...props} txHash="0xwrong" verified={true} />)).toBe('');
  });
});

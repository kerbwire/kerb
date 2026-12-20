import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ApiConfig, Asset, BuildStatusResponse, SignedReceipt } from '../../src/client';
import { tradeStatus } from '../src/dashboard/RecentActivity';
import { ReceiptDetails, settledActivity, TradeReceipt } from '../src/dashboard/ReceiptDetails';

const receipt: SignedReceipt = JSON.parse(readFileSync(new URL('./fixtures/recovered-buy-receipt.json', import.meta.url), 'utf8'));
const config: Pick<ApiConfig, 'chainId' | 'chainName' | 'paymentToken'> = {
  chainId: 4663, chainName: 'Robinhood Chain', paymentToken: { symbol: 'USDG', address: receipt.body.tokenIn, decimals: 6 },
};
const assets: Asset[] = [{ ticker: 'TSLA', name: 'Tesla', isin: '', listings: [{ listingId: receipt.body.listing.id, issuer: 'robinhood', symbol: 'TSLA', address: receipt.body.tokenOut, decimals: 18, conversion: 'erc8056_ui_multiplier', verified: true }] }];
const render = (value: SignedReceipt, catalog: Asset[] | null = assets, verification: boolean | string | null = true, context = config) => renderToStaticMarkup(<ReceiptDetails receipt={value} config={context} assets={catalog} verification={verification} />);

describe('signed receipt details', () => {
  test('a different confirmed transaction cannot turn a saved trade into a completed one', () => {
    const { body } = receipt;
    const record: BuildStatusResponse = {
      build: { buildId: body.buildId, status: 'submitted', side: body.side, listingId: body.listing.id, totalIn: body.quoted.totalIn, minOut: body.quoted.minOut, feeBps: body.fee.bps, payloadHash: null, expiresAt: body.issuedAt },
      receipt,
      submissions: [{
        id: body.submissionId, txHash: body.txHash, status: 'confirmed', detail: null, blockNumber: body.blockNumber,
        reconciliation: { ok: true, issues: [], amountIn: body.actual!.amountIn, amountOut: body.actual!.amountOut, feeTransferred: body.fee.amount, minOut: body.quoted.minOut, quotedOut: body.quoted.expectedOut }
      }],
    };
    expect(tradeStatus(record, null)).not.toBe('Trade settled');
    expect(tradeStatus(record, receipt)).toBe('Trade settled');
    record.submissions[0].id = 'other';
    expect(tradeStatus(record, receipt)).toBe('Settlement needs review');
  });

  test('shows actual amounts, share equivalent and fees without exposing the signed record', () => {
    const html = render(receipt);
    expect(html).toContain('Buy settled');
    expect(html).toContain('/logos/markets/tsla.png');
    expect(html).toContain('Tesla · Robinhood');
    expect(html).toContain('<dt>Amount paid</dt><dd>1,000 USDG</dd>');
    expect(html).not.toContain('Amount spent');
    expect(html).toContain('<dt>Amount received</dt><dd><span aria-label="2.625610819132047125 TSLA tokens" title="2.625610819132047125 TSLA tokens">≈2.62561 TSLA tokens</span></dd>');
    expect(html).toContain('<dt>Share equivalent</dt><dd>≈2.62561081 TSLA shares</dd>');
    expect(html).toContain('<dt>Kerb fee paid</dt><dd>1 USDG</dd>');
    expect(html).toContain('<dt>Network fee paid</dt><dd>Less than 0.000001 ETH</dd>');
    expect(html).toContain('Check your wallet for independent confirmation.');
    const explorer = `https://robin.etherscan.io/tx/${receipt.body.txHash}`;
    expect(html).toContain(`href="${explorer}" target="_blank" rel="noreferrer">View transaction on explorer</a>`);
    expect(html.replace(explorer, '')).not.toContain(receipt.body.txHash);
    for (const detail of ['<details', 'Minimum to receive', receipt.body.wallet, receipt.body.listing.id, receipt.signature, receipt.bodyHash, '2625610819132047125']) {
      expect(html).not.toContain(detail);
    }
    expect(settledActivity(receipt, config, assets)).toEqual({
      ticker: 'TSLA', title: 'Bought TSLA', subtitle: 'Tesla · Robinhood', amount: '1,000 USDG', quantity: '≈2.62561 TSLA',
    });
  });

  test('uses the received token ticker, not the underlying ticker, and does not round a positive amount to zero', () => {
    const body = {
      ...receipt.body, issuer: 'ondo', listing: { ...receipt.body.listing, symbol: 'TSLAon' },
      underlyingShares: '0.00000000000000009',
      quoted: { ...receipt.body.quoted, minOut: '1' }, actual: { ...receipt.body.actual!, amountOut: '90' },
    } satisfies SignedReceipt['body'];
    const catalog = [{ ...assets[0], listings: [{ ...assets[0].listings[0], issuer: 'ondo' as const, symbol: 'TSLAon' }] }];
    const value = { ...receipt, body };
    const html = render(value, catalog);
    expect(html).toContain('Buy settled');
    expect(html).toContain('<dt>Amount received</dt><dd>0.00000000000000009 TSLAon tokens</dd>');
    expect(settledActivity(value, config, catalog)?.quantity).toBe('0.00000000000000009 TSLAon');
  });

  test('uses actual token input and payment received on a settled sell, not the quoted amounts', () => {
    const sell: SignedReceipt = { ...receipt, body: { ...receipt.body, issuer: 'ondo', listing: { ...receipt.body.listing, symbol: 'TSLAon' }, side: 'sell', tokenIn: receipt.body.tokenOut, tokenOut: receipt.body.tokenIn, actual: { amountIn: '250000000000000000', amountOut: '95904000', issues: [] }, underlyingShares: '0.25', quoted: { totalIn: '260000000000000000', expectedOut: '96000000', minOut: '90000000' }, fee: { ...receipt.body.fee, amount: '96000' } } };
    const catalog: Asset[] = [{ ...assets[0], listings: [{ ...assets[0].listings[0], issuer: 'ondo', symbol: 'TSLAon' }] }];
    const html = render(sell, catalog);
    expect(html).toContain('Sell settled');
    expect(html).toContain('<dt>Amount paid</dt><dd>0.25 TSLAon tokens</dd>');
    expect(html).toContain('<dt>Amount received</dt><dd>95.904 USDG</dd>');
    expect(html).not.toContain('0.26 TSLAon tokens');
    expect(html).not.toContain('Amount spent');
    expect(html).toContain('<dt>Share equivalent</dt><dd>0.25 TSLA shares</dd>');
    expect(html).toContain('<dt>Kerb fee paid</dt><dd>0.096 USDG</dd>');
    expect(settledActivity(sell, config, catalog)).toEqual({
      ticker: 'TSLA', title: 'Sold TSLAon', subtitle: 'Tesla · Ondo GM', amount: '95.904 USDG', quantity: '0.25 TSLAon',
    });
  });

  test('does not claim settlement for reverted, incomplete or inconsistent records', () => {
    const revertedReceipt: SignedReceipt = { ...receipt, body: { ...receipt.body, status: 'reverted', actual: null, underlyingShares: null } };
    const reverted = render(revertedReceipt);
    expect(reverted).toContain('<dt>Receipt status</dt><dd>Trade failed</dd>');
    expect(reverted).not.toContain('Buy settled');
    expect(reverted).toContain('<dt>Amount received</dt><dd>—</dd>');
    expect(reverted).toContain('<dt>Kerb fee paid</dt><dd>—</dd>');
    const incompleteReceipt = { ...receipt, body: { ...receipt.body, actual: null } };
    const legacy = render(incompleteReceipt);
    expect(legacy).toContain('Trade amounts unavailable');
    expect(legacy).not.toContain('Buy settled');
    expect(legacy).toContain('<dt>Amount spent</dt><dd>—</dd>');
    expect(legacy).toContain('<dt>Amount received</dt><dd>—</dd>');
    expect(legacy).toContain('<dt>Kerb fee paid</dt><dd>—</dd>');
    expect(legacy).toContain('Less than 0.000001 ETH');
    for (const actual of [
      { ...receipt.body.actual!, amountOut: '1' },
      { ...receipt.body.actual!, amountIn: '0' },
      { ...receipt.body.actual!, amountIn: '1000000001' },
      { ...receipt.body.actual!, issues: ['amount mismatch'] },
    ]) {
      const inconsistent = { ...receipt, body: { ...receipt.body, actual } };
      const html = render(inconsistent);
      expect(html).toContain('Settlement needs review');
      expect(html).not.toContain('Buy settled');
      expect(settledActivity(inconsistent, config, assets)).toBeNull();
    }
    expect(settledActivity(revertedReceipt, config, assets)).toBeNull();
    expect(settledActivity(incompleteReceipt, config, assets)).toBeNull();
    const unknown = render(receipt, null);
    expect(unknown).toContain('Asset details unavailable');
    expect(unknown).not.toContain('Buy settled');
    expect(unknown).toContain('<dt>Amount received</dt><dd>—</dd>');
    expect(settledActivity(receipt, config, null)).toBeNull();
    expect(settledActivity(receipt, null, assets)).toBeNull();
  });

  test('does not present success for the wrong network, listing metadata or token direction', () => {
    const wrongContext = [
      [receipt, { ...config, chainId: 1 }],
      [{ ...receipt, body: { ...receipt.body, ticker: 'AAPL' } }, config],
      [{ ...receipt, body: { ...receipt.body, listing: { ...receipt.body.listing, symbol: 'TSLAon' } } }, config],
      [{ ...receipt, body: { ...receipt.body, issuer: 'ondo' } }, config],
      [{ ...receipt, body: { ...receipt.body, fee: { ...receipt.body.fee, token: receipt.body.tokenOut } } }, config],
      [{ ...receipt, body: { ...receipt.body, side: 'sell' } }, config],
    ] as const;
    for (const [value, context] of wrongContext) {
      const html = render(value, assets, true, context);
      expect(html).toContain('Asset details unavailable');
      expect(html).not.toMatch(/(?:Buy|Sell) settled/);
      expect(settledActivity(value, context, assets)).toBeNull();
    }
  });

  test('keeps pending or unavailable signature verification separate from settlement', () => {
    const failure = 'Signer service returned an internal error';
    for (const [verification, message] of [[null, 'Verifying receipt'], [failure, 'The receipt could not be verified']] as const) {
      const html = render(receipt, assets, verification);
      expect(html).toContain(message);
      expect(html).toContain('Unverified');
      expect(html).not.toContain(failure);
      expect(html).not.toContain('Buy settled');
      expect(html).not.toContain('Amount received');
    }
  });

  test('warns about a fee discrepancy without exposing raw units in the summary', () => {
    const issue = 'fee 0 != disclosed 1000000';
    const disputed: SignedReceipt = { ...receipt, body: { ...receipt.body, status: 'settled_with_discrepancy', actual: { ...receipt.body.actual!, issues: [issue] }, fee: { ...receipt.body.fee, amount: '0' } } };
    const html = render(disputed);
    expect(html).toContain('Settlement needs review');
    expect(html).not.toContain('Buy settled');
    expect(html).toContain('Some amounts or fees differ from the agreed terms.');
    expect(html).toContain('<dt>Kerb fee paid</dt><dd>0 USDG</dd>');
    expect(html).not.toContain(issue);
    expect(settledActivity(disputed, config, assets)).toBeNull();
    expect(settledActivity({ ...receipt, body: { ...receipt.body, status: 'settled_with_discrepancy' } }, config, assets)).toBeNull();
  });

  test('post-trade view only displays the exact matching receipt and distinguishes verification state', () => {
    const props = { receipt, buildId: receipt.body.buildId, txHash: receipt.body.txHash, config, assets };
    const html = renderToStaticMarkup(<TradeReceipt {...props} verified={true} />);
    expect(html).toContain('Buy settled');
    expect(html).toContain('<dt>Amount paid</dt><dd>1,000 USDG</dd>');
    expect(html).toContain('≈2.62561 TSLA tokens');
    expect(html).toContain('aria-label="2.625610819132047125 TSLA tokens"');
    expect(html).toContain('Download receipt');
    expect(html).toContain('Receipt verified.');
    const trackingIssue = renderToStaticMarkup(<TradeReceipt {...props} verified={true} allowSuccess={false} />);
    expect(trackingIssue).toContain('Settlement needs review');
    expect(trackingIssue).not.toContain('Buy settled');
    expect(trackingIssue).toContain('<dt>Amount spent</dt><dd>1,000 USDG</dd>');
    const tampered = { ...receipt, body: { ...receipt.body, actual: { ...receipt.body.actual!, amountIn: '1000000' } } };
    const unverified = renderToStaticMarkup(<TradeReceipt {...props} receipt={tampered} verified={false} />);
    expect(unverified).toContain('<dt>Receipt status</dt><dd>Unverified</dd>');
    expect(unverified).toContain('could not be verified');
    expect(unverified).not.toContain('Settled');
    expect(unverified).not.toContain('Buy settled');
    expect(unverified).not.toContain('Amount spent');
    expect(unverified).not.toContain('1 USDG');
    expect(unverified).not.toContain('View transaction on explorer');
    expect(unverified).toContain('Download receipt');
    expect(renderToStaticMarkup(<TradeReceipt {...props} verified={null} />)).toContain('Verifying receipt');
    expect(renderToStaticMarkup(<TradeReceipt {...props} buildId="another-build" verified={true} />)).toBe('');
    expect(renderToStaticMarkup(<TradeReceipt {...props} txHash="0xwrong" verified={true} />)).toBe('');
  });
});

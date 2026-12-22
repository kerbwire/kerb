import { ApiError, type Eligibility } from '../../../src/client';
import { decimal } from '../live';

export type QuoteFailure = { field: boolean; retry: boolean; message: string };

export const issuerName = (id: string) => id === 'robinhood' ? 'Robinhood' : id === 'ondo' ? 'Ondo GM' : 'Issuer';
export const referencePriceLabel = (source: string) => source === 'robinhood_rhj' ? 'Robinhood reference price' : 'Reference price';

export function quoteRefusalMessage(code: string) {
  switch (code) {
    case 'TOKEN_PAUSED': return 'Trading is paused for this token.';
    case 'AMOUNT_TOO_LARGE': return 'Amount exceeds the trading limit. Try a smaller amount.';
    case 'AMOUNT_TOO_SMALL': return 'Amount is too small for this route. Try a larger amount.';
    case 'IMPACT_TOO_HIGH': return 'This amount would move the price too much. Try a smaller amount.';
    case 'UNSAFE_MINIMUM': return 'The minimum after fees and slippage is too low. Reduce the amount or tolerance.';
    case 'TRADING_HALT': return 'Trading in the underlying share is halted.';
    case 'REFERENCE_SPREAD': return 'The reference bid and ask are too far apart. Wait for a reliable price.';
    case 'REFERENCE_UNAVAILABLE': return 'A fresh share price is required. Try refreshing in a moment.';
    case 'QUOTE_EXPIRED': return 'The price took too long to verify. Refresh the quote.';
    case 'NORMALIZATION_UNVERIFIED':
    case 'CONVERSION_READ_FAILED': return 'Unable to verify how many shares each token represents.';
    case 'PRICE_SANITY_FAILED': return 'The pool price is too far from the share reference.';
    case 'IMPACT_CHECK_FAILED': return 'There is no reliable liquidity check for this size. Try again later.';
    case 'TICKER_NOT_ENABLED': return 'Trading is unavailable for this asset.';
    default: return 'No trade route is available for this amount.';
  }
}

const quoteFlagMessages: Record<string, string> = {
  CORPORATE_ACTION_PENDING: 'A corporate action affecting conversion is pending.',
  REFERENCE_STALE: 'The reference price is stale.',
  REFERENCE_UNAVAILABLE: 'The reference price is unavailable.',
  PREMIUM_HIGH: 'The quoted price has a high premium to the reference price.',
  DISCOUNT_HIGH: 'The quoted price has a high discount to the reference price.',
  IMPACT_HIGH: 'The estimated price impact is high.',
  REFERENCE_SPREAD: 'The reference bid and ask are unusually far apart.',
  TRADING_HALT: 'Trading in the underlying is halted.',
  ISSUER_SESSION_CLOSED: 'The issuer trading session is closed.',
  ONDO_COMPLIANCE_CHECKED_ON_TRANSFER: 'Ondo transfer restrictions are checked on-chain. The exact swap simulation for the connected wallet must pass before sending.',
};

export function quoteFlagMessage(flag: string) {
  return Object.hasOwn(quoteFlagMessages, flag) ? quoteFlagMessages[flag] : 'Check the issuer details before trading.';
}

export function quoteFailure(error: unknown, side: 'buy' | 'sell') {
  if (error instanceof ApiError && error.code === 'AMOUNT_TOO_LARGE') {
    const limit = /max\s+(\d+(?:\.\d+)?)\s+USD/i.exec(error.message)?.[1];
    return { field: true, retry: false, message: `Trade value exceeds ${limit ? `$${decimal(limit)}` : 'the trading limit'}. Reduce the ${side === 'sell' ? 'shares to sell' : 'USDG amount'} and try again.` };
  }
  if (error instanceof ApiError && error.code === 'AMOUNT_TOO_SMALL') {
    return { field: true, retry: false, message: side === 'buy' && /^minimum 1 USD$/i.test(error.message) ? 'Enter at least 1 USDG.' : `Amount is too small. Increase the ${side === 'sell' ? 'shares to sell' : 'USDG amount'} and try again.` };
  }
  if (error instanceof ApiError && error.code === 'IMPACT_TOO_HIGH') {
    return { field: true, retry: false, message: `This amount would move the price too much. Reduce the ${side === 'sell' ? 'shares to sell' : 'USDG amount'}.` };
  }
  if (error instanceof ApiError && error.code === 'BAD_REQUEST' && /amount/i.test(error.message)) {
    return { field: true, retry: false, message: 'Enter a valid amount.' };
  }
  if (error instanceof ApiError && ['QUOTE_EXPIRED', 'TRADING_HALT', 'REFERENCE_UNAVAILABLE', 'REFERENCE_SPREAD', 'UNSAFE_MINIMUM'].includes(error.code)) {
    return { field: false, retry: true, message: quoteRefusalMessage(error.code) };
  }
  const retry = !(error instanceof ApiError) || error.status === 429 || error.status >= 500;
  return { field: false, retry, message: error instanceof ApiError && error.status === 451 ? 'Trading is not offered in your region.' : retry ? 'Quote unavailable. Try refreshing the quote.' : 'No quote for this amount. Check the amount or try another asset.' };
}

export function eligibilityMessage(eligibility: Eligibility | null, error: string, routingEnabled: boolean, wallet: boolean) {
  if (error) return error;
  if (!routingEnabled) return 'Trading is unavailable.';
  if (!eligibility) return 'Checking eligibility…';
  if (!eligibility.routingEnabled) return 'Trading is unavailable.';
  if (eligibility.paused) return 'Trading is temporarily paused.';
  if (!wallet && (eligibility.testerMode || !eligibility.regionKnown)) return 'Connect your wallet to check whether you can trade.';
  if (eligibility.testerMode && eligibility.testerApproved === false) return 'Trading isn’t enabled for this wallet. Connect an approved wallet to trade.';
  if (!eligibility.regionKnown) return 'Your region could not be determined.';
  if (eligibility.regionExcluded) return 'Trading is not offered in your region.';
  if (!eligibility.legalSignOffCoversRegion) return 'Trading isn’t available in your region yet.';
  if (!eligibility.canTrade) return 'Trading is unavailable.';
  return wallet ? 'You can trade. Eligibility is checked again before signing.' : 'Connect your wallet to continue.';
}

export function compactDecimal(value: string, places = 6) {
  const parts = value.split('.');
  if (parts.length !== 2 || parts[1].length <= places || /e/i.test(value)) return value;
  const kept = parts[1].slice(0, places).replace(/0+$/, '');
  const truncated = /[1-9]/.test(parts[1].slice(places));
  return `${truncated ? '≈' : ''}${parts[0]}${kept ? `.${kept}` : ''}`;
}

export function shareEquivalent(shares: string, ticker: string) {
  const amount = compactDecimal(decimal(shares), 8);
  return `${amount === '≈0' ? '<0.00000001' : amount} ${ticker} ${amount === '1' ? 'share' : 'shares'}`;
}

export function relativeAge(timestamp: string | null | undefined, now = Date.now()) {
  const time = timestamp ? Date.parse(timestamp) : NaN;
  if (!Number.isFinite(time)) return 'time unavailable';
  const future = time > now;
  const seconds = Math.floor(Math.abs(now - time) / 1000);
  const value = seconds < 60 ? `${seconds}s` : seconds < 3600 ? `${Math.floor(seconds / 60)}m` : seconds < 86400 ? `${Math.floor(seconds / 3600)}h` : `${Math.floor(seconds / 86400)}d`;
  return future ? `in ${value}` : `${value} ago`;
}

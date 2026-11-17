import { ApiError, type Eligibility } from '../../../src/client';
import { decimal, errorMessage } from '../live';

export type QuoteFailure = { field: boolean; retry: boolean; message: string };

const quoteFlagMessages: Record<string, string> = {
  CORPORATE_ACTION_PENDING: 'A corporate action affecting conversion is pending.',
  REFERENCE_STALE: 'The reference price is stale.',
  REFERENCE_UNAVAILABLE: 'The reference price is unavailable.',
  PREMIUM_HIGH: 'The quoted price has a high premium to the reference price.',
  DISCOUNT_HIGH: 'The quoted price has a high discount to the reference price.',
  IMPACT_HIGH: 'The estimated price impact is high.',
  TRADING_HALT: 'Trading in the underlying is halted.',
  ISSUER_SESSION_CLOSED: 'The issuer trading session is closed.',
  ONDO_COMPLIANCE_CHECKED_ON_TRANSFER: 'Ondo transfer restrictions are checked on-chain. The exact swap simulation for the connected wallet must pass before sending.',
};

export function quoteFlagMessage(flag: string) {
  return Object.hasOwn(quoteFlagMessages, flag) ? quoteFlagMessages[flag] : flag;
}

export function quoteFailure(error: unknown, side: 'buy' | 'sell') {
  if (error instanceof ApiError && error.code === 'AMOUNT_TOO_LARGE') {
    const limit = /max\s+(\d+(?:\.\d+)?)\s+USD/i.exec(error.message)?.[1];
    return { field: true, retry: false, message: `Trade value exceeds ${limit ? `$${decimal(limit)}` : 'the server limit'}. Reduce the ${side === 'sell' ? 'shares to sell' : 'USDG amount'} and try again.` };
  }
  if (error instanceof ApiError && error.code === 'AMOUNT_TOO_SMALL') {
    return { field: true, retry: false, message: `Amount is too small. ${error.message} Increase the ${side === 'sell' ? 'shares to sell' : 'USDG amount'} and try again.` };
  }
  if (error instanceof ApiError && error.code === 'IMPACT_TOO_HIGH') {
    return { field: true, retry: false, message: `Price impact is too high. ${error.message} Reduce the ${side === 'sell' ? 'shares to sell' : 'USDG amount'}.` };
  }
  if (error instanceof ApiError && error.code === 'BAD_REQUEST' && /amount/i.test(error.message)) {
    return { field: true, retry: false, message: `Enter a valid amount. ${error.message}` };
  }
  const retry = !(error instanceof ApiError) || error.status === 429 || error.status >= 500;
  return { field: false, retry, message: `Quote unavailable: ${errorMessage(error)}${retry ? ' Try refreshing the quote.' : ''}` };
}

export function eligibilityMessage(eligibility: Eligibility | null, error: string, routingEnabled: boolean, wallet: boolean) {
  if (error) return error;
  if (!routingEnabled) return 'Routing is disabled.';
  if (!eligibility) return 'Checking eligibility…';
  if (!eligibility.routingEnabled) return 'Routing is disabled.';
  if (eligibility.paused) return 'Execution is paused by the operator.';
  if (eligibility.testerMode && !wallet) return 'Connect a wallet to check tester eligibility.';
  if (eligibility.testerMode && eligibility.testerApproved === false) return 'This wallet is not approved for tester access.';
  if (!eligibility.regionKnown) return 'Your region could not be determined.';
  if (eligibility.regionExcluded) return 'Trading is not offered in your region.';
  if (!eligibility.legalSignOffCoversRegion) return 'Legal sign-off does not cover your region.';
  if (!eligibility.canTrade) return 'The server reports that trading is unavailable.';
  return wallet ? 'Server reports eligible; eligibility is checked again at build.' : 'Server reports eligible. Connect a wallet to continue; eligibility is checked again at build.';
}

export function compactDecimal(value: string) {
  const parts = value.split('.');
  if (parts.length !== 2 || parts[1].length <= 6 || /e/i.test(value)) return value;
  const kept = parts[1].slice(0, 6).replace(/0+$/, '');
  const truncated = /[1-9]/.test(parts[1].slice(6));
  return `${truncated ? '≈' : ''}${parts[0]}${kept ? `.${kept}` : ''}`;
}

export function relativeAge(timestamp: string | null | undefined, now = Date.now()) {
  const time = timestamp ? Date.parse(timestamp) : NaN;
  if (!Number.isFinite(time)) return 'time unavailable';
  const future = time > now;
  const seconds = Math.floor(Math.abs(now - time) / 1000);
  const value = seconds < 60 ? `${seconds}s` : seconds < 3600 ? `${Math.floor(seconds / 60)}m` : seconds < 86400 ? `${Math.floor(seconds / 3600)}h` : `${Math.floor(seconds / 86400)}d`;
  return future ? `in ${value}` : `${value} ago`;
}

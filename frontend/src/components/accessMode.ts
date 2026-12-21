import type { ApiConfig } from '../../../src/client';

// Presentation only. The service rechecks eligibility for every trade.
export function accessMode(config?: ApiConfig | null) {
  if (config === undefined || config?.mode === 'data') return 'data';
  if (!config || config.mode !== 'trade') return 'unknown';
  return config.routingEnabled === true && config.testerMode === false ? 'routed' : 'closed';
}

// No deep-link parameters, search text, draft amounts, wallets or return URLs cross origins.
export function tradingLink(config: ApiConfig | null | undefined, origin: string) {
  if (accessMode(config) === 'routed') return '/dashboard/compare';
  if (config?.mode !== 'data' || config.chainId !== 4663 || config.routingEnabled !== false || config.testerMode !== false) return null;
  if (origin !== 'https://kerbfi.com' && origin !== 'https://www.kerbfi.com') return null;
  return 'https://trade.kerbfi.com/dashboard/compare';
}

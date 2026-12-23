import { createKerbClient, type ApiConfig, type KerbClient } from '../../src/client';
import { assertTradingConfig } from './dashboard/tradeGuard';
import { checkMinimum } from './dashboard/checkMinimum';

const tradingOrigin = 'https://trade.kerbfi.com';
const mainOrigin = 'https://kerbfi.com';

export function isMainTradingSite(origin = typeof window === 'undefined' ? '' : window.location.origin) {
  return origin === mainOrigin || origin === 'https://www.kerbfi.com';
}

// The separate deployment owns every piece of a transaction, starting with its quote.
// The main server never receives signed requests and retains its market history and catalog.
export function customerSession(origin: string, request: typeof fetch = fetch) {
  const local = createKerbClient('', request);
  const remoteFetch = Object.assign((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (typeof input !== 'string' || new URL(input).origin !== tradingOrigin) throw new Error('Unknown trading service.');
    return request(input, { ...init, credentials: 'omit', cache: 'no-store', redirect: 'error',
      referrerPolicy: 'no-referrer', mode: 'cors' });
  }, { preconnect: request.preconnect }) as typeof fetch;
  const remote = createKerbClient(tradingOrigin, remoteFetch);
  let target: KerbClient | undefined;
  let pending: Promise<ApiConfig> | undefined;
  let comparisonOnly = false;
  let fallbackTokenCa: string | undefined;
  let localAssistant = false;

  async function remoteConfig() {
    const config = await remote.config();
    assertTradingConfig(config);
    if (config.mode !== 'trade' || config.testerMode || !config.receiptSigner) {
      throw new Error('Public trading is unavailable.');
    }
    // Only the same-origin information service can enable the read-only assistant.
    const { kerbAi: _remoteFlag, ...trading } = config;
    return { ...trading, ...(!config.tokenCa && fallbackTokenCa ? { tokenCa: fallbackTokenCa } : {}),
      ...(localAssistant ? { kerbAi: true as const } : {}) };
  }

  async function select() {
    const site = await local.config();
    fallbackTokenCa = site.tokenCa;
    localAssistant = site.mode === 'data' && site.kerbAi === true;
    if (isMainTradingSite(origin) && site.customerTrading === true && site.mode === 'data' &&
        !site.routingEnabled && !site.testerMode && site.chainId === 4663) {
      try {
        const config = await remoteConfig();
        target = remote;
        return config;
      } catch {
        // A cold-start outage allows price comparisons only. Never retry a write on another host.
      }
    }
    comparisonOnly = site.mode === 'data';
    target = local;
    return site;
  }

  function config(): Promise<ApiConfig> {
    if (target) return target === remote ? remoteConfig() : local.config();
    return pending ??= select().finally(() => { pending = undefined; });
  }
  async function selected() {
    if (!target) await config();
    if (!target) throw new Error('Could not verify the trading service.');
    return target;
  }
  async function trade() {
    const api = await selected();
    if (comparisonOnly) throw new Error('Trading is unavailable on this connection.');
    return api;
  }
  const client: KerbClient = {
    ...local, config,
    assets: async () => (await selected()).assets(),
    quote: async (...args) => checkMinimum(await (await selected()).quote(...args)),
    eligibility: async (...args) => (await selected()).eligibility(...args),
    attestation: async (...args) => (await trade()).attestation(...args),
    build: async (...args) => (await trade()).build(...args),
    refresh: async (...args) => (await trade()).refresh(...args),
    finalize: async (...args) => (await trade()).finalize(...args),
    report: async (...args) => (await trade()).report(...args),
    buildStatus: async (...args) => (await trade()).buildStatus(...args),
    receipt: async (...args) => (await trade()).receipt(...args),
  };
  return client;
}
export const customer = customerSession(typeof window === 'undefined' ? '' : window.location.origin);

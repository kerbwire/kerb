import { createPublicClient, defineChain, http, type PublicClient } from 'viem';
import { bsc as bscChain, mainnet } from 'viem/chains';
import { env } from '../config/env';
import { RHC_CHAIN_ID, RHC_PUBLIC_RPC_URL } from '../config/constants';

export const robinhoodChain = defineChain({
  id: RHC_CHAIN_ID,
  name: 'Robinhood Chain',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [RHC_PUBLIC_RPC_URL] } },
});

let rhc: PublicClient | undefined;
let eth: PublicClient | undefined;

export function rhcClient(): PublicClient {
  if (!rhc) {
    rhc = createPublicClient({
      chain: robinhoodChain,
      // Public dRPC accepts these eth_call requests individually but rejects quote batches.
      transport: http(env().RHC_RPC_URL, { retryCount: 3, retryDelay: 400 }),
    }) as PublicClient;
  }
  return rhc;
}

export function ethClient(): PublicClient {
  if (!eth) {
    eth = createPublicClient({ chain: mainnet, transport: http(env().ETH_RPC_URL, { retryCount: 3 }) }) as PublicClient;
  }
  return eth;
}

let bsc: PublicClient | undefined;
export function bscClient(): PublicClient {
  if (!bsc) {
    bsc = createPublicClient({ chain: bscChain, transport: http(env().BSC_RPC_URL, { retryCount: 3 }) }) as PublicClient;
  }
  return bsc;
}

// Give grouped comparison reads their own time budget. A slow provider must not
// hold the board for four ten-second attempts or outlive its price snapshot.
export function comparisonOracleClient(network: 'bsc' | 'ethereum'): PublicClient {
  const bnb = network === 'bsc';
  return createPublicClient({
    chain: bnb ? bscChain : mainnet,
    transport: http(bnb ? env().BSC_RPC_URL : env().ETH_RPC_URL, {
      retryCount: 0, timeout: 3_000,
    }),
  }) as PublicClient;
}

/** Test hook: swap in a client (e.g. pointed at a fork). */
export function setRhcClientForTests(c: PublicClient) {
  rhc = c;
}

import { createWalletClient, custom, decodeFunctionData, defineChain, defineTransactionRequest, getAddress, isAddress, toHex, type Address, type EIP1193Provider, type Hex } from 'viem';
import { universalRouterAbi } from '../../src/chain/abis';
import type { ApiConfig } from '../../src/client';

export type { EIP1193Provider } from 'viem';
export interface WalletSession { address: string; chainId: number; provider: EIP1193Provider }

export class WalletSessionChangedError extends Error {}
export class SwapDeadlineError extends Error {}

export function assertSwapDeadline(data: Hex): void {
  let deadline: bigint | undefined;
  try {
    const decoded = decodeFunctionData({ abi: universalRouterAbi, data });
    if (decoded.functionName === 'execute' && decoded.args.length === 3) deadline = decoded.args[2];
  } catch {
    throw new SwapDeadlineError('Swap calldata could not be decoded. Obtain a fresh quote and build, then review the newly finalized transaction.');
  }
  if (deadline === undefined || deadline <= BigInt(Math.floor(Date.now() / 1000))) {
    throw new SwapDeadlineError('Swap deadline is missing or expired. Obtain a fresh quote and build, then review the newly finalized transaction.');
  }
}

function walletClient(provider: EIP1193Provider) {
  return createWalletClient({ transport: custom(provider) });
}

export async function connectWallet(config: ApiConfig): Promise<WalletSession> {
  const provider = (globalThis as typeof globalThis & { ethereum?: EIP1193Provider }).ethereum;
  if (!provider) throw new Error('No injected wallet was found.');
  const client = walletClient(provider);
  const accounts = await client.requestAddresses();
  if (!accounts[0] || !isAddress(accounts[0])) throw new Error('The wallet did not provide an account.');
  const chainId = await client.getChainId();
  if (chainId !== config.chainId) throw new Error(`Switch your wallet to ${config.chainName} (chain ${config.chainId}).`);
  return { address: getAddress(accounts[0]), chainId, provider };
}

export async function ensureSession(session: WalletSession, config: ApiConfig): Promise<void> {
  const client = walletClient(session.provider);
  const [accounts, chainId] = await Promise.all([client.getAddresses(), client.getChainId()]);
  if (!accounts[0] || !isAddress(accounts[0]) || getAddress(accounts[0]) !== getAddress(session.address)) {
    throw new WalletSessionChangedError('Wallet account changed or disconnected. Reconnect before continuing.');
  }
  if (chainId !== config.chainId || chainId !== session.chainId) {
    throw new WalletSessionChangedError('Wallet network changed. Reconnect on the required chain.');
  }
}
export async function signTypedData(session: WalletSession, config: ApiConfig, data: Record<string, unknown>): Promise<Hex> {
  await ensureSession(session, config);
  const client = walletClient(session.provider);
  // The caller validates the two supported typed-data shapes before reaching viem.
  const signature = await client.signTypedData({ ...data, account: session.address } as Parameters<typeof client.signTypedData>[0]);
  await ensureSession(session, config);
  return signature;
}

export async function sendTransaction(session: WalletSession, config: ApiConfig, tx: { from: string; to: string; data: string; value: string; chainId: number; gas?: string | null }): Promise<Hex> {
  await ensureSession(session, config);
  if (tx.chainId !== config.chainId || getAddress(tx.from) !== getAddress(session.address)) throw new Error('Transaction account or network does not match the connected wallet.');
  if (getAddress(tx.to) === getAddress(config.router)) assertSwapDeadline(tx.data as Hex);
  const chain = defineChain({
    id: config.chainId, name: config.chainName,
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [config.rpcUrl] } },
    formatters: { transactionRequest: defineTransactionRequest({ format: () => ({ chainId: toHex(config.chainId) }) }) },
  });
  return createWalletClient({ chain, transport: custom(session.provider) }).sendTransaction({ account: session.address as Address, chain, to: getAddress(tx.to), data: tx.data as Hex, value: BigInt(tx.value), ...(tx.gas ? { gas: BigInt(tx.gas) } : {}) });
}

export function isWalletRejection(error: unknown): boolean {
  let current: unknown = error;
  for (let i = 0; i < 5 && current && typeof current === 'object'; i++) {
    const value = current as { code?: unknown; name?: unknown; cause?: unknown };
    if (value.code === 4001 || value.name === 'UserRejectedRequestError') return true;
    current = value.cause;
  }
  return false;
}

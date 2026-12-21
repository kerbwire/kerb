import { createWalletClient, custom, decodeFunctionData, defineChain, defineTransactionRequest, getAddress, isAddress, toHex, type Address, type EIP1193Parameters, type EIP1193Provider, type EIP1474Methods, type Hex } from 'viem';
import { universalRouterAbi } from '../../src/chain/abis';
import type { ApiConfig } from '../../src/client';

export type { EIP1193Provider } from 'viem';
export interface WalletSession { address: string; chainId: number; provider: EIP1193Provider; walletName?: string; walletIcon?: string; isActive?: () => boolean }

export class WalletSessionChangedError extends Error {}
export class SwapDeadlineError extends Error {}
export class SwapSimulationError extends Error {}

export function getSwapDeadline(data: Hex): bigint | undefined {
  try {
    const decoded = decodeFunctionData({ abi: universalRouterAbi, data });
    return decoded.functionName === 'execute' && decoded.args.length === 3 ? decoded.args[2] : undefined;
  } catch {
    throw new SwapDeadlineError('Swap calldata could not be decoded. Obtain a fresh quote and build, then review the newly finalized transaction.');
  }
}

export function assertSwapDeadline(data: Hex): void {
  const deadline = getSwapDeadline(data);
  if (deadline === undefined || deadline <= BigInt(Math.floor(Date.now() / 1000))) {
    throw new SwapDeadlineError('Swap deadline is missing or expired. Obtain a fresh quote and build, then review the newly finalized transaction.');
  }
}

function walletClient(provider: EIP1193Provider) {
  return createWalletClient({ transport: custom(provider) });
}

async function withActiveWallet<T>(session: WalletSession, action: (provider: { request: (args: EIP1193Parameters<EIP1474Methods>) => Promise<unknown> }) => Promise<T>, swapData?: Hex, config?: ApiConfig): Promise<T> {
  let blocked: WalletSessionChangedError | SwapDeadlineError | SwapSimulationError | undefined, delivered = false;
  const provider = { request: async (args: EIP1193Parameters<EIP1474Methods>) => {
    if (blocked && !delivered) throw blocked;
    if (args.method === 'eth_sendTransaction' || args.method === 'wallet_sendTransaction' || args.method === 'eth_signTypedData_v4') {
      if (swapData && delivered && args.method === 'wallet_sendTransaction') throw new Error('The swap request result is uncertain. Check your wallet before taking further action; do not send again.');
      if (session.isActive && !session.isActive()) {
        blocked = new WalletSessionChangedError('Wallet disconnected. Reconnect before continuing.');
        throw blocked;
      }
      if (swapData && args.method !== 'eth_signTypedData_v4') {
        try { assertSwapDeadline(swapData); }
        catch (error) {
          if (error instanceof SwapDeadlineError) blocked = error;
          throw error;
        }
      }
      if (swapData && config && args.method !== 'eth_signTypedData_v4' && !delivered) {
        const { from, to, value, data, gas } = args.params[0];
        try {
          const result = await session.provider.request({ method: 'eth_call', params: [{ from, to, value, data, ...(gas === undefined ? {} : { gas }) }, 'latest'] });
          if (typeof result !== 'string' || !/^0x(?:[0-9a-fA-F]{2})*$/.test(result)) throw new Error('Malformed eth_call response');
        } catch (error) {
          const pending: unknown[] = [error];
          let tooLittleReceived = false;
          for (let i = 0; i < pending.length && i < 24; i++) {
            const item = pending[i];
            if (typeof item === 'string' && /^0x8b063d73[0-9a-f]{128}$/i.test(item)) tooLittleReceived = true;
            else if (item && typeof item === 'object') {
              const value = item as { data?: unknown; cause?: unknown; error?: unknown; originalError?: unknown };
              pending.push(value.data, value.cause, value.error, value.originalError);
            }
          }
          blocked = new SwapSimulationError(tooLittleReceived
            ? 'The price moved below your reviewed minimum. No swap was sent. Obtain a fresh quote and review a new build.'
            : 'The current swap simulation failed or could not be completed. No swap was sent. Check the wallet network and obtain a fresh quote before reviewing a new build.', { cause: error });
          throw blocked;
        }
        try {
          await ensureSession(session, config);
          assertSwapDeadline(swapData);
        } catch (error) {
          blocked = error instanceof WalletSessionChangedError || error instanceof SwapDeadlineError
            ? error
            : new SwapSimulationError('The wallet session could not be checked after simulation. No swap was sent. Check the wallet connection before continuing.', { cause: error });
          throw blocked;
        }
        if (session.isActive && !session.isActive()) {
          blocked = new WalletSessionChangedError('Wallet disconnected. Reconnect before continuing.');
          throw blocked;
        }
      }
      delivered = true;
    }
    return session.provider.request(args);
  } };
  try { return await action(provider); }
  catch (error) {
    if (blocked && !delivered) throw blocked;
    throw error;
  }
}

export async function connectWallet(config: ApiConfig, provider: EIP1193Provider): Promise<WalletSession> {
  const client = walletClient(provider);
  const accounts = await client.requestAddresses();
  if (!accounts[0] || !isAddress(accounts[0])) throw new Error('The wallet did not provide an account.');
  const chainId = await client.getChainId();
  if (chainId !== config.chainId) throw new Error(`Switch your wallet to ${config.chainName} (chain ${config.chainId}).`);
  return { address: getAddress(accounts[0]), chainId, provider };
}

export async function ensureSession(session: WalletSession, config: ApiConfig): Promise<void> {
  if (session.isActive && !session.isActive()) throw new WalletSessionChangedError('Wallet disconnected. Reconnect before continuing.');
  const client = walletClient(session.provider);
  const [accounts, chainId] = await Promise.all([client.getAddresses(), client.getChainId()]);
  if (session.isActive && !session.isActive()) throw new WalletSessionChangedError('Wallet disconnected. Reconnect before continuing.');
  if (!accounts[0] || !isAddress(accounts[0]) || getAddress(accounts[0]) !== getAddress(session.address)) {
    throw new WalletSessionChangedError('Wallet account changed or disconnected. Reconnect before continuing.');
  }
  if (chainId !== config.chainId || chainId !== session.chainId) {
    throw new WalletSessionChangedError('Wallet network changed. Reconnect on the required chain.');
  }
}
export async function signTypedData(session: WalletSession, config: ApiConfig, data: Record<string, unknown>): Promise<Hex> {
  await ensureSession(session, config);
  if (session.isActive && !session.isActive()) throw new WalletSessionChangedError('Wallet disconnected. Reconnect before continuing.');
  const signature = await withActiveWallet(session, provider => {
    const client = createWalletClient({ transport: custom(provider) });
    // The caller validates the two supported typed-data shapes before reaching viem.
    return client.signTypedData({ ...data, account: session.address } as Parameters<typeof client.signTypedData>[0]);
  });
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
  if (session.isActive && !session.isActive()) throw new WalletSessionChangedError('Wallet disconnected. Reconnect before continuing.');
  try {
    return await withActiveWallet(session, provider => createWalletClient({ chain, transport: custom(provider) }).sendTransaction({ account: session.address as Address, chain, to: getAddress(tx.to), data: tx.data as Hex, value: BigInt(tx.value), ...(tx.gas ? { gas: BigInt(tx.gas) } : {}) }), getAddress(tx.to) === getAddress(config.router) ? tx.data as Hex : undefined, config);
  } catch (error) {
    if (error instanceof WalletSessionChangedError || error instanceof SwapDeadlineError || error instanceof SwapSimulationError) throw error;
    if (isWalletRejection(error)) throw Object.assign(new Error('Wallet request rejected.'), { code: 4001 });
    throw new Error('The transaction result is uncertain. Check your wallet and the original transaction hash before taking further action; do not send again.');
  }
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

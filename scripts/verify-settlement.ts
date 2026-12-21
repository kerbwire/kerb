// Independent post-trade read. Receives the wallet review and signed receipt via private stdin.
// No account, private keys, database, write methods, order creation or recovery traffic.
import { Decimal } from 'decimal.js';
import { createPublicClient, getAddress, http, isAddress, type Address, type Hex, type PublicClient } from 'viem';
import { z } from 'zod';
import { payloadHash } from '../src/build/encode';
import { verifyReceipt, type SignedReceipt } from '../src/client';
import { ADDR, RHC_CHAIN_ID } from '../src/config/constants';
import { getRegistry, listingId } from '../src/config/registry';
import { feeOf } from '../src/normalize/units';
import { reconcile } from '../src/tracker/tracker';
import { endpoint } from './trade-preflight';

const addr = z.string().refine(v => isAddress(v) && !/^0x0{40}$/i.test(v)).transform(v => getAddress(v));
const hash = z.string().regex(/^0x[a-fA-F0-9]{64}$/).transform(v => v.toLowerCase() as Hex);
const amount = z.string().regex(/^[1-9]\d{0,77}$/).refine(v => BigInt(v) < (1n << 256n));
const review = z.object({
  signer: addr, wallet: addr, txHash: hash, payloadHash: hash, listingId: z.string().max(80),
  side: z.enum(['buy', 'sell']), totalIn: amount, minOut: amount,
  feeBps: z.number().int().min(0).max(100), feeRecipient: addr.nullable(),
}).strict();
type Reads = Pick<PublicClient, 'getChainId' | 'getBlock' | 'getTransaction' | 'getTransactionReceipt' | 'getBlockNumber'>;
const same = (a: string | null, b: Address) => !!a && getAddress(a) === b;
function requireMatch(ok: unknown, category: string): asserts ok {
  if (!ok) throw new Error(category);
}

export async function verifySettlement(input: unknown, chain: Reads) {
  const pair = z.object({ expected: review, receipt: z.unknown() }).strict().parse(input);
  const e = pair.expected;
  const r = pair.receipt as SignedReceipt;
  requireMatch(await verifyReceipt(r, e.signer), 'signature');
  const b = r.body;
  requireMatch(b.status === 'settled' && b.actual && !b.actual.issues.length && b.chainId === RHC_CHAIN_ID &&
    b.txHash.toLowerCase() === e.txHash && b.payloadHash?.toLowerCase() === e.payloadHash && same(b.wallet, e.wallet) &&
    e.wallet !== e.signer && b.side === e.side && b.quoted.totalIn === e.totalIn && b.quoted.minOut === e.minOut &&
    b.listing.id === e.listingId, 'wallet review');
  requireMatch(b.fee.bps === e.feeBps && same(b.fee.token, ADDR.usdg) &&
    (e.feeBps === 0 ? !e.feeRecipient && !b.fee.recipient && b.fee.amount === '0' :
      e.feeRecipient && e.feeRecipient !== e.wallet && e.feeRecipient !== e.signer && same(b.fee.recipient, e.feeRecipient)), 'fee');
  const ticker = getRegistry().tickers.find(t => t.ticker === b.ticker);
  const listing = ticker?.listings.find(l => listingId(l) === e.listingId);
  requireMatch(listing?.verified && b.issuer === listing.issuer && b.listing.symbol === listing.symbol &&
    same(b.listing.address, getAddress(listing.address)), 'listing');
  const tokenIn = e.side === 'buy' ? ADDR.usdg : getAddress(listing.address);
  const tokenOut = e.side === 'buy' ? getAddress(listing.address) : ADDR.usdg;
  requireMatch(same(b.tokenIn, tokenIn) && same(b.tokenOut, tokenOut), 'tokens');

  // All local checks precede the five network reads. Only the transaction hash and block number leave this process.
  requireMatch(await chain.getChainId() === RHC_CHAIN_ID, 'network');
  const tx = await chain.getTransaction({ hash: e.txHash });
  requireMatch(tx.chainId === RHC_CHAIN_ID && tx.hash.toLowerCase() === e.txHash && same(tx.from, e.wallet) &&
    same(tx.to, ADDR.universalRouter) && tx.value === 0n && tx.input !== '0x' &&
    payloadHash({ chainId: RHC_CHAIN_ID, from: e.wallet, to: ADDR.universalRouter, value: tx.value, data: tx.input }) === e.payloadHash, 'payload');
  const receipt = await chain.getTransactionReceipt({ hash: e.txHash });
  requireMatch(receipt.status === 'success' && receipt.transactionHash.toLowerCase() === e.txHash &&
    same(receipt.from, e.wallet) && same(receipt.to, ADDR.universalRouter) && receipt.blockNumber.toString() === b.blockNumber &&
    tx.blockHash === receipt.blockHash && tx.blockNumber === receipt.blockNumber && tx.transactionIndex === receipt.transactionIndex, 'inclusion');
  const block = await chain.getBlock({ blockNumber: receipt.blockNumber, includeTransactions: false });
  const head = await chain.getBlockNumber({ cacheTime: 0 });
  requireMatch(block.hash && block.hash === receipt.blockHash && block.number === receipt.blockNumber &&
    block.transactions[receipt.transactionIndex]?.toLowerCase() === e.txHash && head >= block.number + 1n, 'confirmations');
  requireMatch(receipt.gasUsed.toString() === b.gas.used && receipt.effectiveGasPrice.toString() === b.gas.effectiveGasPrice &&
    new Decimal(b.gas.ethPaid).times('1e18').eq((receipt.gasUsed * receipt.effectiveGasPrice).toString()), 'gas');
  const indexes = new Set<number>();
  for (const log of receipt.logs) {
    requireMatch(!log.removed && log.transactionHash?.toLowerCase() === e.txHash && log.blockHash === receipt.blockHash &&
      log.blockNumber === receipt.blockNumber && log.transactionIndex === receipt.transactionIndex &&
      log.logIndex !== null && Number.isSafeInteger(log.logIndex) && log.logIndex >= 0 && !indexes.has(log.logIndex), 'log identity');
    indexes.add(log.logIndex);
  }
  const actual = reconcile({
    user: e.wallet, tokenIn, tokenOut, side: e.side, totalIn: e.totalIn, minOut: e.minOut,
    feeBps: e.feeBps, feeRecipient: e.feeRecipient, feeRaw: feeOf(BigInt(e.totalIn), e.feeBps).toString(),
  }, receipt.logs);
  requireMatch(actual.ok && actual.amountIn === e.totalIn && actual.amountIn === b.actual.amountIn &&
    actual.amountOut === b.actual.amountOut && actual.feeTransferred === b.fee.amount, 'token movements');
  return { confirmations: head - block.number + 1n };
}

async function main() {
  const url = process.env.RHC_RPC_URL;
  if (!url || !endpoint(url, 'RHC_RPC_URL') || process.argv.length !== 2 || process.stdin.isTTY) throw new Error();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of Bun.stdin.stream()) {
    length += chunk.length;
    if (length > 131072) throw new Error();
    chunks.push(chunk);
  }
  const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const client = createPublicClient({ transport: http(url, { retryCount: 0, timeout: 8000, fetchOptions: { redirect: 'error' } }) });
  await verifySettlement(input, client);
  console.log('PASS signed receipt, approved payload, block membership, two or more confirmations, gas, fees and token movements. Finality remains separate.');
}

if (import.meta.main) main().catch(() => {
  console.error('UNVERIFIED settlement. Check the private wallet review, original hash, signature, chain evidence and dRPC availability. Never resend to obtain a receipt.');
  process.exitCode = 1;
});

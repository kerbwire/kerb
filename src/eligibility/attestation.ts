/**
 * Wallet-signed region declaration (EIP-712). Stores only a hash of the signature, never identity.
 * Verified with ERC-1271/6492 support via publicClient.verifyTypedData, so smart wallets work too.
 */
import { getAddress, keccak256, recoverTypedDataAddress, type Address, type Hex } from 'viem';
import { randomUUID } from 'node:crypto';
import { rhcClient } from '../chain/clients';
import { RHC_CHAIN_ID } from '../config/constants';
import { RULES_VERSION } from './rules';

export const ATTESTATION_TTL_S = 30 * 24 * 3600;

export const ATTESTATION_DOMAIN = { name: 'Kerb', version: '1', chainId: RHC_CHAIN_ID } as const;
export const ATTESTATION_TYPES = {
  KerbAttestation: [
    { name: 'wallet', type: 'address' },
    { name: 'country', type: 'string' },
    { name: 'notUSPerson', type: 'bool' },
    { name: 'notInExcludedJurisdiction', type: 'bool' },
    { name: 'rulesVersion', type: 'string' },
    { name: 'issuedAt', type: 'uint256' },
    { name: 'expiresAt', type: 'uint256' },
    { name: 'nonce', type: 'string' },
  ],
} as const;

export interface AttestationMessage {
  wallet: Address;
  country: string;
  notUSPerson: boolean;
  notInExcludedJurisdiction: boolean;
  rulesVersion: string;
  issuedAt: bigint;
  expiresAt: bigint;
  nonce: string;
}

export function attestationTypedData(wallet: Address, country: string) {
  const now = BigInt(Math.floor(Date.now() / 1000));
  const message: AttestationMessage = {
    wallet: getAddress(wallet),
    country: country.toUpperCase(),
    notUSPerson: true,
    notInExcludedJurisdiction: true,
    rulesVersion: RULES_VERSION,
    issuedAt: now,
    expiresAt: now + BigInt(ATTESTATION_TTL_S),
    nonce: randomUUID(),
  };
  return { domain: ATTESTATION_DOMAIN, types: ATTESTATION_TYPES, primaryType: 'KerbAttestation' as const, message };
}

export class AttestationError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

export async function verifyAttestation(msg: AttestationMessage, signature: Hex, expectWallet: Address): Promise<{ hash: Hex }> {
  const now = BigInt(Math.floor(Date.now() / 1000));
  if (getAddress(msg.wallet) !== getAddress(expectWallet)) throw new AttestationError('ATTESTATION_WALLET_MISMATCH', 'declaration was made for a different wallet');
  if (!msg.notUSPerson || !msg.notInExcludedJurisdiction) throw new AttestationError('ATTESTATION_DECLINED', 'declaration not affirmed');
  if (msg.rulesVersion !== RULES_VERSION) throw new AttestationError('ATTESTATION_STALE_RULES', 'region rules changed; please sign again');
  if (BigInt(msg.expiresAt) <= now) throw new AttestationError('ATTESTATION_EXPIRED', 'declaration expired; please sign again');
  if (msg.expiresAt <= msg.issuedAt || msg.expiresAt - msg.issuedAt > BigInt(ATTESTATION_TTL_S) || msg.issuedAt > now + 300n) throw new AttestationError('ATTESTATION_INVALID', 'bad validity window');
  const typed = {
    domain: ATTESTATION_DOMAIN, types: ATTESTATION_TYPES, primaryType: 'KerbAttestation' as const,
    message: { ...msg, issuedAt: BigInt(msg.issuedAt), expiresAt: BigInt(msg.expiresAt) },
  };
  // EOAs: plain ECDSA recovery (no network). Smart wallets: ERC-1271 / ERC-6492 via the chain.
  const recovered = await recoverTypedDataAddress({ ...typed, signature }).catch(() => null);
  const ok = (recovered && getAddress(recovered) === getAddress(expectWallet))
    || await rhcClient().verifyTypedData({ address: getAddress(expectWallet), ...typed, signature }).catch(() => false);
  if (!ok) throw new AttestationError('ATTESTATION_BAD_SIGNATURE', 'signature does not match the wallet');
  return { hash: keccak256(signature) };
}

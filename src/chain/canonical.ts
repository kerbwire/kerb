import { decodeAbiParameters, getAddress, parseAbi, type Address, type PublicClient } from 'viem';
import { RHC_CHAIN_ID } from '../config/constants';

// Historical notes conflict on these identities; a current on-chain read must confirm both.
const ROBINHOOD_BEACON = getAddress('0xe10b6f6B275de231345c20D14Ab812db62151b00');
const ROBINHOOD_IMPLEMENTATION = getAddress('0xb35490d6f9163DE4F80d88dc75c3516eb64C5aE2');
const BEACON_SLOT = '0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50';
const beaconAbi = parseAbi(['function implementation() view returns (address)']);

export async function assertRobinhoodCanonical(client: PublicClient, address: Address): Promise<{ beacon: Address; implementation: Address }> {
  const chainId = await client.getChainId();
  if (chainId !== RHC_CHAIN_ID) throw new Error(`Robinhood canonical check: chainId ${chainId} != ${RHC_CHAIN_ID}`);

  const [code, slot] = await Promise.all([
    client.getCode({ address }),
    client.getStorageAt({ address, slot: BEACON_SLOT }),
  ]);
  if (!code || code === '0x') throw new Error(`Robinhood token ${address} has no bytecode`);
  if (!slot || slot.length !== 66 || !/^0x0{24}/i.test(slot)) throw new Error(`Robinhood token ${address} has invalid beacon slot`);
  const beacon = getAddress(decodeAbiParameters([{ type: 'address' }], slot)[0]);
  if (beacon !== ROBINHOOD_BEACON) throw new Error(`Robinhood token ${address} has unexpected beacon ${beacon}`);

  const [beaconCode, implementation] = await Promise.all([
    client.getCode({ address: beacon }),
    client.readContract({ address: beacon, abi: beaconAbi, functionName: 'implementation' }),
  ]);
  if (!beaconCode || beaconCode === '0x') throw new Error(`Robinhood beacon ${beacon} has no bytecode`);
  const normalizedImplementation = getAddress(implementation);
  if (normalizedImplementation !== ROBINHOOD_IMPLEMENTATION) throw new Error(`Robinhood beacon ${beacon} has unexpected implementation ${normalizedImplementation}`);
  const implementationCode = await client.getCode({ address: normalizedImplementation });
  if (!implementationCode || implementationCode === '0x') throw new Error(`Robinhood implementation ${normalizedImplementation} has no bytecode`);
  return { beacon, implementation: normalizedImplementation };
}

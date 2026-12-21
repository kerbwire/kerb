import { getAddress, type Address } from 'viem';

/**
 * Robinhood Chain mainnet constants.
 * Every address here was checked against the live chain or the deployer's own docs on 4 Nov 2026
 * (see docs/STAGE1_FINDINGS.md). `scripts/verify-chain.ts` re-checks them before startup in production.
 */
export const RHC_CHAIN_ID = 4663;
export const RHC_PUBLIC_RPC_URL = 'https://robinhood.drpc.org';

export const ADDR = {
  /** Uniswap Universal Router 2.1.2 (Trading API default on 4663). */
  universalRouter: getAddress('0x204FAca1764B154221e35c0d20aBb3c525710498'),
  permit2: getAddress('0x000000000022D473030F116dDEE9F6B43aC78BA3'),
  v4PoolManager: getAddress('0x8366a39cc670b4001a1121b8f6a443a643e40951'),
  v4Quoter: getAddress('0x8dc178efb8111bb0973dd9d722ebeff267c98f94'),
  v4StateView: getAddress('0xf3334192d15450cdd385c8b70e03f9a6bd9e673b'),
  v3Factory: getAddress('0x1f7d7550b1b028f7571e69a784071f0205fd2efa'),
  v3QuoterV2: getAddress('0x33e885ed0ec9bf04ecfb19341582aadcb4c8a9e7'),
  /** USDG (Global Dollar), 6 decimals. The only payment token in the MVP. */
  usdg: getAddress('0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168'),
  /** Ondo "StablePair" v4 hook pairing Ondo GM tokens with Robinhood tokens (on Uniswap's routing allowlist). */
  ondoStablePairHook: getAddress('0xd061f665d1c4816787fceaa168fa66c59d3abcc0'),
  /** Ondo SyntheticSharesOracle on Ethereum mainnet: getSValue(asset) -> (sValue 1e18, paused). Covers a subset of assets. */
  ondoSharesOracleEth: getAddress('0x9BC39DB6fbB44B91a48b8D5A6C208B82B1741bE6'),
  /** Ondo SyntheticSharesOracle on BNB Chain. Covers every Ondo token Kerb lists; the primary sValue source. */
  ondoSharesOracleBsc: getAddress('0xF4Fd8a1B412633e10527454137A29Db7Aa35F15e'),
} as const satisfies Record<string, Address>;

export const USDG_DECIMALS = 6;

/** Universal Router special recipients (ActionConstants). */
export const MSG_SENDER = getAddress('0x0000000000000000000000000000000000000001');
export const ADDRESS_THIS = getAddress('0x0000000000000000000000000000000000000002');
export const ZERO_ADDRESS = getAddress('0x0000000000000000000000000000000000000000');

/** Universal Router command bytes (UR 2.1.2, contracts/libraries/Commands.sol). */
export const CMD = {
  V3_SWAP_EXACT_IN: 0x00,
  PERMIT2_TRANSFER_FROM: 0x02,
  SWEEP: 0x04,
  PAY_PORTION: 0x06,
  PERMIT2_PERMIT: 0x0a,
  V4_SWAP: 0x10,
} as const;

/** v4-periphery action bytes (src/libraries/Actions.sol). */
export const V4_ACTION = {
  SWAP_EXACT_IN_SINGLE: 0x06,
  SWAP_EXACT_IN: 0x07,
  SETTLE: 0x0b,
  SETTLE_ALL: 0x0c,
  TAKE: 0x0e,
  TAKE_ALL: 0x0f,
} as const;

/** Uniswap v4 dynamic-fee flag (pool fee field). */
export const V4_DYNAMIC_FEE_FLAG = 0x800000;

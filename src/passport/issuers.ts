/**
 * Static issuer profiles for token passports. Every statement here was verified on 4 Nov 2026.
 * Only sourced facts belong here: never add legal entity names, fees or terms that are not published by the issuer.
 *
 * A fact's `source` is the public page (or on-chain explorer page) that backs it. `null` means the fact was verified
 * but no public URL has been recorded for it yet; it must not be filled with a guess.
 */
import { ADDR } from '../config/constants';
import type { IssuerId } from '../config/registry';
import { ISSUER_EXCLUDED, RULES_VERSION } from '../eligibility/rules';

export type FactTopic = 'token_model' | 'mint_redeem' | 'data_api' | 'price_feed' | 'oracle' | 'compliance' | 'venue';

export interface Fact {
  topic: FactTopic;
  text: string;
  source: string | null;
}

export interface IssuerProfile {
  issuer: IssuerId;
  name: string;
  tokenModel: Fact;
  /** Everything else worth knowing before holding the token, in reading order. */
  facts: Fact[];
  /** Kerb's working restricted list for this issuer, referenced from the region rules (not copied). */
  restrictedRegions: { countries: readonly string[]; rulesVersion: string; note: string };
  rightsNote: string;
  docs: { title: string; url: string }[];
  verifiedOn: string;
}

export const VERIFIED_ON = '2026-11-04';

export const RIGHTS_NOTE = "A token is not a share. Holders have the rights described in the issuer's terms, which differ between issuers.";

const RESTRICTED_NOTE = "Kerb's working list for this issuer, from its region rules. The sources are noted there and are pending legal confirmation.";

const RH_DOCS = {
  tokenApi: 'https://docs.robinhood.com/chain/stock-token-apis',
  oracles: 'https://docs.robinhood.com/chain/oracles-and-price-feeds',
} as const;

const ONDO_DOCS = {
  pricing: 'https://docs.ondo.finance/ondo-stocks/token-and-quote-pricing.md',
  addresses: 'https://docs.ondo.finance/addresses.md',
} as const;

const explorerAddress = (a: string) => `https://robin.etherscan.io/address/${a}`;

export const ISSUER_PROFILES: Record<IssuerId, IssuerProfile> = {
  robinhood: {
    issuer: 'robinhood',
    name: 'Robinhood Stock Tokens',
    tokenModel: {
      topic: 'token_model',
      text:
        "An ERC-20 token with a scaled-UI multiplier (ERC-8056). Raw balances never change. Dividends and splits are applied by changing the token's uiMultiplier(), so one token represents uiMultiplier underlying shares.",
      source: null,
    },
    facts: [
      { topic: 'mint_redeem', text: 'Minting and redemption are done only by authorised participants, not by retail holders.', source: null },
      { topic: 'data_api', text: 'Robinhood publishes a public token API covering assets, prices and corporate actions.', source: RH_DOCS.tokenApi },
      {
        topic: 'price_feed',
        text: 'Chainlink price feeds on Robinhood Chain report the price of one token (multiplier included) on a 24/5 US-equities schedule.',
        source: RH_DOCS.oracles,
      },
    ],
    restrictedRegions: { countries: ISSUER_EXCLUDED.robinhood, rulesVersion: RULES_VERSION, note: RESTRICTED_NOTE },
    rightsNote: RIGHTS_NOTE,
    docs: [
      { title: 'Robinhood Stock Token APIs', url: RH_DOCS.tokenApi },
      { title: 'Robinhood Chain oracles and price feeds', url: RH_DOCS.oracles },
    ],
    verifiedOn: VERIFIED_ON,
  },
  ondo: {
    issuer: 'ondo',
    name: 'Ondo Global Markets',
    tokenModel: {
      topic: 'token_model',
      text: 'A total-return tracker. The number of tokens you hold is fixed; "shares per token" (sValue) rises as net dividends are reinvested.',
      source: ONDO_DOCS.pricing,
    },
    facts: [
      {
        topic: 'oracle',
        text: `sValue is published on-chain by Ondo's SyntheticSharesOracle (BNB Chain ${ADDR.ondoSharesOracleBsc}, Ethereum ${ADDR.ondoSharesOracleEth}).`,
        source: ONDO_DOCS.addresses,
      },
      { topic: 'mint_redeem', text: 'Minting and redemption require onboarding with Ondo (KYC).', source: null },
      { topic: 'compliance', text: "Transfers are checked by a compliance contract (the token's compliance() address).", source: null },
      {
        topic: 'venue',
        text: 'On Robinhood Chain the tokens trade against the matching Robinhood token through Uniswap v4 "StablePair" pools.',
        source: explorerAddress(ADDR.ondoStablePairHook),
      },
    ],
    restrictedRegions: { countries: ISSUER_EXCLUDED.ondo, rulesVersion: RULES_VERSION, note: RESTRICTED_NOTE },
    rightsNote: RIGHTS_NOTE,
    docs: [
      { title: 'Ondo token and quote pricing', url: ONDO_DOCS.pricing },
      { title: 'Ondo contract addresses', url: ONDO_DOCS.addresses },
    ],
    verifiedOn: VERIFIED_ON,
  },
};

export function getIssuerProfile(issuer: IssuerId): IssuerProfile {
  return ISSUER_PROFILES[issuer];
}

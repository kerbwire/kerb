/**
 * Region rules. Kerb collects no identity: location comes from the edge's IP country plus a wallet-signed
 * self-declaration. Excluded regions are the union of every enabled issuer's restricted list plus sanctions,
 * because one build can touch both a Robinhood token and an Ondo token.
 *
 * Sources (to be confirmed by counsel before launch; see docs/ACTION_ITEMS.md):
 *  - Robinhood Stock Tokens restricted list (secondary sources, Nov 2026): US, CA, GB, CH, AE, CU, BY, IR, KP, RU, SY, UA, SS, SD, MM, VE.
 *  - Ondo Global Markets: US persons excluded; full jurisdiction list to be confirmed.
 *  - Hyperliquid-style and other venue lists do not apply (no such venue is used).
 */
export const RULES_VERSION = 'kerb-geo-2026-11-04';

export const SANCTIONED = ['CU', 'IR', 'KP', 'SY', 'RU', 'BY', 'MM', 'VE', 'SD', 'SS'] as const;

export const ISSUER_EXCLUDED: Record<'robinhood' | 'ondo', string[]> = {
  robinhood: ['US', 'CA', 'GB', 'CH', 'AE', 'UA', ...SANCTIONED],
  ondo: ['US', ...SANCTIONED],
};

/** Countries the edge reports when it cannot tell (Cloudflare: XX unknown, T1 Tor). Always refused for builds. */
export const UNKNOWN_COUNTRIES = new Set(['XX', 'T1', '', 'ZZ']);

export function excludedFor(issuers: ('robinhood' | 'ondo')[]): Set<string> {
  const s = new Set<string>();
  for (const i of issuers) for (const c of ISSUER_EXCLUDED[i]) s.add(c);
  return s;
}

/** Every route touches a Robinhood token (Ondo routes hop through it), so both lists always apply to builds. */
export function excludedForBuild(): Set<string> {
  return excludedFor(['robinhood', 'ondo']);
}

export function normalizeCountry(c: string | null | undefined): string {
  return (c ?? '').trim().toUpperCase();
}

// Conservative, shared exclusions for the Robinhood Chain execution product.
// https://docs.robinhood.com/rhj/restricted-jurisdictions/
// https://docs.ondo.finance/ondo-stocks/eligibility
// A country outside these exclusions still requires active written approval.
export const RULES_VERSION = 'kerb-geo-2026-12-21';
const regions = new Set('AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'.split(' '));
export function knownRegion(country: string | null | undefined): country is string {
  return !!country && regions.has(country);
}
export const SANCTIONED = ['CU', 'IR', 'KP', 'SY', 'RU', 'BY', 'MM', 'VE', 'SD', 'SS'] as const;

export const ISSUER_EXCLUDED: Record<'robinhood' | 'ondo', string[]> = {
  robinhood: ['US', 'CA', 'GB', 'CH', 'AE', 'UA', ...SANCTIONED],
  // Ondo includes US territories and possessions. Edges may return their own ISO codes.
  ondo: ['US', 'AS', 'GU', 'MP', 'PR', 'UM', 'VI', 'CA', 'AF', 'LY', 'SO', 'UA', ...SANCTIONED],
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

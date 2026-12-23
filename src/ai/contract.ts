import { z } from 'zod';

// Shared by the browser and the information service. No arbitrary system messages,
// URLs, device state, balances, wallet identifiers or transaction data on this wire.
export const networks = ['any', 'Robinhood Chain', 'Ethereum', 'BNB Chain', 'Solana'] as const;
export const issuers = ['any', 'Robinhood', 'Ondo GM', 'xStocks'] as const;
export const questionLimit = 500;

export function looksPrivate(value: string) {
  const s = value.normalize('NFKC').replace(/[\u200b-\u200f\ufeff]/g, '');
  return /(?:0x)?[a-f\d]{40,}|[1-9A-HJ-NP-Za-km-z]{32,}|[a-z0-9_-]{36,}|(?:sk|pk|ppq)[-_][a-z0-9_-]{8,}/i.test(s) ||
    /\b(?:seed\s*phrase|mnemonic|recovery\s*phrase|private\s*key|api\s*key|bearer\s+\S+|password)\b/i.test(s) ||
    /\b(?:[a-z]{3,8}[\s,;]+){11}[a-z]{3,8}\b/i.test(s) ||
    /[^\s@]+@[^\s@]+\.[^\s@]+/.test(s);
}

const plain = (limit: number) => z.string().trim().min(1).max(limit)
  .refine(v => !looksPrivate(v) && !/\p{Cc}/u.test(v.replace(/[\t\r\n]/g, '')));
const quantity = z.string().regex(/^(?:0|[1-9]\d{0,6})(?:\.\d{1,6})?$/).refine(v => Number(v) > 0);
export const intentSchema = z.strictObject({
  kind: z.literal('quote'),
  ticker: z.string().regex(/^[A-Z][A-Z0-9.-]{0,11}$/),
  amount: quantity.refine(v => Number(v) <= 5000),
  target: z.union([z.literal(''), quantity]),
  network: z.enum(networks),
  issuer: z.enum(issuers),
});
export type QuoteIntent = z.infer<typeof intentSchema>;
export const replySchema = z.discriminatedUnion('kind', [
  intentSchema,
  z.strictObject({ kind: z.literal('answer'), text: plain(900).refine(v =>
    !/(?:https?:|www\.|[<>]|\$\s*[\d.]|\b\d+(?:\.\d+)?\s*(?:USD[A-Z]?|dollars?)\b)/i.test(v)) }),
]);
export type AIReply = z.infer<typeof replySchema>;
export const askSchema = z.strictObject({
  question: plain(questionLimit),
  previous: z.strictObject({ question: plain(questionLimit), reply: replySchema }).optional(),
});
export type AIRequest = z.infer<typeof askSchema>;

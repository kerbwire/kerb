import { z } from 'zod';

const fields = z
  .strictObject({
    review: z.literal('1'),
    ticker: z.string().regex(/^[A-Z0-9.]{1,10}$/),
    side: z.enum(['buy', 'sell']),
    amount: z
      .string()
      .max(32)
      .regex(/^\d+(\.\d+)?$/)
      .refine((s) => /[1-9]/.test(s)),
    issuer: z.enum(['robinhood', 'ondo']),
    token: z.string().regex(/^0x[a-f0-9]{40}$/i),
  })
  .refine((q) => (q.amount.split('.')[1]?.length ?? 0) <= (q.side === 'buy' ? 6 : 18));

export type Review = z.infer<typeof fields>;
export function reviewPath(request: Omit<Review, 'review'>) {
  return '/dashboard/compare?' + new URLSearchParams(fields.parse({ ...request, review: '1' }));
}

// The link is untrusted input. It carries no price, wallet, build or authorization.
export function parseReview(url: string): Review | null | 'invalid' {
  const [path, query] = url.split(/\?(.*)/);
  if (path !== '/dashboard/compare') return null;
  const params = new URLSearchParams(query);
  if (!['review', 'issuer', 'side', 'amount', 'token'].some((k) => params.has(k))) return null;
  const values = Object.fromEntries(params);
  const result = fields.safeParse(values);
  return result.success && Object.keys(values).length === params.size ? result.data : 'invalid';
}

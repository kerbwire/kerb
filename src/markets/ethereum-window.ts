import type { Offer } from './model';

// Per-process limits for public estimates. No wallet operations or transaction data.
type Result = Offer['result'];
type Quote = NonNullable<Result>;
type WindowOptions = { label?: 'EVM' | 'Solana'; now?: () => number; wait?: (ms: number) => Promise<void> };
const MIN_GAP = 375; // KyberSwap's public aggregator accepts at most three requests per second.
const MAX_QUEUE = 4;
const QUOTE_TTL = 3_000;
const METADATA_TTL = 20_000;
const MAX_KEYS = 64;
const DEFAULT_COOLDOWN = 60_000;

type Source = 'metadata' | 'venue';
type Failure = 'rate-limited' | 'service' | 'timeout' | 'network' | 'invalid';
export type ReadWindow = {
  unavailable: (source: Source, reason: Failure) => void;
  beforeVenue: () => Promise<AbortSignal>;
  metadata: (address: string, verify: () => Promise<void>) => Promise<void>;
  limited: (delayMs: number) => void;
};

export function ethereumWindow(options: WindowOptions = {}) {
  const now = options.now ?? (() => Date.now());
  const wait = options.wait ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const recent = new Map<string, { at: number; value: Quote }>();
  const verified = new Map<string, number>();
  const pending = new Map<string, Promise<Result>>();
  const warned = new Map<string, number>();
  let retryAt = 0;
  let nextVenue = 0;
  let tail = Promise.resolve();

  // Fixed categories only. No URLs, provider bodies, user input, amounts or wallet details.
  function unavailable(source: Source, reason: Failure) {
    const key = source + '/' + reason;
    const at = now(), last = warned.get(key);
    if (last !== undefined && at >= last && at - last < 60_000) return;
    warned.set(key, at);
    console.warn('[markets] ' + (options.label ?? 'Ethereum') + ' comparison unavailable', source, reason);
  }

  function limited(ms: number) {
    const at = now();
    const valid = Number.isSafeInteger(ms) && ms > 0 && Number.isSafeInteger(at + ms);
    retryAt = Math.max(retryAt, at + (valid ? ms : DEFAULT_COOLDOWN));
    recent.clear();
  }

  // A serial queue lets the first throttle stop already-queued work before it uses RPCs.
  return async (key: string, read: (context: ReadWindow) => Promise<Result>): Promise<Result> => {
    const requested = now();
    if (requested < retryAt) return null;
    const hit = recent.get(key);
    if (hit && requested >= hit.at && requested - hit.at < QUOTE_TTL && Date.parse(hit.value.expiresAt) > requested)
      return { ...hit.value };
    recent.delete(key);
    const existing = pending.get(key);
    if (existing) return existing;
    if (pending.size >= MAX_QUEUE) return null;
    const deadline = requested + 7_900;
    function available() {
      if (now() < retryAt || now() >= deadline) throw Error('Market temporarily unavailable');
    }
    const job = tail.then(async () => {
      available();
      const result = await read({
        limited, unavailable,
        async metadata(address, verify) {
          available();
          const at = now(), seen = verified.get(address);
          if (seen !== undefined && at >= seen && at - seen < METADATA_TTL) return;
          await verify();
          available();
          if (verified.size >= MAX_KEYS) verified.delete(verified.keys().next().value!);
          verified.set(address, at);
        },
        async beforeVenue() {
          available();
          const ms = nextVenue - now();
          if (ms > 0) {
            if (now() + ms >= deadline) throw Error('Market request expired');
            await wait(ms);
          }
          available();
          if (now() < nextVenue) throw Error('Market temporarily unavailable');
          nextVenue = now() + MIN_GAP;
          return AbortSignal.timeout(Math.max(1, Math.min(5_000, deadline - now())));
        },
      });
      available();
      if (result && Date.parse(result.expiresAt) > now()) {
        if (recent.size >= MAX_KEYS) recent.delete(recent.keys().next().value!);
        recent.set(key, { at: requested, value: { ...result } });
        return result;
      }
      return null;
    }).catch(() => null).finally(() => pending.delete(key));
    pending.set(key, job);
    tail = job.then(() => undefined);
    return job;
  };
}

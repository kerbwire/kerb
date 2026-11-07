/**
 * Premium history recorder: snapshots the board every `everyMs` and prunes old observations once a day.
 * The board is cached for 30s, so recording shares RPC load with the public board endpoint.
 * Errors are logged and the loop continues; it only stops when `signal` aborts.
 */
import { getBoard } from '../quote/board';
import { pruneHistory, recordBoardSnapshot } from './history';

const DAY_MS = 86_400_000;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

export async function runRecorder(signal?: AbortSignal, everyMs = 60_000): Promise<void> {
  const period = Number.isFinite(everyMs) && everyMs > 0 ? everyMs : 60_000;
  let lastPrune = 0;
  while (!signal?.aborted) {
    const started = Date.now();
    try {
      const board = await getBoard();
      await recordBoardSnapshot(board);
    } catch (e) {
      console.error('[history] snapshot failed:', e instanceof Error ? e.message : e);
    }
    if (Date.now() - lastPrune >= DAY_MS) {
      try {
        const n = await pruneHistory();
        if (n) console.log(`[history] pruned ${n} observations`);
        lastPrune = Date.now();
      } catch (e) {
        console.error('[history] prune failed:', e instanceof Error ? e.message : e);
        lastPrune = Date.now() - DAY_MS + 3_600_000; // retry in an hour
      }
    }
    await sleep(Math.max(Math.min(period, 1_000), period - (Date.now() - started)), signal);
  }
}

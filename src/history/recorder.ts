/**
 * Premium history recorder: snapshots the board every `everyMs` and prunes old observations once a day.
 * The board is cached for 30s, so recording shares RPC load with the public board endpoint.
 * Errors are logged and the loop continues; it only stops when `signal` aborts.
 */
import { issuerRecorder } from './issuer-observations';
import { getBoard } from '../quote/board';
import { pruneHistory, recordBoardSnapshot } from './history';
import { markRecorder } from './mark-snapshots';

const DAY_MS = 86_400_000;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

export async function runRecorder(signal?: AbortSignal, everyMs = 60_000, retainDays?: number): Promise<void> {
  const recordMark = markRecorder();
  const period = Number.isFinite(everyMs) && everyMs > 0 ? everyMs : 60_000;
  let lastPrune = 0;
  const recordIssuers = issuerRecorder();
  while (!signal?.aborted) {
    const started = Date.now();
    try {
      const board = await getBoard();
      await recordBoardSnapshot(board);
      await recordIssuers(board, period, () => sleep(1200, signal), signal)
        .catch(() => console.error('[history] issuer sample unavailable'));
    } catch {
      console.error('[history] snapshot failed');
    }
    if (Date.now() - lastPrune >= DAY_MS) {
      try {
        const n = await pruneHistory(retainDays);
        if (n) console.log(`[history] pruned ${n} observations`);
        lastPrune = Date.now();
      } catch {
        console.error('[history] prune failed');
        lastPrune = Date.now() - DAY_MS + 3_600_000; // retry in an hour
      }
    }
    await recordMark(signal).catch(() => console.error('[history] mark unavailable'));
    await sleep(Math.max(Math.min(period, 1_000), period - (Date.now() - started)), signal);
  }
}

// Only the worker in this process receives these signals. Postgres remains authoritative.
export class SubmissionWake {
  private version = 0;
  private listeners = new Set<() => void>();
  snapshot() { return this.version; }

  notify() {
    this.version++;
    for (const done of this.listeners) done();
  }

  wait(version: number, ms: number, signal?: AbortSignal) {
    // A submission may have committed while the worker was checking the database.
    if (signal?.aborted || version !== this.version) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', done);
        this.listeners.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.listeners.add(done);
      signal?.addEventListener('abort', done, { once: true });
    });
  }
}

export const submissionWake = new SubmissionWake();

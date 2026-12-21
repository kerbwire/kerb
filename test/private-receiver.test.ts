import { test, expect } from 'bun:test';
import { testReceiver } from '../scripts/monitor-receiver';

test('private drill sink accepts only the defined incident schema, never identifying context', async () => {
  const sink = testReceiver();
  try {
    const send = async (body: unknown, origin?: string, url = sink.url) => {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (origin) headers.origin = origin;
      const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), redirect: 'error' });
      return r.status;
    };
    const event = { type: 'status', check: 'database', status: 'alert' } as const;
    expect(sink.url.startsWith('http://127.0.0.1:')).toBe(true);
    expect(await send(event, 'https://example.invalid')).toBe(404);
    expect(await send(event, undefined, sink.url + 'x')).toBe(404);
    expect(await send({ ...event, account: 'extra value' })).toBe(400);
    expect(await send({ type: 'check', checks: 'details', status: 'failed' })).toBe(400);
    expect(await send({ type: 'audit', action: 'unrecognized' })).toBe(400);
    expect(await send(event)).toBe(204);
    expect(sink.events).toEqual([event]);
  } finally { await sink.close(); }
});

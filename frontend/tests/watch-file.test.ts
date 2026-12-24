import { expect, test } from 'bun:test';
import { backupEntries, watchBackup } from '../src/dashboard/watchBackup';
import { readWatchFile } from '../src/dashboard/watchFile';

const file = (text: string, name = 'watchlist.txt') => new File([text], name, { type: 'text/plain' });

test('UTF-8 BOM and CRLF feed the same canonical preview as paste', async () => {
  const result = await readWatchFile(file('\uFEFFQQQ\r\n$aapl, AAPL\r\nspy\t??', 'saved.TXT'));
  expect(result).toEqual({ text: 'QQQ\n$aapl, AAPL\nspy\t??' });
  if ('text' in result) {
    const assets = ['QQQ', 'AAPL', 'SPY'].map(ticker => ({ ticker }));
    const preview = watchBackup(assets, ['SPY'], result.text);
    expect(preview.additions).toEqual(['QQQ','AAPL']);
    expect(preview.rows.map(r => r.status)).toEqual(['New','New','Duplicate','Already saved','Unsupported']);
  }
});

test('rejects large files and wrong extensions before reading any bytes', async () => {
  let reads = 0;
  for (const [name, size] of [['x.txt', 32769], ['x.txt.exe', 1]] as const) {
    const result = await readWatchFile({ name, size, arrayBuffer: async () => { reads++; return new ArrayBuffer(0); } });
    expect('error' in result).toBeTrue();
  }
  expect(reads).toBe(0);
});

test('refuses bad, binary, incomplete or empty files without returning a prefix', async () => {
  for (const input of [file(''), file('\uFEFF, ;\t'), file('QQQ\0AAPL'), file('AAPL\u0007SPY'), file('SPY\u200d'),
    new File([new Uint8Array([65,65,80,76,32,0xc3,0x28])], 'bad.txt'),
    { name: 'short.txt', size: 9, arrayBuffer: async () => new ArrayBuffer(3) },
    { name: 'missing.txt', size: 9, arrayBuffer: async () => { throw Error('private'); } }]) {
    const result = await readWatchFile(input);
    expect('error' in result).toBeTrue();
    expect(JSON.stringify(result)).not.toContain('private');
  }
});

test('shares inclusive entry and character limits with paste and exports in saved order', async () => {
  const symbols = Array.from({ length: 600 }, (_, i) => 'T' + i);
  const assets = symbols.map(ticker => ({ ticker }));
  const order = [...symbols].reverse();
  const { saved } = watchBackup(assets, [...order,'UNKNOWN',order[0]], '');
  const value = saved.join('\n');
  expect(saved).toEqual(order);
  expect(await readWatchFile(file(value))).toEqual({ text: value });
  expect(watchBackup(assets, [], value).additions).toEqual(order);
  const full = value.padEnd(16_384);
  expect(await readWatchFile(file(full))).toEqual({ text: full });
  const bytes = 'é'.repeat(16_384);
  expect(file(bytes).size).toBe(32_768);
  expect(await readWatchFile(file(bytes))).toEqual({ text: bytes });
  for (const text of [full + ' ', value + '\nMORE', symbols.map(s => s.padEnd(31, 'X')).join('\n')]) {
    expect(backupEntries(text)).toBeNull();
    expect('error' in await readWatchFile(file(text))).toBeTrue();
  }
});

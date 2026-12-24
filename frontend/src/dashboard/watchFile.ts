import { backupEntries } from './watchBackup';

const maxBytes = 32 * 1024;
const invalid = 'Choose a plain UTF-8 .txt file.';
type Result = { text: string } | { error: string };

export async function readWatchFile(file: Pick<File, 'name' | 'size' | 'arrayBuffer'>): Promise<Result> {
  if (!/\.txt$/i.test(file.name)) return { error: invalid };
  if (file.size > maxBytes) return { error: 'File exceeds 32 KiB.' };
  let bytes: ArrayBuffer;
  try { bytes = await file.arrayBuffer(); }
  catch { return { error: 'Couldn’t read this file.' }; }
  if (bytes.byteLength !== file.size) return { error: 'Couldn’t read this file.' };

  // The decoder strips a leading UTF-8 BOM and rejects malformed byte sequences.
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return { error: invalid }; }
  if (/[\p{Cc}\p{Cf}]/u.test(text.replace(/[\r\n\t]/g, ''))) return { error: invalid };
  const entries = backupEntries(text);
  if (!entries) return { error: 'File exceeds 600 entries or 16,384 characters.' };
  if (!entries.length) return { error: 'No tickers in this file.' };
  return { text: text.replace(/\r\n?/g, '\n') };
}

import { downloadText } from './downloadText';

// Quote text, double embedded quotes and refuse suspicious labels rather than
// changing a financial identifier or relying on a spreadsheet's escape rules.
export function csvText(value: string) {
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value) || /^[=+@−-]/.test(value.normalize('NFKC').trimStart())) {
    throw new Error('Unsafe label');
  }
  return '"' + value.replaceAll('"', '""') + '"';
}

export function downloadCsv(csv: string, filename: string) {
  downloadText(csv, filename, 'text/csv');
}

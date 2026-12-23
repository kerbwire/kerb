// Quote text, double embedded quotes and refuse suspicious labels rather than
// changing a financial identifier or relying on a spreadsheet's escape rules.
export function csvText(value: string) {
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value) || /^[=+@−-]/.test(value.normalize('NFKC').trimStart())) {
    throw new Error('Unsafe label');
  }
  return '"' + value.replaceAll('"', '""') + '"';
}

export function downloadCsv(csv: string, filename: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  try {
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    // Allow the browser to start reading the blob before releasing it.
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}

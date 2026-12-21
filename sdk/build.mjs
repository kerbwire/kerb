import { copyFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('.', import.meta.url));
process.chdir(cwd);
rmSync('dist', { recursive: true, force: true });
execFileSync('../node_modules/.bin/tsc', ['-p', 'tsconfig.json'], { stdio: 'inherit' });
// The application uses bundler resolution. The package also supports native Node ESM.
for (const file of ['dist/src/client.js', 'dist/src/client.d.ts']) {
  writeFileSync(file, readFileSync(file, 'utf8').replaceAll("'./markets/model'", "'./markets/model.js'"));
}
copyFileSync('../LICENSE', 'LICENSE');

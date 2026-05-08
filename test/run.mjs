// Aggregate test runner. Spawns each test/*.mjs and prints a summary.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const files = readdirSync(here)
  .filter(f => f.startsWith('test-') && f.endsWith('.mjs'))
  .sort();

let total = 0, failed = 0;
for (const f of files) {
  console.log(`\x1b[1m▸ ${f}\x1b[0m`);
  const r = spawnSync('node', [join(here, f)], { stdio: 'inherit' });
  total++;
  if (r.status !== 0) failed++;
  console.log('');
}
console.log(failed ? `\x1b[31m${failed}/${total} suites failed\x1b[0m` : `\x1b[32m${total}/${total} suites passed\x1b[0m`);
process.exit(failed ? 1 : 0);

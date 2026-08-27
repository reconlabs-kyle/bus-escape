// npm run size (plan §4 M1-T7 script list, AC#8). Sums the gzip size of
// every file under dist/ (the vite build output) and hard-fails (exit 1) if
// the total exceeds the 400KB effective budget (spec's 2MB is the nominal
// upper bound — plan §1.3 explicitly calls out 400KB as the real gate,
// §3 AC#8). Run after `npm run build`.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const BUDGET_BYTES = 400 * 1024;
const SPEC_UPPER_BOUND_BYTES = 2 * 1024 * 1024;

const DIST_DIR = join(process.cwd(), 'dist');

function collectFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) out.push(...collectFiles(full));
    else out.push(full);
  }
  return out;
}

function main(): void {
  if (!existsSync(DIST_DIR)) {
    console.error(`size: ${DIST_DIR} does not exist — run \`npm run build\` first.`);
    process.exitCode = 1;
    return;
  }

  const files = collectFiles(DIST_DIR);
  if (files.length === 0) {
    console.error(`size: ${DIST_DIR} is empty — run \`npm run build\` first.`);
    process.exitCode = 1;
    return;
  }

  let totalGzip = 0;
  let totalRaw = 0;
  const perFile: Array<{ path: string; raw: number; gzip: number }> = [];

  for (const file of files) {
    const raw = readFileSync(file);
    const gzip = gzipSync(raw, { level: 9 });
    totalRaw += raw.length;
    totalGzip += gzip.length;
    perFile.push({ path: file.replace(DIST_DIR + '/', ''), raw: raw.length, gzip: gzip.length });
  }

  perFile.sort((a, b) => b.gzip - a.gzip);

  console.log(`size: ${files.length} file(s) in dist/`);
  console.log('size: largest files (gzip):');
  for (const f of perFile.slice(0, 15)) {
    console.log(`  ${(f.gzip / 1024).toFixed(2).padStart(8)} KB gzip  (${(f.raw / 1024).toFixed(2)} KB raw)  ${f.path}`);
  }
  console.log('');
  console.log(`size: total raw:  ${(totalRaw / 1024).toFixed(2)} KB`);
  console.log(`size: total gzip: ${(totalGzip / 1024).toFixed(2)} KB`);
  console.log(`size: hard budget: ${(BUDGET_BYTES / 1024).toFixed(0)} KB (spec upper bound, non-gating reference: ${(SPEC_UPPER_BOUND_BYTES / 1024 / 1024).toFixed(0)} MB)`);

  if (totalGzip > BUDGET_BYTES) {
    console.error(`size: FAIL — total gzip ${(totalGzip / 1024).toFixed(2)} KB exceeds the ${(BUDGET_BYTES / 1024).toFixed(0)} KB hard budget.`);
    process.exitCode = 1;
    return;
  }

  console.log('size: PASS — total gzip is within budget.');
}

main();

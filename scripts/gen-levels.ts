// npm run gen:levels (plan §4 M5-T1, §2.3 axis C, AC#1). Runs the shared
// scripts/curated-pipeline.ts recipe once and writes its two outputs:
//   - src/levels/levels.json  — the CuratedLevelRecord[] the game/tests load.
//   - src/levels/seeds.json   — the seed + band-parameter + digest record
//     test/levels.checksum.slow.test.ts regenerates and diffs against.
// Per the axis C workflow: whenever generator.ts or difficulty.ts changes,
// re-run this and commit BOTH files in the same commit — committing only
// one makes the checksum test fail (by design, that's the drift signal).
//
// Deliberately writes no wall-clock timestamps into either JSON file: the
// pipeline itself is a pure function of BAND_TABLE + generator.ts, so a
// re-run with no real input change must produce byte-identical file
// contents (git diff stays empty) — a "generatedAt" field would break that.

import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { buildCuratedCatalog, FIRST_CURATED_LEVEL, LAST_CURATED_LEVEL } from './curated-pipeline';

const LEVELS_DIR = fileURLToPath(new URL('../src/levels', import.meta.url));

function main(): void {
  const levelCount = LAST_CURATED_LEVEL - FIRST_CURATED_LEVEL + 1;
  console.log(`gen-levels: generating curated levels ${FIRST_CURATED_LEVEL}..${LAST_CURATED_LEVEL} (${levelCount} total)...`);
  const start = Date.now();
  const catalog = buildCuratedCatalog();
  const elapsedMs = Date.now() - start;

  mkdirSync(LEVELS_DIR, { recursive: true });

  const levelsPath = join(LEVELS_DIR, 'levels.json');
  const seedsPath = join(LEVELS_DIR, 'seeds.json');

  writeFileSync(levelsPath, JSON.stringify(catalog.levels, null, 2) + '\n');
  writeFileSync(seedsPath, JSON.stringify(catalog.seeds, null, 2) + '\n');

  const byBand = new Map<string, number[]>();
  for (const level of catalog.levels) {
    const seed = catalog.seeds.levels.find((s) => s.id === level.id)!;
    const arr = byBand.get(seed.band) ?? [];
    arr.push(level.difficulty);
    byBand.set(seed.band, arr);
  }

  console.log(`gen-levels: wrote ${levelsPath}`);
  console.log(`gen-levels: wrote ${seedsPath}`);
  console.log(`gen-levels: ${levelCount} levels generated+verified in ${(elapsedMs / 1000).toFixed(1)}s`);
  for (const [band, difficulties] of byBand) {
    const min = Math.min(...difficulties);
    const max = Math.max(...difficulties);
    const mean = difficulties.reduce((a, b) => a + b, 0) / difficulties.length;
    console.log(`gen-levels:   ${band}: n=${difficulties.length} difficulty min=${min} max=${max} mean=${mean.toFixed(2)}`);
  }
}

main();

// Checksum regression suite (plan §2.3 axis C, §4 M5-T1, AC#1). Separated
// from the default `npm run test` run via the `*.slow.test.ts` naming
// convention + vitest.slow.config.ts's dedicated include glob — run
// explicitly with `npm run test:levels`. This one file regenerates the
// FULL curated 1..50 catalog from scratch (scripts/curated-pipeline.ts's
// buildCuratedCatalog, the SAME recipe scripts/gen-levels.ts used to write
// src/levels/levels.json and seeds.json) and diffs the result against what
// is actually committed on disk — this is the drift detector the axis C
// workflow depends on: "generator.ts 또는 difficulty.ts를 바꾸면 →
// npm run gen:levels 재실행 → 두 파일 동시 커밋 → npm run test:levels 통과
// 확인." If someone edits generator.ts/difficulty.ts and forgets to
// re-run gen:levels (or only commits one of the two files), this test
// fails, naming exactly which level's digest disagrees.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildCuratedCatalog, digestRecord } from '../scripts/curated-pipeline';
import type { CuratedLevelRecord } from '../src/core/types';
import type { SeedsFile } from '../scripts/curated-pipeline';

const LEVELS_JSON_PATH = fileURLToPath(new URL('../src/levels/levels.json', import.meta.url));
const SEEDS_JSON_PATH = fileURLToPath(new URL('../src/levels/seeds.json', import.meta.url));

const committedLevels: CuratedLevelRecord[] = JSON.parse(readFileSync(LEVELS_JSON_PATH, 'utf-8'));
const committedSeeds: SeedsFile = JSON.parse(readFileSync(SEEDS_JSON_PATH, 'utf-8'));

describe('levels.json/seeds.json checksum regression (slow, npm run test:levels only)', () => {
  const regenerated = buildCuratedCatalog();

  it('regenerating from scratch produces exactly 50 levels, ids 1..50, matching what is committed', () => {
    expect(regenerated.levels.length).toBe(50);
    expect(committedLevels.length).toBe(50);
    expect(regenerated.levels.map((l) => l.id)).toEqual(committedLevels.map((l) => l.id));
  });

  it('every regenerated level is byte-for-byte deep-equal to the committed levels.json entry', () => {
    for (let i = 0; i < committedLevels.length; i++) {
      expect(regenerated.levels[i]).toEqual(committedLevels[i]);
    }
  });

  it('every regenerated level\'s digest matches the committed seeds.json digest for that id', () => {
    let mismatches = 0;
    for (const committedSeed of committedSeeds.levels) {
      const regeneratedLevel = regenerated.levels.find((l) => l.id === committedSeed.id);
      expect(regeneratedLevel, `no regenerated level for id ${committedSeed.id}`).toBeDefined();
      const freshDigest = digestRecord(regeneratedLevel!);
      if (freshDigest !== committedSeed.digest) {
        mismatches++;
        console.error(
          `[levels.checksum] digest mismatch for level ${committedSeed.id}: committed=${committedSeed.digest} fresh=${freshDigest}`,
        );
      }
    }
    expect(mismatches).toBe(0);
  });

  it('the committed seeds.json also matches a from-scratch regeneration (seed/band/vehicleCount/colors per level)', () => {
    expect(regenerated.seeds.levels.length).toBe(committedSeeds.levels.length);
    expect(regenerated.seeds).toEqual(committedSeeds);
  });

  it('regenerating a second time in the same process is itself deterministic (no hidden non-determinism to blame a false-positive drift on)', () => {
    const again = buildCuratedCatalog();
    expect(again.levels).toEqual(regenerated.levels);
    expect(again.seeds).toEqual(regenerated.seeds);
  });
});

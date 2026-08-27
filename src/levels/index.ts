// Curated-level catalog loader (plan §4 M5-T0/M5-T1). This file now has TWO
// loading paths, deliberately kept side by side:
//
//  1. `getLevel`/`hasLevel`/`levelCount` below — the ORIGINAL node:fs, lazy,
//     on-first-call loader. Pre-M5-T1 this intentionally avoided a static
//     `import levelsJson from './levels.json'` (that file didn't exist yet,
//     and a static import of a missing file fails `tsc --noEmit` for the
//     whole project). It's kept exactly as-is post-M5-T1 too, per that
//     task's brief ("기존 node 경로는 테스트용으로 보존") — this is the path
//     scripts (gen-levels/report/pilot) and node-environment tests use.
//
//  2. `levelCatalog` further down — the NEW browser-safe loader (M5-T1),
//     viable now that levels.json actually exists on disk: a plain static
//     `import rawLevelsJson from './levels.json'`, resolved by whichever
//     bundler processes this file (Vite for src/main.ts in the browser,
//     Node/tsx/vitest's own JSON-import support everywhere else) — no
//     node:fs, so it's safe to bundle into the client. Grouped under one
//     object (not three more top-level functions) purely because a single
//     module can't export two functions both named `getLevel`; the method
//     names/signatures inside match path 1's exactly, so callers can use
//     `levelCatalog.getLevel(n)` / `.hasLevel(n)` / `.levelCount()`
//     interchangeably with the path-1 functions' own shapes.
//
// Behavioral note: adding path 2's static import means importing THIS
// MODULE AT ALL now requires levels.json to exist and parse successfully
// (a load-time import error, not a lazy first-call error) — acceptable
// because M5-T1 commits levels.json in the same change that adds this, so
// the file is never actually absent from here on; the "absent" branch in
// test/levels.test.ts (pre-M5-T1 behavior) is retained purely as a record
// of path 1's own historical contract, gated by describe.runIf so it
// naturally stops running once the file exists.

import { readFileSync } from 'node:fs';
import rawLevelsJson from './levels.json';
import { fileURLToPath } from 'node:url';
import type { CuratedLevelRecord } from '../core/types';
import { isCuratedLevelRecord } from './schema';

const LEVELS_JSON_PATH = fileURLToPath(new URL('./levels.json', import.meta.url));

let cache: readonly CuratedLevelRecord[] | null = null;

/**
 * Validates a raw parsed value as a `CuratedLevelRecord[]`, throwing a
 * descriptive error naming the first offending index rather than silently
 * dropping bad entries. Exposed standalone (no filesystem access) so it can
 * be exercised directly against hand-built fixtures.
 */
export function parseLevelCatalog(data: unknown): CuratedLevelRecord[] {
  if (!Array.isArray(data)) {
    throw new Error('levels: catalog must be a JSON array of CuratedLevelRecord entries');
  }
  data.forEach((record, index) => {
    if (!isCuratedLevelRecord(record)) {
      throw new Error(`levels: catalog[${index}] failed CuratedLevelRecord validation`);
    }
  });
  return data as CuratedLevelRecord[];
}

function isEnoent(err: unknown): boolean {
  return isRecordWithCode(err) && err.code === 'ENOENT';
}

function isRecordWithCode(err: unknown): err is { code: unknown } {
  return typeof err === 'object' && err !== null && 'code' in err;
}

function loadCatalog(): readonly CuratedLevelRecord[] {
  if (cache) return cache;

  let raw: string;
  try {
    raw = readFileSync(LEVELS_JSON_PATH, 'utf-8');
  } catch (err) {
    if (isEnoent(err)) {
      throw new Error(
        'levels: src/levels/levels.json does not exist yet. It is generated and ' +
          'committed by M5-T1, after the G2 difficulty gate passes (see ' +
          '.omc/plans/ralplan-bus-escape-web-game.md §4 M5-T1) — run `npm run gen:levels` ' +
          'once that pipeline lands.',
      );
    }
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`levels: failed to read levels.json: ${message}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`levels: levels.json is not valid JSON: ${message}`);
  }

  cache = parseLevelCatalog(parsed);
  return cache;
}

/** Test-only escape hatch: clears the module-level cache so tests can
 * re-exercise `loadCatalog()`'s file-read path from a clean slate. Not part
 * of the loader's normal usage. */
export function __resetCacheForTests(): void {
  cache = null;
}

export function hasLevel(id: number): boolean {
  return loadCatalog().some((level) => level.id === id);
}

export function getLevel(id: number): CuratedLevelRecord {
  const found = loadCatalog().find((level) => level.id === id);
  if (!found) {
    throw new Error(`levels: no curated level with id ${id} (catalog has ${loadCatalog().length} entries)`);
  }
  return found;
}

export function levelCount(): number {
  return loadCatalog().length;
}

// ---------------------------------------------------------------------------
// Browser-safe static-import loader (M5-T1 item 3) — see module header.
// ---------------------------------------------------------------------------

const staticCatalog: readonly CuratedLevelRecord[] = parseLevelCatalog(rawLevelsJson);

/**
 * Browser-safe curated-level catalog: same three lookups as the node-path
 * functions above, sourced from the static JSON import instead of
 * `node:fs`. Intended consumer is `src/main.ts` (M3-T5, Lane D) — the
 * node-path lazy loader above remains what scripts/tests use.
 */
export const levelCatalog = {
  getLevel(id: number): CuratedLevelRecord {
    const found = staticCatalog.find((level) => level.id === id);
    if (!found) {
      throw new Error(`levels: no curated level with id ${id} (catalog has ${staticCatalog.length} entries)`);
    }
    return found;
  },
  hasLevel(id: number): boolean {
    return staticCatalog.some((level) => level.id === id);
  },
  levelCount(): number {
    return staticCatalog.length;
  },
};

// Curated-level catalog loader (plan §4 M5-T0). Deliberately does NOT do a
// static `import levelsJson from './levels.json'`: that file is generated
// and committed by M5-T1 only after the G2 difficulty gate passes (plan §2.3
// axis C) — a static import of a not-yet-existing file would fail
// `tsc --noEmit` for the whole project right now. Instead this module reads
// the file lazily from disk at call time, so it compiles and is unit-testable
// today (against the "not generated yet" error path and against hand-built
// fixtures via `parseLevelCatalog`), and starts serving real data with zero
// code changes the moment M5-T1 lands the file.
//
// Node-only by design (`node:fs`) — this is the loader used by scripts
// (gen-levels/report/pilot) and by tests (test/app.headless.test.ts etc.),
// all Node contexts. Browser wiring (main.ts) is a later-wave decision
// (M3-T5); Vite can bundle a plain `import levelsJson from './levels.json'`
// natively once the file exists, reusing `parseLevelCatalog`/
// `isCuratedLevelRecord` from here for validation without pulling `node:fs`
// into the client bundle.

import { readFileSync } from 'node:fs';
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

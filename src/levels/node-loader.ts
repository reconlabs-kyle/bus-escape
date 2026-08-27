// Node-only curated-level catalog loader (plan §4 M5-T0/M5-T1). Split out
// of src/levels/index.ts (originally the same file, both paths side by
// side) because that file's top-level `import { readFileSync } from
// 'node:fs'` made the WHOLE module — including its browser-safe
// `levelCatalog` export — a hard failure the instant a Vite browser bundle
// touched it, even though nothing browser-side actually called into the
// node:fs path (Lane D flagged this as a live build landmine: main.ts had
// to route around index.ts entirely with its own direct JSON import to
// avoid it). This file now owns 100% of the node:fs surface;
// src/levels/index.ts owns 0%.
//
// Lazy, cached, on-first-call (not a static `import levelsJson from
// './levels.json'`) — this predates M5-T1 actually landing levels.json and
// is kept as-is: it survives the file being absent (a clear thrown error
// naming the missing file) rather than failing `tsc --noEmit`/module-load
// for the whole program, which matters for scripts/tests that may run
// before `npm run gen:levels` in a fresh checkout.
//
// Node-only by design — this is the loader scripts (gen-levels/report/
// pilot) and node-environment tests use. Browser wiring is
// src/levels/index.ts's `levelCatalog` instead (M5-T1 item 3).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { CuratedLevelRecord } from '../core/types';
import { parseLevelCatalog } from './schema';

const LEVELS_JSON_PATH = fileURLToPath(new URL('./levels.json', import.meta.url));

let cache: readonly CuratedLevelRecord[] | null = null;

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

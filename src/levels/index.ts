// Browser-safe curated-level catalog (plan §4 M5-T1 item 3). This file has
// ZERO node builtin imports — it's safe for Vite to pull into the client
// bundle, which is the whole point: it used to sit alongside a node:fs
// lazy loader in this same file, and that loader's top-level `import {
// readFileSync } from 'node:fs'` made the WHOLE module (including this
// browser-safe part) a hard load-time failure the instant a browser bundle
// touched it — Lane D had to route src/main.ts around this file entirely
// with its own duplicate JSON import + validation to avoid the landmine.
// The node:fs path now lives entirely in ./node-loader.ts instead; that
// file is what scripts (gen-levels/report/pilot) and node-environment
// tests use, and it in turn depends on nothing here (both this file and
// node-loader.ts depend on ./schema.ts, not on each other).
//
// A plain static `import rawLevelsJson from './levels.json'`, resolved by
// whichever bundler processes this file (Vite for src/main.ts in the
// browser, Node/tsx/vitest's own JSON-import support everywhere else).
// Note: importing this module at all now requires levels.json to exist and
// parse successfully (a load-time import error) — that's fine since M5-T1
// commits levels.json in the same change that added this.

import rawLevelsJson from './levels.json';
import type { CuratedLevelRecord } from '../core/types';
import { parseLevelCatalog } from './schema';

export { isCuratedLevelRecord, isLevelData, parseLevelCatalog } from './schema';

const staticCatalog: readonly CuratedLevelRecord[] = parseLevelCatalog(rawLevelsJson);

/**
 * Browser-safe curated-level catalog — `getLevel`/`hasLevel`/`levelCount`,
 * the same three lookups (same names/signatures) as ./node-loader.ts's
 * node:fs-backed versions, grouped under one object here because a single
 * module can't export two functions both named `getLevel`. Intended
 * consumer is `src/main.ts` (M3-T5, Lane D).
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

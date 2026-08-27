// Shared grid-sizing helper for the offline pipeline scripts (pilot.ts,
// report.ts). difficulty.ts's BAND_TABLE.gridW/gridH (added M5-T1, EA-1
// follow-up) is now the single source of truth for per-band grid
// dimensions — this just reads them, so pilot/report use the exact same
// grid size the curated-50 pipeline (gen-levels.ts) and endless.ts do,
// instead of an independently-derived heuristic that could (and did:
// M6 quality-review finding, e.g. B1 49 vs. BAND_TABLE's 64 cells) drift
// out of sync with it.

import type { BandParams } from '../src/core/difficulty';

export function gridDimsForBand(band: BandParams): { w: number; h: number } {
  return { w: band.gridW, h: band.gridH };
}

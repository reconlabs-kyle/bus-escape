// Difficulty band table — calibration target for the generator (M1-T5) and
// the offline curated-50 pipeline (M5-T1). NOT observed fact and NOT a gate
// metric: every column here is a GENERATOR INPUT. The gate (G2, plan §6.2)
// judges bands by measured simulation OUTPUT (randomWinRate, slotPressureAvg,
// dependencyDepth) precisely so difficulty.ts can be recalibrated without
// redefining what "passing" means. If you are tempted to read a column of
// this file as evidence a band is harder, stop — that is generator input,
// not a game-play measurement (see plan §6.2 G2 confounding warning).

import type { VehicleKind } from './types';
import { MAX_GRID } from './rules';

export type Band = 'B1' | 'B2' | 'B3' | 'B4' | 'B5';

export type KindMix = Record<VehicleKind, number>;

export interface BandParams {
  band: Band;
  /** Inclusive curated level id range. */
  levelRange: [number, number];
  colorRange: [number, number];
  vehicleRange: [number, number];
  kindMix: KindMix;
  /** Generator input only — see file header. */
  targetFreeRatio: number;
  /**
   * EA-1 correction (2026-08-27, plan §"Execution Amendments"): this column
   * is NOT a difficulty axis. The shuffle-ablation control group measured
   * Δ = R(B5 params, B1 shuffle) − R(B5 params, B5 shuffle) = 0.0000 ≤ h
   * (reports/difficulty-report.md), which is the G2 branch rule's explicit
   * trigger for dropping "shuffleStrength as a second difficulty layer"
   * (plan §5 R1 mitigation 2) from the mitigation list entirely. Difficulty
   * separation across bands is carried instead by colors/vehicleCount/
   * densityMax/targetFreeRatio (the placement-bias driver) and kindMix —
   * see G2's re-judged (ㄷ) condition, now dependencyDepth-only. This field
   * is kept ONLY as a queue-shuffle *variety* knob (limitedShuffle's
   * lookahead window in generator.ts) — flavor/pacing, not a solved-ness
   * lever. Do not tune it expecting a difficulty change.
   */
  shuffleStrength: 'strong' | 'medium' | 'weak' | 'minimal';
  /** 'mask' = irregular lot shape; 'full' = full rectangular MAX_GRID (120 cells). */
  mask: 'mask' | 'full';
  /**
   * Explicit per-band grid dimensions (M5-T1, EA-1 follow-up: "M5-T1
   * 큐레이션은 밴드 그리드 치수를 명시적으로 확정할 것"). BAND_TABLE is now
   * the single source of truth for these — scripts/gen-levels.ts and
   * src/levels/endless.ts read them directly instead of re-deriving a
   * heuristic.
   *
   * Contract-defect note: scripts/pilot.ts and scripts/report.ts (Lane A,
   * already executed and committed pre-M5-T1) compute their OWN grid
   * dimensions via scripts/band-grid.ts's gridDimsForBand() heuristic, and
   * — a real defect this note documents rather than silently papering over
   * — never actually apply the `mask` policy above at all: every band in
   * that already-passed G2 population was generated on a full rectangular
   * grid, B1–B3 included. That population's G2 verdict is unaffected (G2
   * judges measured simulation OUTPUT trends across bands, not mask
   * shape), so it is not being re-run for this. The values below are
   * sized independently for the curated-50 pipeline specifically to
   * accommodate a REAL irregular mask for B1–B3 (see gen-levels.ts's
   * corner-cut mask builder) with comfortable MIN_SLACK_CELLS headroom
   * after cutting — they are close to but not identical to what
   * gridDimsForBand() would have picked for an unmasked grid.
   */
  gridW: number;
  gridH: number;
}

export const BAND_TABLE: readonly BandParams[] = [
  {
    band: 'B1',
    levelRange: [1, 10],
    colorRange: [2, 3],
    vehicleRange: [8, 14],
    kindMix: { car: 0.4, shortBus: 0.4, longBus: 0.2 },
    targetFreeRatio: 0.5,
    shuffleStrength: 'strong',
    mask: 'mask',
    gridW: 8,
    gridH: 8,
  },
  {
    band: 'B2',
    levelRange: [11, 20],
    colorRange: [3, 4],
    vehicleRange: [14, 22],
    kindMix: { car: 0.4, shortBus: 0.4, longBus: 0.2 },
    targetFreeRatio: 0.4,
    shuffleStrength: 'strong',
    mask: 'mask',
    gridW: 10,
    gridH: 9,
  },
  {
    band: 'B3',
    levelRange: [21, 30],
    colorRange: [4, 5],
    vehicleRange: [22, 30],
    kindMix: { car: 0.45, shortBus: 0.4, longBus: 0.15 },
    targetFreeRatio: 0.32,
    shuffleStrength: 'medium',
    mask: 'mask',
    gridW: 11,
    gridH: 10,
  },
  {
    band: 'B4',
    levelRange: [31, 40],
    colorRange: [5, 7],
    vehicleRange: [30, 40],
    kindMix: { car: 0.5, shortBus: 0.4, longBus: 0.1 },
    targetFreeRatio: 0.25,
    shuffleStrength: 'weak',
    mask: 'full',
    gridW: MAX_GRID.w,
    gridH: MAX_GRID.h,
  },
  {
    band: 'B5',
    levelRange: [41, 50],
    colorRange: [7, 8],
    // Upper bound is 43, not rules.MAX_VEHICLES (48) — see cell-budget note below.
    vehicleRange: [40, 43],
    kindMix: { car: 0.55, shortBus: 0.4, longBus: 0.05 },
    targetFreeRatio: 0.18,
    shuffleStrength: 'minimal',
    mask: 'full',
    gridW: MAX_GRID.w,
    gridH: MAX_GRID.h,
  },
];

export function bandForLevel(id: number): BandParams {
  const found = BAND_TABLE.find((b) => id >= b.levelRange[0] && id <= b.levelRange[1]);
  if (!found) {
    throw new Error(`difficulty: no band covers curated level id ${id} (expected 1..50)`);
  }
  return found;
}

/** Fraction of usable lot cells the generator is allowed to fill. */
export const DENSITY_MAX = 0.78;

/** Minimum slack (usableCells * DENSITY_MAX - Σ LENGTH[kind]) the generator
 * must leave; below this, placement retries are overwhelmingly likely to
 * fail (M1-T5 completion condition: raw success rate >= 40% at these
 * settings). Constraint: usableCells * DENSITY_MAX - Σ LENGTH[kind] >= MIN_SLACK_CELLS. */
export const MIN_SLACK_CELLS = 4;

// N1 arithmetic check (plan §7 changelog item 4, kept here verbatim as the
// record of why these two constants have these exact values):
//
//   Previous values (densityMax 0.75, B5 vehicleCount 44) at full B5
//   kindMix (car 24 / shortBus 18 / longBus 2) needed
//     24*LENGTH.car + 18*LENGTH.shortBus + 2*LENGTH.longBus
//       = 24*2 + 18*2 + 2*3 = 48 + 36 + 6 = 90 cells
//   against a budget of usableCells(120) * 0.75 = 90.0 cells exactly —
//   0.0 cells of slack, i.e. algebraically blocked (raw success rate could
//   not reach 40% no matter how many retries were spent).
//
//   Current values (densityMax 0.78, B5 vehicleCount capped at 43) at the
//   same kindMix rounding (car 24 / shortBus 17 / longBus 2) need
//     24*2 + 17*2 + 2*3 = 48 + 34 + 6 = 88 cells
//   against usableCells(120) * 0.78 = 93.6 cells — 5.6 cells of slack,
//   clearing MIN_SLACK_CELLS (4). Vehicle upper bound stays 43, not the
//   rules.MAX_VEHICLES data-model cap of 48: 48 longBuses alone would need
//   144 cells, already impossible under a 120-cell MAX_GRID.

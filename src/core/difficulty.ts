// Difficulty band table — calibration target for the generator (M1-T5) and
// the offline curated-50 pipeline (M5-T1). NOT observed fact and NOT a gate
// metric: every column here is a GENERATOR INPUT. The gate (G2, plan §6.2)
// judges bands by measured simulation OUTPUT (randomWinRate, slotPressureAvg,
// dependencyDepth) precisely so difficulty.ts can be recalibrated without
// redefining what "passing" means. If you are tempted to read a column of
// this file as evidence a band is harder, stop — that is generator input,
// not a game-play measurement (see plan §6.2 G2 confounding warning).

import type { VehicleKind } from './types';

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
  shuffleStrength: 'strong' | 'medium' | 'weak' | 'minimal';
  /** 'mask' = irregular lot shape; 'full' = full rectangular MAX_GRID (120 cells). */
  mask: 'mask' | 'full';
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

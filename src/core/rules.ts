// Observed, fixed rules extracted from screenshot measurement of the
// original game (spec T1/T3, plan §1.2/§1.3). NOT tuning knobs — do not
// change these to "balance" the game. Playable/assumed values that ARE
// meant to be tuned live in tuning.ts; band-calibration values live in
// difficulty.ts (P3 single-source-of-truth split).

import type { LevelData, VehicleKind } from './types';

/** Passenger capacity per vehicle kind. */
export const CAPACITY: Record<VehicleKind, number> = {
  car: 4,
  shortBus: 6,
  longBus: 10,
};

/** Logical grid-cell footprint per vehicle kind (axis-aligned). Note car and
 * shortBus share length 2 — they are visually differentiated only (0.8x
 * scale for car, see tuning.CAR_VISUAL_SCALE), never by collision shape. */
export const LENGTH: Record<VehicleKind, number> = {
  car: 2,
  shortBus: 2,
  longBus: 3,
};

export const FREE_SLOTS = 4;
export const LOCKED_SLOTS = 3;
export const TOTAL_SLOTS = FREE_SLOTS + LOCKED_SLOTS; // 7

/**
 * Slot count always used by generation/verification, regardless of how many
 * slots the player has actually unlocked.
 *
 * Monotonicity argument: boarding eligibility depends only on the SET of
 * currently-parked vehicle colors, never on which slot index a vehicle
 * occupies. Adding slots can only add parking capacity, which can only
 * enlarge the set of reachable states — so a level solvable with 4 slots
 * remains solvable with 5, 6, or 7. The reverse does not hold. Verifying at
 * the minimum (4) and playing at up to 7 is therefore safe; the opposite
 * (verify at 7, play at 4) would not be.
 */
export const VERIFY_SLOTS = FREE_SLOTS;

/**
 * Effective slot count for a running sim: an explicit override always wins,
 * then the level's own freeSlots, then the FREE_SLOTS default. Centralized
 * here so sim.ts/UI never each reimplement this precedence and drift.
 */
export function effectiveSlots(
  opts: { unlockedSlots?: number } | undefined,
  level: Pick<LevelData, 'freeSlots'>,
): number {
  return opts?.unlockedSlots ?? level.freeSlots ?? FREE_SLOTS;
}

/** Level parameter hard caps (spec T1 rule 9) — data-model ceilings, not
 * band targets. Band tables (difficulty.ts) use lower practical maxima
 * (e.g. B5 tops out at 43 vehicles, not 48) because 48 longBuses alone
 * would need 144 cells, already impossible under MAX_GRID. */
export const MAX_GRID = { w: 12, h: 10 } as const; // <= 120 cells
export const MAX_VEHICLES = 48;
export const MIN_COLORS = 2;
export const MAX_COLORS = 8;

// Single source of truth for every assumed/playtest-tunable value (spec
// §1.5, plan §1.5 + §5 R6). Screenshots could not measure these — they were
// picked deliberately and are expected to change during play-testing.
// Tests must only assert relative invariants against this file (e.g. "sort
// preserves per-color totals"), never hardcode these numbers (R6) — a
// tuning pass should never break the test suite.

import type { SimState } from './types';

/** Starting coin balance for a fresh save. */
export const INITIAL_COINS = 500;

/** Coin cost to unlock each of the 3 locked slots, in unlock order. */
export const SLOT_UNLOCK_COSTS: readonly [number, number, number] = [300, 600, 900];

/** Coin cost per booster use. */
export const BOOSTER_COST = { sort: 100, remix: 90, remove: 90 } as const;

/** Booster charges a fresh save starts with. */
export const INITIAL_BOOSTERS = { sort: 3, remix: 3, remove: 3 } as const;

const LEVEL_REWARD_BASE = 70;
const LEVEL_REWARD_PER_DIFFICULTY = 8;

/** Coin reward for clearing a level: a flat base plus a difficulty bonus
 * (difficulty is LevelData.difficulty, 1..10, clamped defensively here in
 * case a caller passes an out-of-range or generator-drifted value). */
export function levelReward(difficulty: number): number {
  const clamped = Math.min(10, Math.max(1, difficulty));
  return LEVEL_REWARD_BASE + clamped * LEVEL_REWARD_PER_DIFFICULTY;
}

/** Max reroll attempts within a single remix application before giving up
 * (booster stays unconsumed, applyBooster returns false — N5). Chosen so
 * the documented runtime worst case (N reroll attempts x 9 verify policies)
 * lines up with the plan's stated "at most 270 solves" runtime ceiling
 * figure (30 x 9 = 270); the runtime path itself is further capped by the
 * VerifyBudget passed to applyBooster (maxSolves <= 12, maxMs <= 400, R8) —
 * this constant only bounds the offline/property-test budget. */
export const REMIX_MAX_REROLLS = 30;

/** How many upcoming queue entries the UI pipeline visualization shows.
 * Purely a display concern — SimState.queue itself is not truncated. */
export const VISIBLE_QUEUE = 12;

/** Car is logically the same 2-cell footprint as shortBus (rules.LENGTH);
 * this visual-only scale plus seat-count differences are what let players
 * tell a 4-seat car apart from a 6-seat shortBus before it's parked. */
export const CAR_VISUAL_SCALE = 0.8;

/** Per-vehicle cosmetic tilt range in degrees (render layer only — never
 * affects grid occupancy/rules). */
export const TILT_DEG_RANGE: readonly [number, number] = [3, 6];

/**
 * Escape hatch for the "restart() preserves rngCursor=0, so a post-restart
 * remix repeats the same reroll" consequence accepted in sim-api.ts's
 * restart() contract note. Left off by default; flip locally if
 * play-testing shows the repeat-reroll behavior needs to differ per
 * restart instead of being fully deterministic.
 */
export const remixSaltPerRestart = false;

/**
 * Remix target definition (spec assumption, resolved as "recolor parked
 * buses", not "reshuffle the lot"): every vehicle currently parked in a
 * slot is eligible. Kept as the single implementation of this policy so a
 * future redefinition only touches one place (R6).
 */
export function remixTargets(state: SimState): number[] {
  return state.vehicles.filter((v) => v.zone === 'slot').map((v) => v.id);
}

// Single source of truth for every assumed/playtest-tunable value (spec
// §1.5, plan §1.5 + §5 R6). Screenshots could not measure these — they were
// picked deliberately and are expected to change during play-testing.
// Tests must only assert relative invariants against this file (e.g. "sort
// preserves per-color totals"), never hardcode these numbers (R6) — a
// tuning pass should never break the test suite.

import type { ColorId, SimState } from './types';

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

/** Historical sizing reference for the offline/property-test remix budget
 * (test/booster.test.ts's OFFLINE_REMIX_BUDGET.maxSolves = 270 = this x 9
 * verify policies, the plan's stated "at most 270 solves" runtime-ceiling
 * figure). EA-3 (plan Execution Amendments) replaced remix's old "N random
 * reroll guesses" design with a deterministic, priority-ordered swap
 * candidate list (tuning.ts's remixSwapCandidates) — sim.ts's
 * tryApplyRemix no longer bounds its search by this constant (every
 * candidate is a real, non-repeating, real attempt, so an arbitrary reroll
 * cap only discards legitimate options — measured to matter for roughly
 * half of real curated-50 stuck encounters, which have more than 30
 * candidates). It survives only as the number this budget-sizing figure
 * was originally derived from. */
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

export interface RemixSwapCandidate {
  /** The empty (boarded === 0) parked vehicle receiving the lot vehicle's
   * color. */
  parkedId: number;
  /** The lot vehicle receiving the parked vehicle's old color — same kind
   * (hence same capacity) as parkedId, so the swap is a true
   * transposition. */
  lotId: number;
}

/**
 * Remix candidate pairs (EA-3 — plan Execution Amendments; supersedes the
 * original "independently recolor every parked vehicle" reading, kept in
 * git history as the design this amendment replaces). A capacity-matched
 * color SWAP between an empty parked vehicle and a lot vehicle, not an
 * independent recolor.
 *
 * Why a swap and not a free recolor: at every reachable state in any
 * solvable level, a color's total remaining capacity (summed across lot +
 * parked vehicles) always exactly equals its remaining queue demand — this
 * is not a generator convention, it's forced by strict-FIFO
 * color-matched boarding (every board event decrements a queue color's
 * demand and a vehicle's remaining capacity in lockstep) plus the fixed
 * total-passengers-equals-total-capacity invariant (rule 9). Recoloring a
 * single vehicle in isolation moves capacity from its old color to its new
 * one with nothing moving the other way, which always breaks that
 * equality for BOTH colors (a shortfall for the old one — now more
 * queue demand than any vehicle can satisfy — and a surplus for the new
 * one — a vehicle that can never fully fill, permanently parked). A
 * same-kind swap (remainingCapacity(parked) === remainingCapacity(lot),
 * which holds automatically since an empty parked vehicle and a lot
 * vehicle are both always at full capacity) is a true transposition:
 * each color's total remaining capacity is exactly unchanged, so the
 * balance invariant is preserved by construction. That makes the swap
 * NECESSARY-condition-safe; a real solver.verify() (P2) is still what
 * gates final acceptance, since balance alone doesn't guarantee full
 * winnability (routing/ordering can still fail independently).
 *
 * Ordering (best candidate first): a lot vehicle whose color equals the
 * queue's current front wins — swapping it in makes the newly-recolored
 * parked vehicle match the front immediately, unstuck by rule 7's own
 * definition. Ties/others are ordered by how soon their color is next
 * needed in the remaining queue. A lot vehicle whose color appears
 * nowhere in the remaining queue is never a candidate — giving that color
 * to a parked vehicle could never let it board, permanently wasting a
 * slot for no benefit.
 *
 * Same-priority ties break by id, descending, same convention as
 * solver.ts's orderCandidates (solver.ts:104): generator.ts assigns ids in
 * insertion order and the reverse-insertion witness escape order is
 * highest-id-first, so preferring higher ids biases toward that witness
 * structure. Broken first by lotId (the vehicle staying in the lot after
 * the swap, still subject to the solver's future tap-order search —
 * parkedId's vehicle is already fixed in its slot, no analogous ordering
 * concern), then by parkedId (multiple empty parked vehicles can share the
 * same priority AND the same lotId, e.g. several same-color candidates for
 * one needed lot color — lotId alone doesn't fully disambiguate those).
 * Without this, tie order was incidental array iteration order (emptyParked
 * x lotVehicles nesting), not a rule.
 *
 * Partially-boarded parked vehicles are excluded as the parked side of any
 * pair (boarded > 0 means passengers are already recorded under its
 * current color — already decremented from `remaining` and unrelated to
 * its future capacity, so recoloring it helps nothing and only risks
 * confusion). Lot vehicles are always boarded === 0 by construction
 * (boarding only happens to parked vehicles), so this constraint is only
 * ever live on the parked side.
 */
export function remixSwapCandidates(state: SimState): RemixSwapCandidate[] {
  const emptyParked = state.vehicles.filter((v) => v.zone === 'slot' && v.boarded === 0);
  if (emptyParked.length === 0) return [];
  const lotVehicles = state.vehicles.filter((v) => v.zone === 'lot');
  if (lotVehicles.length === 0) return [];

  const firstQueuePosition = new Map<ColorId, number>();
  state.queue.forEach((color, i) => {
    if (!firstQueuePosition.has(color)) firstQueuePosition.set(color, i);
  });

  const scored: Array<RemixSwapCandidate & { priority: number }> = [];
  for (const p of emptyParked) {
    for (const v of lotVehicles) {
      if (p.kind !== v.kind) continue; // same kind === same capacity === a true transposition
      if (p.color === v.color) continue; // already the same color -- swapping would be a no-op
      const priority = firstQueuePosition.get(v.color);
      if (priority === undefined) continue; // v's color is never needed again -- not a useful swap
      scored.push({ parkedId: p.id, lotId: v.id, priority });
    }
  }
  scored.sort((a, b) => a.priority - b.priority || b.lotId - a.lotId || b.parkedId - a.parkedId);
  return scored.map(({ parkedId, lotId }) => ({ parkedId, lotId }));
}

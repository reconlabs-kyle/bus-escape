// Coin/booster/slot economy — pure functions over a plain state object, no
// DOM, no storage I/O (that's save.ts's job; ui/hud.ts and friends compose
// the two in Wave 4). Every number here is read from core/tuning.ts (the
// single source of truth, R6) — this file must not hardcode a coin amount,
// which is also what test/economy.test.ts's "relative invariants only" rule
// enforces from the outside.

import { BOOSTER_COST, levelReward, SLOT_UNLOCK_COSTS } from '../core/tuning';
import { FREE_SLOTS } from '../core/rules';
import type { BoosterKind, SaveData } from '../core/types';

/** The subset of SaveData the economy operates on — reuses SaveData's field
 * shapes directly (Pick) so the two never drift apart into two competing
 * definitions of what "coins/boosters/unlockedSlots" look like. */
export type EconomyState = Pick<SaveData, 'coins' | 'boosters' | 'unlockedSlots'>;

/** True iff `state` has at least `cost` coins. */
export function canAfford(state: EconomyState, cost: number): boolean {
  return state.coins >= cost;
}

/**
 * Buys one charge of `kind` at `tuning.BOOSTER_COST[kind]`. Returns `state`
 * unchanged (same values, by-value equal) when the balance is insufficient
 * — never throws, never partially applies.
 */
export function purchaseBooster(state: EconomyState, kind: BoosterKind): EconomyState {
  const cost = BOOSTER_COST[kind];
  if (!canAfford(state, cost)) return state;
  return {
    ...state,
    coins: state.coins - cost,
    boosters: { ...state.boosters, [kind]: state.boosters[kind] + 1 },
  };
}

/**
 * Spends one charge of `kind` from inventory (no coin cost — that's paid at
 * purchase time; this models using a charge the player already owns).
 * Returns `state` unchanged when the inventory count is already 0.
 */
export function consumeBooster(state: EconomyState, kind: BoosterKind): EconomyState {
  if (state.boosters[kind] <= 0) return state;
  return { ...state, boosters: { ...state.boosters, [kind]: state.boosters[kind] - 1 } };
}

/** Credits the coin reward for clearing a level of the given difficulty
 * (`tuning.levelReward`, which itself clamps to the valid 1..10 range). */
export function awardLevelReward(state: EconomyState, difficulty: number): EconomyState {
  return { ...state, coins: state.coins + levelReward(difficulty) };
}

/**
 * Coin cost of the next locked slot `state` would unlock, or `null` when
 * every slot in `tuning.SLOT_UNLOCK_COSTS` is already unlocked. Slots unlock
 * strictly in order, so this is always the single next price — never a
 * menu of choices.
 */
export function nextSlotUnlockCost(state: EconomyState): number | null {
  const lockedIndex = state.unlockedSlots - FREE_SLOTS;
  if (lockedIndex < 0 || lockedIndex >= SLOT_UNLOCK_COSTS.length) return null;
  return SLOT_UNLOCK_COSTS[lockedIndex] ?? null;
}

/**
 * Unlocks the next locked slot, charging `nextSlotUnlockCost(state)`.
 * Returns `state` unchanged when there is no next slot to unlock, or the
 * balance can't cover it. Does not touch `sim.setUnlockedSlots(n)` — the
 * caller (ui/slots.ts, Wave 4) is responsible for propagating the new
 * `unlockedSlots` count into the running Sim; this function only manages
 * the economy side of the purchase.
 */
export function unlockSlot(state: EconomyState): EconomyState {
  const cost = nextSlotUnlockCost(state);
  if (cost === null || !canAfford(state, cost)) return state;
  return { ...state, coins: state.coins - cost, unlockedSlots: state.unlockedSlots + 1 };
}

// Relative-invariant tests only (plan §4 M4-T1 / AC#3: "tuning.ts를 import한
// 상대 불변식만 — 수치 하드코딩 0건"). Every expected number below is derived
// from core/tuning.ts / core/rules.ts at test time, never typed as a literal
// — a tuning pass must never break this suite.

import { describe, expect, it } from 'vitest';
import {
  awardLevelReward,
  canAfford,
  consumeBooster,
  type EconomyState,
  nextSlotUnlockCost,
  purchaseBooster,
  unlockSlot,
} from '../src/ui/economy';
import { BOOSTER_COST, levelReward, SLOT_UNLOCK_COSTS } from '../src/core/tuning';
import { FREE_SLOTS } from '../src/core/rules';
import type { BoosterKind } from '../src/core/types';

const BOOSTER_KINDS: readonly BoosterKind[] = ['sort', 'remix', 'remove'];

function baseState(overrides: Partial<EconomyState> = {}): EconomyState {
  return {
    coins: 0,
    boosters: { sort: 0, remix: 0, remove: 0 },
    unlockedSlots: FREE_SLOTS,
    ...overrides,
  };
}

describe('purchaseBooster', () => {
  for (const kind of BOOSTER_KINDS) {
    it(`${kind}: with sufficient balance, coin decrease === BOOSTER_COST.${kind} and inventory +1`, () => {
      const cost = BOOSTER_COST[kind];
      const before = baseState({ coins: cost + 50 });
      const after = purchaseBooster(before, kind);
      expect(before.coins - after.coins).toBe(cost);
      expect(after.boosters[kind]).toBe(before.boosters[kind] + 1);
    });

    it(`${kind}: with exactly enough coins, purchase succeeds (boundary)`, () => {
      const cost = BOOSTER_COST[kind];
      const before = baseState({ coins: cost });
      const after = purchaseBooster(before, kind);
      expect(after.coins).toBe(0);
      expect(after.boosters[kind]).toBe(before.boosters[kind] + 1);
    });

    it(`${kind}: with insufficient balance, state (coins + inventory) is unchanged`, () => {
      const cost = BOOSTER_COST[kind];
      const before = baseState({ coins: cost - 1 });
      const after = purchaseBooster(before, kind);
      expect(after.coins).toBe(before.coins);
      expect(after.boosters[kind]).toBe(before.boosters[kind]);
    });
  }

  it('never purchases below a $0-or-more requirement regardless of BOOSTER_COST magnitude', () => {
    for (const kind of BOOSTER_KINDS) {
      const before = baseState({ coins: 0 });
      const after = purchaseBooster(before, kind);
      expect(canAfford(after, 0)).toBe(true); // coins never goes negative
      expect(after.coins).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('consumeBooster', () => {
  for (const kind of BOOSTER_KINDS) {
    it(`${kind}: with charges available, inventory decreases by exactly 1 and coins are untouched`, () => {
      const before = baseState({ coins: 123, boosters: { sort: 3, remix: 3, remove: 3 } });
      const after = consumeBooster(before, kind);
      expect(before.boosters[kind] - after.boosters[kind]).toBe(1);
      expect(after.coins).toBe(before.coins);
    });

    it(`${kind}: with 0 charges, state is unchanged (rejected)`, () => {
      const before = baseState({ coins: 50, boosters: { sort: 0, remix: 0, remove: 0 } });
      const after = consumeBooster(before, kind);
      expect(after).toEqual(before);
    });
  }
});

describe('awardLevelReward', () => {
  it('credits exactly levelReward(difficulty) for a range of difficulties', () => {
    for (const difficulty of [1, 3, 5, 7, 10]) {
      const before = baseState({ coins: 40 });
      const after = awardLevelReward(before, difficulty);
      expect(after.coins - before.coins).toBe(levelReward(difficulty));
    }
  });

  it('is additive: two awards equal one award of the summed reward', () => {
    const before = baseState({ coins: 0 });
    const oneAward = awardLevelReward(before, 4);
    const twoAwards = awardLevelReward(oneAward, 6);
    expect(twoAwards.coins).toBe(levelReward(4) + levelReward(6));
  });
});

describe('nextSlotUnlockCost / unlockSlot', () => {
  it('reports the SLOT_UNLOCK_COSTS entry matching how many locked slots remain', () => {
    for (let i = 0; i < SLOT_UNLOCK_COSTS.length; i += 1) {
      const state = baseState({ unlockedSlots: FREE_SLOTS + i, coins: 0 });
      expect(nextSlotUnlockCost(state)).toBe(SLOT_UNLOCK_COSTS[i]);
    }
  });

  it('returns null once every SLOT_UNLOCK_COSTS entry has been unlocked', () => {
    const state = baseState({ unlockedSlots: FREE_SLOTS + SLOT_UNLOCK_COSTS.length, coins: 999_999 });
    expect(nextSlotUnlockCost(state)).toBeNull();
    expect(unlockSlot(state)).toEqual(state);
  });

  it('with sufficient balance, coin decrease === the reported next-slot cost and unlockedSlots +1', () => {
    for (let i = 0; i < SLOT_UNLOCK_COSTS.length; i += 1) {
      const cost = SLOT_UNLOCK_COSTS[i] as number;
      const before = baseState({ unlockedSlots: FREE_SLOTS + i, coins: cost + 25 });
      const after = unlockSlot(before);
      expect(before.coins - after.coins).toBe(cost);
      expect(after.unlockedSlots).toBe(before.unlockedSlots + 1);
    }
  });

  it('with insufficient balance, state is unchanged (rejected)', () => {
    const cost = SLOT_UNLOCK_COSTS[0] as number;
    const before = baseState({ unlockedSlots: FREE_SLOTS, coins: cost - 1 });
    const after = unlockSlot(before);
    expect(after).toEqual(before);
  });
});

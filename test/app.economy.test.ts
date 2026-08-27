// Wave 4 economy wiring — the CreateAppOptions.economy adapter, the
// economy-aware `hasAffordableEscape` lost-refinement, and the
// purchaseBooster/useBooster/unlockNextSlot AppApi surface (plan §4 M4,
// "app 경제 배선": stuck ∧ (no OWNED usable booster) ∧ (cannot afford one
// that would help) ∧ (cannot afford the next locked slot) => 'lost').
//
// test/app.headless.test.ts already pins the pre-Wave-4, no-adapter
// behavior (hasObservableEscape, sim-only) — this file is additive
// coverage for everything that changes once an economy adapter IS present,
// plus isolated unit coverage of the new pure `hasAffordableEscape`
// function (mirroring that file's own "exact AND-condition" synthetic-fake
// pattern, since a real mid-game Sim can never make all 3
// canApplyBooster false at once — see that file's comment).

import { describe, expect, it } from 'vitest';
import type { LevelData } from '../src/core/types';
import type { SimApi } from '../src/core/sim-api';
import { generateLevel } from '../src/core/generator';
import { FREE_SLOTS, TOTAL_SLOTS } from '../src/core/rules';
import { BOOSTER_COST, INITIAL_COINS, levelReward, SLOT_UNLOCK_COSTS } from '../src/core/tuning';
import { createApp, hasAffordableEscape } from '../src/game/app';
import { Sim } from '../src/core/sim';
import { createNullRenderer } from '../src/game/null-renderer';
import { createSaveStore, defaultSaveData, type StorageLike } from '../src/ui/save';
import { smallGeneratorParams } from './fixtures';

/** In-memory StorageLike fake (same shape as save.test.ts's, inlined here
 * so this file doesn't reach across test files, matching the project's
 * existing convention — see app.headless.test.ts's deadlockLevel comment). */
class MemoryStorage implements StorageLike {
  private data = new Map<string, string>();
  getItem(key: string): string | null {
    return this.data.has(key) ? (this.data.get(key) as string) : null;
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
}

// Same construction as app.headless.test.ts's deadlockLevel, generalized to
// a configurable vehicle count: `vehicleCount` same-color (color 1) cars,
// queue entirely color 0. Once all are tapped/parked, sort is structurally
// false (no queue/parked color overlap — hasSortableMatch) and remove is
// false (no lot vehicles left), but remix stays true (parked vehicles exist
// to recolor) — a clean single-lever fixture for exercising the
// remix-specific affordability branch of hasAffordableEscape end to end.
// Parametrized (rather than fixed at 4) because reaching an actual 'stuck'
// state requires filling EVERY active slot — a fixed-4 fixture stops
// deadlocking the moment saveData.unlockedSlots is raised past 4 (Wave 4's
// unlockedSlots-from-save wiring seeds the Sim with more active slots than
// vehicles, so 3 slots stay empty and isDeadlocked() never triggers).
function deadlockLevel(id: number, vehicleCount = 4): LevelData {
  return {
    id,
    grid: { w: vehicleCount, h: 2 },
    vehicles: Array.from({ length: vehicleCount }, (_, i) => ({
      id: i + 1,
      kind: 'car' as const,
      color: 1 as const,
      dir: 'N' as const,
      anchor: [i, 1] as [number, number],
    })),
    queue: Array.from({ length: vehicleCount }, () => 0 as const),
    freeSlots: FREE_SLOTS,
    difficulty: 4,
  };
}

/**
 * Same construction as deadlockLevel(), plus one extra same-kind ('car')
 * vehicle (id vehicleCount+1) whose color matches what the queue needs,
 * left UNTAPPED in the lot (see driveToStuck's `tapCount` param, which must
 * be passed as `vehicleCount` here to avoid tapping it). EA-3 (Wave 4
 * round-3 verification, src/core/sim.ts commit 9a3bb11) redefined remix as
 * a capacity-matched color SWAP between an empty parked vehicle and a
 * same-kind LOT vehicle — deadlockLevel() alone always ends up with a fully
 * empty lot once every vehicle is tapped (driveToStuck's old default), which
 * leaves remix with no swap partner at all (canApplyBooster('remix') ===
 * false). This fixture is for tests that specifically need remix to stay
 * structurally usable while stuck; tests asserting the OPPOSITE (remix
 * correctly false, e.g. the lost-determination tests) should keep using the
 * plain deadlockLevel() + full-tap driveToStuck().
 */
function deadlockLevelWithSwapTarget(id: number, vehicleCount = 4): LevelData {
  const level = deadlockLevel(id, vehicleCount);
  return {
    ...level,
    grid: { w: vehicleCount + 1, h: 2 },
    vehicles: [...level.vehicles, { id: vehicleCount + 1, kind: 'car', color: 0, dir: 'N', anchor: [vehicleCount, 1] }],
  };
}

function driveToStuck(app: ReturnType<typeof createApp>, level: LevelData, tapCount = level.vehicles.length): void {
  app.loadLevel(level.id);
  for (let id = 1; id <= tapCount; id++) app.sim.tap(id);
}

describe('hasAffordableEscape — pure-function unit coverage (economy-aware refinement)', () => {
  function fakeSim(canApply: Partial<Record<'sort' | 'remix' | 'remove', boolean>>): SimApi {
    return {
      status: 'stuck',
      snapshot: () => ({
        vehicles: [],
        slots: [],
        queue: [0],
        passengers: [],
        remaining: 1,
        status: 'stuck',
        unlockedSlots: FREE_SLOTS,
        rngCursor: 0,
      }),
      tap: () => 'rejected',
      step: () => false,
      settle: () => {},
      setUnlockedSlots: () => {},
      canApplyBooster: (kind) => canApply[kind] ?? false,
      getRemoveTargets: () => [],
      applyBooster: () => false,
      restart: () => {},
    };
  }

  it('false when nothing is structurally usable and no slot is affordable', () => {
    const economy = { coins: 0, boosters: { sort: 0, remix: 0, remove: 0 }, unlockedSlots: TOTAL_SLOTS, v: 1 as const, level: 1 };
    expect(hasAffordableEscape(fakeSim({}), economy)).toBe(false);
  });

  it('true when a structurally-usable booster is already OWNED, regardless of coins', () => {
    const economy = { coins: 0, boosters: { sort: 0, remix: 1, remove: 0 }, unlockedSlots: TOTAL_SLOTS, v: 1 as const, level: 1 };
    expect(hasAffordableEscape(fakeSim({ remix: true }), economy)).toBe(true);
  });

  it('true when a structurally-usable booster is unowned but affordable to buy', () => {
    const economy = {
      coins: BOOSTER_COST.remix,
      boosters: { sort: 0, remix: 0, remove: 0 },
      unlockedSlots: TOTAL_SLOTS,
      v: 1 as const,
      level: 1,
    };
    expect(hasAffordableEscape(fakeSim({ remix: true }), economy)).toBe(true);
  });

  it('DIFFERS FROM hasObservableEscape: false when a booster is structurally usable but neither owned nor affordable', () => {
    const economy = {
      coins: BOOSTER_COST.remix - 1,
      boosters: { sort: 0, remix: 0, remove: 0 },
      unlockedSlots: TOTAL_SLOTS,
      v: 1 as const,
      level: 1,
    };
    // hasObservableEscape(sim) would return true here (canApplyBooster alone
    // is sufficient for it) — this is exactly the gap Wave 4's economy
    // wiring closes.
    expect(hasAffordableEscape(fakeSim({ remix: true }), economy)).toBe(false);
  });

  it('true via the slot-unlock path alone when no booster helps but the next slot is affordable', () => {
    const economy = {
      coins: SLOT_UNLOCK_COSTS[0],
      boosters: { sort: 0, remix: 0, remove: 0 },
      unlockedSlots: FREE_SLOTS,
      v: 1 as const,
      level: 1,
    };
    expect(hasAffordableEscape(fakeSim({}), economy)).toBe(true);
  });

  it('false when no booster helps and the next slot exists but is unaffordable', () => {
    const economy = {
      coins: SLOT_UNLOCK_COSTS[0] - 1,
      boosters: { sort: 0, remix: 0, remove: 0 },
      unlockedSlots: FREE_SLOTS,
      v: 1 as const,
      level: 1,
    };
    expect(hasAffordableEscape(fakeSim({}), economy)).toBe(false);
  });

  it('false when no booster helps and every slot is already unlocked (nothing left to buy)', () => {
    const economy = {
      coins: 999_999,
      boosters: { sort: 0, remix: 0, remove: 0 },
      unlockedSlots: TOTAL_SLOTS,
      v: 1 as const,
      level: 1,
    };
    expect(hasAffordableEscape(fakeSim({}), economy)).toBe(false);
  });
});

describe('createApp — no economy adapter (backward-compatible default)', () => {
  it('saveData reads as defaultSaveData(), every mutator is a false-returning no-op', () => {
    const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [deadlockLevel(401)] });
    expect(app.saveData).toEqual(defaultSaveData());
    expect(app.purchaseBooster('sort')).toBe(false);
    expect(app.unlockNextSlot()).toBe(false);
    expect(app.saveData).toEqual(defaultSaveData());
  });
});

describe('createApp — economy adapter wiring', () => {
  it('loads saveData from the injected store at construction', () => {
    const storage = new MemoryStorage();
    const store = createSaveStore(storage);
    store.save({ v: 1, level: 7, coins: 1234, boosters: { sort: 1, remix: 2, remove: 3 }, unlockedSlots: 5 });

    const app = createApp({
      renderer: createNullRenderer(),
      bridge: 'immediate',
      levels: [deadlockLevel(402)],
      economy: { store },
    });
    expect(app.saveData).toEqual({ v: 1, level: 7, coins: 1234, boosters: { sort: 1, remix: 2, remove: 3 }, unlockedSlots: 5 });
  });

  it('seeds a loaded level\'s active slot count from saveData.unlockedSlots, not the level\'s bare freeSlots', () => {
    const storage = new MemoryStorage();
    const store = createSaveStore(storage);
    store.save({ v: 1, level: 1, coins: 0, boosters: { sort: 0, remix: 0, remove: 0 }, unlockedSlots: 6 });

    const app = createApp({
      renderer: createNullRenderer(),
      bridge: 'immediate',
      levels: [deadlockLevel(403)], // freeSlots: 4
      economy: { store },
    });
    app.loadLevel(403);
    expect(app.sim.snapshot().unlockedSlots).toBe(6);
  });

  it('persists loadLevel\'s current id into saveData.level', () => {
    const storage = new MemoryStorage();
    const store = createSaveStore(storage);
    const level = deadlockLevel(404);
    const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
    app.loadLevel(404);
    expect(app.saveData.level).toBe(404);
    expect(store.load().level).toBe(404);
  });

  describe('purchaseBooster', () => {
    it('succeeds, deducts coins, increments inventory, and persists', () => {
      const storage = new MemoryStorage();
      const store = createSaveStore(storage);
      const level = deadlockLevel(405);
      const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
      app.loadLevel(405);
      const before = app.saveData;
      expect(app.purchaseBooster('sort')).toBe(true);
      expect(before.coins - app.saveData.coins).toBe(BOOSTER_COST.sort);
      expect(app.saveData.boosters.sort).toBe(before.boosters.sort + 1);
      expect(store.load()).toEqual(app.saveData); // persisted
    });

    it('fails and leaves saveData unchanged on insufficient balance', () => {
      const storage = new MemoryStorage();
      const store = createSaveStore(storage);
      store.save({ v: 1, level: 1, coins: 0, boosters: { sort: 0, remix: 0, remove: 0 }, unlockedSlots: FREE_SLOTS });
      const level = deadlockLevel(406);
      const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
      app.loadLevel(406);
      const before = app.saveData;
      expect(app.purchaseBooster('sort')).toBe(false);
      expect(app.saveData).toEqual(before);
    });

    it('onSaveDataChange fires on a successful purchase, not on a rejected one', () => {
      const storage = new MemoryStorage();
      const store = createSaveStore(storage);
      const level = deadlockLevel(407);
      const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
      app.loadLevel(407);
      let fired = 0;
      app.onSaveDataChange(() => fired++);
      expect(app.purchaseBooster('sort')).toBe(true);
      expect(fired).toBe(1);

      store.save({ v: 1, level: 1, coins: 0, boosters: { sort: 0, remix: 0, remove: 0 }, unlockedSlots: FREE_SLOTS });
      const app2 = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
      app2.loadLevel(407);
      let fired2 = 0;
      app2.onSaveDataChange(() => fired2++);
      expect(app2.purchaseBooster('sort')).toBe(false);
      expect(fired2).toBe(0);
    });
  });

  describe('useBooster — N5 extended across the economy boundary', () => {
    it('fails with 0 owned charges even when a purchase would be affordable (never auto-purchases)', () => {
      const storage = new MemoryStorage();
      const store = createSaveStore(storage);
      store.save({ v: 1, level: 1, coins: INITIAL_COINS, boosters: { sort: 0, remix: 0, remove: 0 }, unlockedSlots: FREE_SLOTS });
      const level = deadlockLevel(408);
      const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
      driveToStuck(app, level);
      const before = app.saveData;
      expect(app.useBooster('remix')).toBe(false);
      expect(app.saveData).toEqual(before);
      expect(app.status).toBe('stuck'); // unchanged — never silently applied
    });

    it('on sim-level rejection (no real effect), the owned charge is NOT consumed and status is untouched', () => {
      const storage = new MemoryStorage();
      const store = createSaveStore(storage);
      // coins cover a remix purchase so the position stays merely 'stuck'
      // (escapable via remix, which IS structurally usable here — a swap
      // target is left untapped, EA-3) rather than 'lost' — the owned SORT
      // charge under test is structurally useless for this fixture
      // regardless of ownership, which is the whole point.
      store.save({ v: 1, level: 1, coins: BOOSTER_COST.remix, boosters: { sort: 1, remix: 0, remove: 0 }, unlockedSlots: FREE_SLOTS });
      const level = deadlockLevelWithSwapTarget(409);
      const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
      driveToStuck(app, level, 4); // leaves the swap-target vehicle (id 5) untapped
      // sort is structurally false for this fixture (queue/parked colors
      // never overlap) — sim.applyBooster('sort') must return false.
      expect(app.sim.canApplyBooster('sort')).toBe(false);
      const before = app.saveData;
      expect(app.useBooster('sort')).toBe(false);
      expect(app.saveData).toEqual(before); // charge NOT consumed
      expect(app.status).toBe('stuck');
    });

    it('on sim-level success, the owned charge IS consumed, persisted, and status recovers (D1: through to won, since useBooster now auto-settle()s)', () => {
      const storage = new MemoryStorage();
      const store = createSaveStore(storage);
      store.save({ v: 1, level: 1, coins: 0, boosters: { sort: 0, remix: 1, remove: 0 }, unlockedSlots: FREE_SLOTS });
      const level = deadlockLevelWithSwapTarget(410);
      const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
      driveToStuck(app, level, 4); // leaves the swap-target vehicle (id 5) untapped
      expect(app.status).toBe('stuck');
      const before = app.saveData;
      expect(app.useBooster('remix')).toBe(true);
      expect(app.saveData.boosters.remix).toBe(before.boosters.remix - 1);
      expect(store.load().boosters.remix).toBe(before.boosters.remix - 1); // persisted
      // EA-3: remix swaps colors between one empty parked car and the
      // swap-target lot car — the parked car ends up matching the queue's
      // color, and its own capacity (4) exactly matches the queue length
      // (4), so the ENTIRE queue drains in that one settle() pass (D1 fix:
      // useBooster now calls settle() automatically after a successful
      // application, matching the real game path). 'playing'-only recovery
      // (escape without an immediate win) is covered by the slot-unlock R9
      // tests below, where unlocking an empty slot can't itself board
      // anyone.
      expect(app.status).toBe('won');
      // M1 regression (Wave 4 round-2 verification): this exact scenario —
      // a booster application that drains the whole queue and wins the
      // level in one call — is precisely what previously lost the win
      // reward. The bug: useBooster captured `consumeBooster(saveData,
      // kind)` as a snapshot BEFORE calling applyBooster, then
      // unconditionally setSaveData()'d that stale snapshot AFTER —
      // silently overwriting (and discarding) the coins awardReward()
      // credits synchronously off the 'win' SimEvent fired from inside
      // applyBooster/settle. The reward must survive, on top of the
      // booster charge decrement already asserted above.
      expect(app.saveData.coins).toBe(before.coins + levelReward(level.difficulty));
      expect(store.load().coins).toBe(before.coins + levelReward(level.difficulty));
    });

    it('routes through the SAME accounting when called via app.sim.applyBooster directly (input.ts\'s remove-tap path)', () => {
      const storage = new MemoryStorage();
      const store = createSaveStore(storage);
      store.save({ v: 1, level: 1, coins: 0, boosters: { sort: 0, remix: 1, remove: 0 }, unlockedSlots: FREE_SLOTS });
      const level = deadlockLevelWithSwapTarget(411);
      const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
      driveToStuck(app, level, 4); // leaves the swap-target vehicle (id 5) untapped
      const before = app.saveData;
      // Bypasses AppApi.useBooster entirely — this is exactly what
      // game/input.ts's remove-target-mode tap handler calls.
      expect(app.sim.applyBooster('remix')).toBe(true);
      expect(app.saveData.boosters.remix).toBe(before.boosters.remix - 1);
    });
  });

  describe('unlockNextSlot', () => {
    it('succeeds, deducts the correct tiered cost, updates sim.unlockedSlots, and persists', () => {
      const storage = new MemoryStorage();
      const store = createSaveStore(storage);
      store.save({ v: 1, level: 1, coins: SLOT_UNLOCK_COSTS[0], boosters: { sort: 0, remix: 0, remove: 0 }, unlockedSlots: FREE_SLOTS });
      const level = deadlockLevel(412);
      const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
      app.loadLevel(412);
      expect(app.unlockNextSlot()).toBe(true);
      expect(app.saveData.coins).toBe(0);
      expect(app.saveData.unlockedSlots).toBe(FREE_SLOTS + 1);
      expect(app.sim.snapshot().unlockedSlots).toBe(FREE_SLOTS + 1);
      expect(store.load().unlockedSlots).toBe(FREE_SLOTS + 1);
    });

    it('fails on insufficient balance, leaving saveData and sim unchanged', () => {
      const storage = new MemoryStorage();
      const store = createSaveStore(storage);
      store.save({
        v: 1,
        level: 1,
        coins: SLOT_UNLOCK_COSTS[0] - 1,
        boosters: { sort: 0, remix: 0, remove: 0 },
        unlockedSlots: FREE_SLOTS,
      });
      const level = deadlockLevel(413);
      const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
      app.loadLevel(413);
      const before = app.saveData;
      expect(app.unlockNextSlot()).toBe(false);
      expect(app.saveData).toEqual(before);
      expect(app.sim.snapshot().unlockedSlots).toBe(FREE_SLOTS);
    });

    it('unlocking a slot can itself escape a stuck position (R9), independent of any booster', () => {
      const storage = new MemoryStorage();
      const store = createSaveStore(storage);
      store.save({
        v: 1,
        level: 1,
        coins: SLOT_UNLOCK_COSTS[0],
        boosters: { sort: 0, remix: 0, remove: 0 },
        unlockedSlots: FREE_SLOTS,
      });
      const level = deadlockLevel(414);
      const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
      driveToStuck(app, level);
      expect(app.status).toBe('stuck');
      expect(app.unlockNextSlot()).toBe(true);
      expect(app.status).toBe('playing');
    });

    it('M1 regression (defensive): a win triggered synchronously by the settle() inside unlockNextSlot preserves the reward', () => {
      // Unreachable via any REAL level construction under today's boarding
      // rules — unlocking a slot alone can never newly board anyone (no
      // color match is introduced), so the settle() call inside
      // unlockNextSlot is always a no-op in practice (see app.ts's own doc
      // comment on that call site). This test forces the same trigger
      // tryUseBooster's M1 regression test exercises for real (a 'win'
      // SimEvent firing synchronously mid-call, crediting a reward via
      // awardReward() before unlockNextSlot's own setSaveData() call) by
      // monkey-patching Sim.prototype.settle for the duration of this one
      // call — proving the identical fix applied to this call site is
      // correct, so a future rule change that DOES make it reachable
      // doesn't silently reintroduce the bug.
      const storage = new MemoryStorage();
      const store = createSaveStore(storage);
      store.save({
        v: 1,
        level: 1,
        coins: SLOT_UNLOCK_COSTS[0],
        boosters: { sort: 0, remix: 0, remove: 0 },
        unlockedSlots: FREE_SLOTS,
      });
      const level = deadlockLevel(431);
      const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
      app.loadLevel(431);

      const originalSettle = Sim.prototype.settle;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- reaching into Sim's private runtime fields for a synthetic win, test-only
      Sim.prototype.settle = function (this: any) {
        this.queueEntries = [];
        this.simStatus = 'won';
        this.emit({ type: 'win' });
      };
      let unlocked: boolean;
      try {
        unlocked = app.unlockNextSlot();
      } finally {
        Sim.prototype.settle = originalSettle;
      }

      expect(unlocked).toBe(true);
      expect(app.status).toBe('won');
      // coins: SLOT_UNLOCK_COSTS[0] (paid for the unlock) + levelReward
      // (credited by the synthetic win) - SLOT_UNLOCK_COSTS[0] (the actual
      // deduction) = levelReward alone — proving the reward survived the
      // unlock's own economy commit rather than being clobbered by a patch
      // computed from a pre-mutation snapshot.
      expect(app.saveData.coins).toBe(levelReward(level.difficulty));
      expect(store.load().coins).toBe(levelReward(level.difficulty));
    });
  });

  describe('level-clear reward', () => {
    it('awards exactly levelReward(difficulty) once, on the win event', () => {
      const storage = new MemoryStorage();
      const store = createSaveStore(storage);
      store.save({ v: 1, level: 1, coins: 0, boosters: { sort: 0, remix: 0, remove: 0 }, unlockedSlots: FREE_SLOTS });

      const generated = generateLevel(smallGeneratorParams({ id: 415, seed: 415 }));
      if (!generated) throw new Error('app.economy.test: failed to generate level seed=415');
      const { level, taps } = generated;

      const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
      app.loadLevel(level.id);
      let changeCount = 0;
      app.onSaveDataChange(() => changeCount++);

      for (const vehicleId of taps) app.sim.tap(vehicleId); // D1: tap() alone auto-settles
      expect(app.status).toBe('won');
      expect(app.saveData.coins).toBe(levelReward(level.difficulty));
      expect(store.load().coins).toBe(levelReward(level.difficulty));
      expect(changeCount).toBe(1); // exactly one reward credit, not one per event
    });
  });

  describe('economy-aware lost determination end to end', () => {
    it('WITHOUT enough coins/charges and no slot to unlock, a stuck position becomes lost (differs from the no-adapter fallback)', () => {
      const storage = new MemoryStorage();
      const store = createSaveStore(storage);
      store.save({
        v: 1,
        level: 1,
        coins: 0,
        boosters: { sort: 0, remix: 0, remove: 0 },
        unlockedSlots: TOTAL_SLOTS, // nothing left to unlock either
      });
      const level = deadlockLevel(416, TOTAL_SLOTS);
      const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
      driveToStuck(app, level);
      // EA-3 (Wave 4 round-3 verification): plain deadlockLevel() taps
      // every vehicle, leaving the lot fully empty — remix (now a
      // capacity-matched color SWAP, src/core/sim.ts commit 9a3bb11) has no
      // same-kind lot vehicle to swap with, so it is correctly structurally
      // false here too, same as sort/remove. All 3 canApplyBooster false is
      // now sim-level constructible (previously remix's old "any parked
      // vehicle" check made this unreachable) — with an economy adapter and
      // 0 coins/0 charges/no locked slots left on top of that, it is a
      // genuine dead end.
      expect(app.sim.canApplyBooster('sort')).toBe(false);
      expect(app.sim.canApplyBooster('remix')).toBe(false);
      expect(app.sim.canApplyBooster('remove')).toBe(false);
      expect(app.status).toBe('lost');
    });

    it('an owned charge keeps the SAME position at "stuck", not "lost"', () => {
      const storage = new MemoryStorage();
      const store = createSaveStore(storage);
      store.save({
        v: 1,
        level: 1,
        coins: 0,
        boosters: { sort: 0, remix: 1, remove: 0 },
        unlockedSlots: TOTAL_SLOTS,
      });
      const level = deadlockLevelWithSwapTarget(417, TOTAL_SLOTS);
      const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
      driveToStuck(app, level, TOTAL_SLOTS); // leaves the swap-target vehicle untapped
      expect(app.status).toBe('stuck');
      expect(app.status).not.toBe('lost');
    });

    it('a merely-affordable-to-buy booster (0 owned charges) also keeps the position at "stuck"', () => {
      const storage = new MemoryStorage();
      const store = createSaveStore(storage);
      store.save({
        v: 1,
        level: 1,
        coins: BOOSTER_COST.remix,
        boosters: { sort: 0, remix: 0, remove: 0 },
        unlockedSlots: TOTAL_SLOTS,
      });
      const level = deadlockLevelWithSwapTarget(418, TOTAL_SLOTS);
      const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
      driveToStuck(app, level, TOTAL_SLOTS); // leaves the swap-target vehicle untapped
      expect(app.status).toBe('stuck');
      expect(app.status).not.toBe('lost');
    });

    it('once lost, status stays lost even if refreshed repeatedly (latched, per the pre-existing lostLatched contract)', () => {
      const storage = new MemoryStorage();
      const store = createSaveStore(storage);
      store.save({ v: 1, level: 1, coins: 0, boosters: { sort: 0, remix: 0, remove: 0 }, unlockedSlots: TOTAL_SLOTS });
      const level = deadlockLevel(419, TOTAL_SLOTS);
      const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
      driveToStuck(app, level);
      expect(app.status).toBe('lost');
      expect(app.status).toBe('lost'); // re-read, still latched
    });

    it('restart() recovers a lost position back to playing', () => {
      const storage = new MemoryStorage();
      const store = createSaveStore(storage);
      store.save({ v: 1, level: 1, coins: 0, boosters: { sort: 0, remix: 0, remove: 0 }, unlockedSlots: TOTAL_SLOTS });
      const level = deadlockLevel(420, TOTAL_SLOTS);
      const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
      driveToStuck(app, level);
      expect(app.status).toBe('lost');
      app.restart();
      expect(app.status).toBe('playing');
    });
  });
});

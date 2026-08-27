import { describe, expect, it } from 'vitest';
import { Sim } from '../src/core/sim';
import type { LevelData } from '../src/core/types';
import type { SimEmission } from '../src/core/events';

// 4 same-color (1) cars, each immediately tappable into its own column, 4
// free slots — parking all 4 leaves every active slot full of color 1 while
// the entire queue is color 0: rule 7's stuck condition exactly.
function deadlockLevel(): LevelData {
  return {
    id: 904,
    grid: { w: 4, h: 2 },
    vehicles: [
      { id: 1, kind: 'car', color: 1, dir: 'N', anchor: [0, 1] },
      { id: 2, kind: 'car', color: 1, dir: 'N', anchor: [1, 1] },
      { id: 3, kind: 'car', color: 1, dir: 'N', anchor: [2, 1] },
      { id: 4, kind: 'car', color: 1, dir: 'N', anchor: [3, 1] },
    ],
    queue: [0, 0, 0, 0],
    freeSlots: 4,
    difficulty: 1,
  };
}

// Same shape, but the 4th vehicle already carries the queue's color (0) —
// parking all 4 must NOT be stuck (a matching parked vehicle exists).
function deadlockLevelWithMatch(): LevelData {
  const level = deadlockLevel();
  return { ...level, id: 905, vehicles: level.vehicles.map((v, i) => (i === 3 ? { ...v, color: 0 } : v)) };
}

describe('sim.deadlock: rule 7 detection', () => {
  it('fires stuck exactly once when all active slots fill with non-matching colors', () => {
    const events: SimEmission[] = [];
    const sim = new Sim(deadlockLevel(), { unlockedSlots: 4, onEvent: (e) => events.push(e) });
    for (let id = 1; id <= 4; id++) expect(sim.tap(id)).toBe('exited');
    expect(sim.status).toBe('stuck');
    expect(events.filter((e) => e.event.type === 'stuck')).toHaveLength(1);
  });

  it('does not report stuck while a slot is still free', () => {
    const sim = new Sim(deadlockLevel(), { unlockedSlots: 4 });
    for (let id = 1; id <= 3; id++) sim.tap(id);
    expect(sim.status).toBe('playing');
  });

  it('does not report stuck when a parked vehicle matches the queue front color', () => {
    const sim = new Sim(deadlockLevelWithMatch(), { unlockedSlots: 4 });
    for (let id = 1; id <= 4; id++) sim.tap(id);
    expect(sim.status).toBe('playing');
  });

  it('rejects taps once stuck, leaving state unchanged', () => {
    const sim = new Sim(deadlockLevel(), { unlockedSlots: 4 });
    for (let id = 1; id <= 4; id++) sim.tap(id);
    expect(sim.status).toBe('stuck');
    const before = sim.snapshot();
    expect(sim.tap(1)).toBe('rejected');
    expect(sim.snapshot()).toEqual(before);
  });
});

describe('sim.deadlock: escape path (a) — applyBooster', () => {
  it('remix can recolor a parked vehicle to match the queue front and escape stuck', () => {
    const sim = new Sim(deadlockLevel(), { unlockedSlots: 4 });
    for (let id = 1; id <= 4; id++) sim.tap(id);
    expect(sim.status).toBe('stuck');
    expect(sim.canApplyBooster('remix')).toBe(true);

    const applied = sim.applyBooster('remix', undefined, { policies: 'greedyFirst', maxSolves: 30, maxMs: 100000 });
    expect(applied).toBe(true);
    expect(sim.status).toBe('playing');
  });

  it('applyBooster returning false leaves booster-irrelevant state untouched (N5, remove with no target)', () => {
    const sim = new Sim(deadlockLevel(), { unlockedSlots: 4 });
    for (let id = 1; id <= 4; id++) sim.tap(id);
    const before = sim.snapshot();
    // No lot vehicles remain (all 4 parked) — remove has no valid target.
    expect(sim.canApplyBooster('remove')).toBe(false);
    expect(sim.applyBooster('remove', 1)).toBe(false);
    expect(sim.snapshot()).toEqual(before);
  });
});

describe('sim.deadlock: escape path (b) — setUnlockedSlots', () => {
  it('unlocking a slot alone clears stuck without needing a booster (R9)', () => {
    const sim = new Sim(deadlockLevel(), { unlockedSlots: 4 });
    for (let id = 1; id <= 4; id++) sim.tap(id);
    expect(sim.status).toBe('stuck');

    sim.setUnlockedSlots(5);
    expect(sim.status).toBe('playing');
  });

  it('restart() after a slot unlock preserves unlockedSlots but resets every other SimState field (N6)', () => {
    const sim = new Sim(deadlockLevel(), { unlockedSlots: 4 });
    const initialSnapshot = sim.snapshot();
    for (let id = 1; id <= 4; id++) sim.tap(id);
    expect(sim.status).toBe('stuck');

    sim.setUnlockedSlots(5);
    expect(sim.status).toBe('playing');

    sim.restart();
    const afterRestart = sim.snapshot();
    expect(afterRestart.unlockedSlots).toBe(5);
    expect(initialSnapshot.unlockedSlots).toBe(4);

    const { unlockedSlots: _initSlots, ...initRest } = initialSnapshot;
    const { unlockedSlots: _afterSlots, ...afterRest } = afterRestart;
    expect(afterRest).toEqual(initRest);
    expect(afterRestart.status).toBe('playing');
  });
});

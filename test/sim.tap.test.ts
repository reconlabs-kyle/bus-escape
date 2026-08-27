import { describe, expect, it } from 'vitest';
import { Sim } from '../src/core/sim';
import type { LevelData } from '../src/core/types';

// Two cars head-to-head: A (dir N) is immediately behind B, which sits on
// the exit edge — tapping A must report 'blocked' and leave state
// untouched.
const blockedLevel: LevelData = {
  id: 900,
  grid: { w: 1, h: 4 },
  vehicles: [
    { id: 1, kind: 'car', color: 0, dir: 'N', anchor: [0, 3] }, // cells (0,3),(0,2)
    { id: 2, kind: 'car', color: 1, dir: 'S', anchor: [0, 0] }, // cells (0,0),(0,1) — blocks A's ray
  ],
  queue: [0, 0, 0, 0],
  freeSlots: 4,
  difficulty: 1,
};

// Five independent cars, each immediately tappable (front cell already on
// the mask edge), five distinct colors, so parking never trips the rule-7
// deadlock check while we exhaust the 4 free slots.
function noSlotLevel(): LevelData {
  const vehicles = Array.from({ length: 5 }, (_, i) => ({
    id: i + 1,
    kind: 'car' as const,
    color: i as 0 | 1 | 2 | 3 | 4,
    dir: 'N' as const,
    anchor: [i, 1] as [number, number], // cells (i,1),(i,0) — front cell (i,0) is already the edge
  }));
  return {
    id: 901,
    grid: { w: 5, h: 2 },
    vehicles,
    queue: [0, 0, 0, 0],
    freeSlots: 4,
    difficulty: 1,
  };
}

describe('sim.tap: blocked', () => {
  it('returns blocked and leaves state unchanged when the ray is obstructed', () => {
    const sim = new Sim(blockedLevel, { unlockedSlots: 4 });
    const before = sim.snapshot();
    const result = sim.tap(1);
    expect(result).toBe('blocked');
    expect(sim.snapshot()).toEqual(before);
  });

  it('rejects taps on unknown vehicle ids without changing state', () => {
    const sim = new Sim(blockedLevel, { unlockedSlots: 4 });
    const before = sim.snapshot();
    expect(sim.tap(999)).toBe('rejected');
    expect(sim.snapshot()).toEqual(before);
  });
});

describe('sim.tap: exited + noSlot + setUnlockedSlots escape', () => {
  it('parks the first 4 tappable vehicles, then bumps the 5th with noSlot', () => {
    const sim = new Sim(noSlotLevel(), { unlockedSlots: 4 });
    for (let id = 1; id <= 4; id++) {
      expect(sim.tap(id)).toBe('exited');
    }
    const snapBefore = sim.snapshot();
    expect(sim.tap(5)).toBe('noSlot');
    expect(sim.snapshot()).toEqual(snapBefore); // bump leaves state unchanged (AC#2)

    const snap = sim.snapshot();
    const parkedSlots = snap.vehicles
      .filter((v) => v.zone === 'slot')
      .map((v) => v.slot)
      .sort();
    expect(parkedSlots).toEqual([0, 1, 2, 3]);
  });

  it('setUnlockedSlots(7) immediately re-evaluates and lets the previously-bumped vehicle park', () => {
    const sim = new Sim(noSlotLevel(), { unlockedSlots: 4 });
    for (let id = 1; id <= 4; id++) sim.tap(id);
    expect(sim.tap(5)).toBe('noSlot');

    sim.setUnlockedSlots(7);
    expect(sim.snapshot().unlockedSlots).toBe(7);
    expect(sim.tap(5)).toBe('exited');
    const v5 = sim.snapshot().vehicles.find((v) => v.id === 5)!;
    expect(v5.zone).toBe('slot');
    expect(v5.slot).toBe(4);
  });

  it('tap on an unknown vehicle after status leaves playing is rejected', () => {
    const sim = new Sim(noSlotLevel(), { unlockedSlots: 4 });
    // Drain the queue via settle after parking so status can reach 'won'.
    for (let id = 1; id <= 4; id++) sim.tap(id);
    // queue is junk (4x color 0) and vehicle 1 is color 0 — settle should
    // fully drain it since vehicle 1 (capacity 4) exactly matches.
    sim.settle();
    expect(sim.status).toBe('won');
    expect(sim.tap(5)).toBe('rejected');
  });
});

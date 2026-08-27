import { describe, expect, it } from 'vitest';
import { randomWinRate, solve, verify } from '../src/core/solver';
import { Sim } from '../src/core/sim';
import { smallLevel } from './fixtures';
import type { LevelData } from '../src/core/types';

// Two cars permanently blocking each other head-on — unsolvable regardless
// of tap order (neither's ray can ever clear without the other moving
// first).
const unsolvableLevel: LevelData = {
  id: 950,
  grid: { w: 4, h: 1 },
  vehicles: [
    { id: 1, kind: 'car', color: 0, dir: 'E', anchor: [0, 0] }, // cells (0,0),(1,0)
    { id: 2, kind: 'car', color: 1, dir: 'W', anchor: [3, 0] }, // cells (3,0),(2,0)
  ],
  queue: [0, 0, 0, 0, 1, 1, 1, 1],
  freeSlots: 4,
  difficulty: 1,
};

describe('solver.solve: trivial wins', () => {
  for (const seed of [11, 12, 13]) {
    it(`greedy solves a generated level (seed ${seed})`, () => {
      const level = smallLevel(seed);
      const result = solve(level, { policy: 'greedy', unlockedSlots: 4, maxSteps: 20000 });
      expect(result.won).toBe(true);
      expect(result.taps.length).toBeGreaterThan(0);
    });
  }
});

describe('solver.solve: a genuinely unsolvable level fails', () => {
  it('reports won: false for a mutually-blocking pair', () => {
    const result = solve(unsolvableLevel, { policy: 'greedy', unlockedSlots: 4, maxSteps: 1000 });
    expect(result.won).toBe(false);
    expect(result.taps).toEqual([]);
  });

  it('verify() rejects it across all 9 policies', () => {
    const result = verify(unsolvableLevel, { policies: 'all', maxSolves: 9, maxMs: Number.POSITIVE_INFINITY });
    expect(result.accepted).toBe(false);
    expect(result.solvedByCount).toBe(0);
  });
});

describe('solver.solve: determinism', () => {
  it('the same policy on the same level produces identical taps twice', () => {
    const level = smallLevel(21);
    const a = solve(level, { policy: 'greedy', unlockedSlots: 4 });
    const b = solve(level, { policy: 'greedy', unlockedSlots: 4 });
    expect(a.taps).toEqual(b.taps);
    expect(a.won).toBe(true);
  });

  it('the same seeded random policy produces identical taps twice', () => {
    const level = smallLevel(22);
    const a = solve(level, { policy: 'random', policySeed: 7, unlockedSlots: 4 });
    const b = solve(level, { policy: 'random', policySeed: 7, unlockedSlots: 4 });
    expect(a.taps).toEqual(b.taps);
  });

  it('randomWinRate is reproducible for the same level/trials', () => {
    const level = smallLevel(23);
    const a = randomWinRate(level, 10);
    const b = randomWinRate(level, 10);
    expect(a).toBe(b);
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThanOrEqual(1);
  });
});

describe('solver.verify: provenance', () => {
  it('accepts a generated level and reports a policy that actually solves it', () => {
    const level = smallLevel(24);
    const result = verify(level, { policies: 'all', maxSolves: 9, maxMs: Number.POSITIVE_INFINITY });
    expect(result.accepted).toBe(true);
    expect(result.policies).toHaveLength(1);
    expect(result.solvedByCount).toBeGreaterThanOrEqual(1);
    expect(result.solvedByCount).toBeLessThanOrEqual(9);

    // Replaying the reported tap sequence directly against a fresh Sim must
    // win — this is the actual witness, independent of which policy/seed
    // produced it (verify() doesn't expose the policySeed for 'random'
    // successes, so re-deriving via solve() isn't reliable — replaying the
    // recorded taps is the real contract AC#1 depends on).
    const sim = new Sim(level, { unlockedSlots: 4 });
    for (const vehicleId of result.taps) {
      expect(sim.tap(vehicleId)).toBe('exited');
      sim.settle();
    }
    expect(sim.status).toBe('won');
  });
});

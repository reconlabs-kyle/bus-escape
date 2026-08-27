// AC#3 — all 3 boosters, offline property tests (sort/remix/remove each
// applied to random generated levels, checked to leave the level still
// completable), the runtime budget (R8: remix reroll loop bounded by
// maxSolves<=12 by construction — see sim.ts's tryApplyRemix loop guard —
// and empirically bounded in wall-clock time here since src/core/** may
// never read the clock itself, P1), N5 (false return => fully unchanged
// state), and canApplyBooster(kind) driving applyBooster's own gate.

import { describe, expect, it } from 'vitest';
import { Sim } from '../src/core/sim';
import { solveFromSim, MAX_STEPS } from '../src/core/solver';
import { generateLevel } from '../src/core/generator';
import { CAPACITY } from '../src/core/rules';
import { smallGeneratorParams } from './fixtures';
import type { BoosterKind } from '../src/core/types';

const OFFLINE_BUDGET = { policies: 'all' as const, maxSolves: 9, maxMs: Number.POSITIVE_INFINITY };
// remix's reroll loop spends 1 solve per reroll attempt (not per policy —
// see sim.ts's tryApplyRemix), so its "offline" ceiling is REMIX_MAX_REROLLS
// (30), not the 9-policy count sort/remove's full-escalation verify uses.
const OFFLINE_REMIX_BUDGET = { policies: 'greedyFirst' as const, maxSolves: 40, maxMs: Number.POSITIVE_INFINITY };

function setupParked(seed: number) {
  const generated = generateLevel(smallGeneratorParams({ id: seed, seed }));
  if (!generated) throw new Error(`booster.test fixture: generateLevel(seed=${seed}) failed`);
  const { level, taps } = generated;
  const sim = new Sim(level, { unlockedSlots: 4 });
  const setupCount = Math.min(2, taps.length);
  for (let i = 0; i < setupCount; i++) {
    expect(sim.tap(taps[i]!)).toBe('exited');
  }
  return { sim, level };
}

describe('booster: property test — sort/remix/remove each preserve completability', () => {
  const kinds: BoosterKind[] = ['sort', 'remix', 'remove'];

  for (const kind of kinds) {
    describe(`kind = ${kind}`, () => {
      const acceptedCount: boolean[] = [];

      for (let seed = 1; seed <= 50; seed++) {
        it(`level (seed ${seed}): if accepted, the resulting state remains winnable`, () => {
          const { sim, level } = setupParked(seed);
          const totalColorCounts = colorCounts(sim);
          const before = sim.snapshot();

          const arg = kind === 'remove' ? sim.getRemoveTargets()[0] : undefined;
          const budget = kind === 'remix' ? OFFLINE_REMIX_BUDGET : OFFLINE_BUDGET;
          const applied = sim.applyBooster(kind, arg, budget);
          acceptedCount.push(applied);

          if (!applied) {
            // A booster may legitimately be inapplicable for a specific
            // random pick (e.g. removing this particular lot vehicle would
            // strand a later same-color vehicle's queue reservation) — the
            // N5 contract (state fully unchanged on false) is what must
            // always hold, not "every random pick succeeds".
            expect(sim.snapshot()).toEqual(before);
            return;
          }

          if (kind === 'sort') {
            // Sort must never change the multiset of colors in the queue.
            expect(colorCounts(sim)).toEqual(totalColorCounts);
          }
          if (kind === 'remove') {
            // Vehicle + capacity-worth of matching queue entries removed
            // together — queue.length still equals total remaining capacity.
            const snap = sim.snapshot();
            const remainingCapacity = snap.vehicles
              .filter((v) => v.zone !== 'departed' && v.zone !== 'removed')
              .reduce((sum, v) => sum + CAPACITY[v.kind] - v.boarded, 0);
            expect(snap.queue.length).toBe(remainingCapacity);
          }

          const result = solveFromSim(sim, level, 'greedy', undefined, MAX_STEPS);
          expect(result.won).toBe(true);
        });
      }

      it(`accepts a clear majority of the 50 random picks (sanity check the mechanism isn't dead)`, () => {
        const acceptedFraction = acceptedCount.filter(Boolean).length / acceptedCount.length;
        expect(acceptedFraction).toBeGreaterThan(0.5);
      });
    });
  }
});

describe('booster: N5 — a false return leaves state entirely unchanged', () => {
  it('remix on a level with nothing parked returns false and changes nothing', () => {
    const generated = generateLevel(smallGeneratorParams({ id: 501, seed: 501 }));
    const sim = new Sim(generated!.level, { unlockedSlots: 4 });
    const before = sim.snapshot();
    expect(sim.canApplyBooster('remix')).toBe(false);
    expect(sim.applyBooster('remix')).toBe(false);
    expect(sim.snapshot()).toEqual(before);
  });

  it('remove with an out-of-range/invalid target returns false and changes nothing', () => {
    const { sim } = setupParked(502);
    const before = sim.snapshot();
    expect(sim.applyBooster('remove', 999999)).toBe(false);
    expect(sim.snapshot()).toEqual(before);
  });

  it('sort on an already-won sim returns false and changes nothing', () => {
    const generated = generateLevel(smallGeneratorParams({ id: 503, seed: 503 }));
    const sim = new Sim(generated!.level, { unlockedSlots: 4 });
    for (const id of generated!.taps) {
      sim.tap(id);
      sim.settle();
    }
    expect(sim.status).toBe('won');
    const before = sim.snapshot();
    expect(sim.applyBooster('sort')).toBe(false);
    expect(sim.snapshot()).toEqual(before);
  });
});

describe('booster: canApplyBooster gates applyBooster consistently', () => {
  it('getRemoveTargets() lists exactly the lot vehicles, matching canApplyBooster("remove")', () => {
    const { sim } = setupParked(504);
    const targets = sim.getRemoveTargets();
    const lotIds = sim.snapshot().vehicles.filter((v) => v.zone === 'lot').map((v) => v.id);
    expect([...targets].sort((a, b) => a - b)).toEqual([...lotIds].sort((a, b) => a - b));
    expect(sim.canApplyBooster('remove')).toBe(targets.length > 0);
  });
});

describe('booster: runtime budget (R8) — remix stays within the wall-clock envelope', () => {
  it('100 remix applications (default runtime budget) each stay comfortably bounded', () => {
    const elapsedMs: number[] = [];
    for (let seed = 1; seed <= 100; seed++) {
      const { sim } = setupParked(1000 + seed);
      if (!sim.canApplyBooster('remix')) continue;
      const start = Date.now();
      sim.applyBooster('remix'); // default budget: greedyFirst, maxSolves<=12, maxMs<=400
      elapsedMs.push(Date.now() - start);
    }
    expect(elapsedMs.length).toBeGreaterThan(0);
    const max = Math.max(...elapsedMs);
    // Generous multiple over the 400ms contract to absorb CI/test-runner
    // overhead (this measures real wall time from outside core, since
    // src/core/** itself may never read the clock — P1); the actual solve
    // count ceiling (<=12) is enforced structurally by sim.ts's
    // tryApplyRemix loop guard, not re-derived here.
    expect(max).toBeLessThan(3000);
  });
});

function colorCounts(sim: Sim): Record<number, number> {
  const counts: Record<number, number> = {};
  for (const c of sim.snapshot().queue) counts[c] = (counts[c] ?? 0) + 1;
  return counts;
}

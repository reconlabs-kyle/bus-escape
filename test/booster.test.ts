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
import { CAPACITY, TOTAL_SLOTS } from '../src/core/rules';
import { smallGeneratorParams } from './fixtures';
import type { BoosterKind, LevelData } from '../src/core/types';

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

// Four same-color cars, each immediately tappable in its own column, four
// distinct-from-each-other colors — parking all 4 fills every active slot
// while the whole remaining queue is a fifth, unrelated color (rule 7
// stuck), and nothing anywhere in the queue matches any parked color: sort
// has genuinely nothing useful to do here (Lane D's gap — canApplyBooster
// used to say true here just because the queue was non-empty).
function stuckNoMatchLevel(): LevelData {
  return {
    id: 910,
    grid: { w: 4, h: 2 },
    vehicles: [
      { id: 1, kind: 'car', color: 1, dir: 'N', anchor: [0, 1] },
      { id: 2, kind: 'car', color: 2, dir: 'N', anchor: [1, 1] },
      { id: 3, kind: 'car', color: 3, dir: 'N', anchor: [2, 1] },
      { id: 4, kind: 'car', color: 4, dir: 'N', anchor: [3, 1] },
    ],
    queue: [0, 0, 0, 0],
    freeSlots: 4,
    difficulty: 1,
  };
}

// Same 4 parked cars (colors 1-4), plus a 5th car (color 0, own column, also
// immediately tappable) left in the lot. Queue front is color 0 (matches
// nobody parked -> stuck, since the one vehicle that WOULD match can't
// itself park while all 4 slots are full) but colors 1-4 all appear later
// in the queue, each exactly matching a currently-parked vehicle: sort can
// pull those forward, and — since every color in the level is accounted
// for by some vehicle — doing so is not just "has an effect" but actually
// resolves all the way to a win once played out.
function stuckSortableLevel(): LevelData {
  return {
    id: 911,
    grid: { w: 5, h: 2 },
    vehicles: [
      { id: 1, kind: 'car', color: 1, dir: 'N', anchor: [0, 1] },
      { id: 2, kind: 'car', color: 2, dir: 'N', anchor: [1, 1] },
      { id: 3, kind: 'car', color: 3, dir: 'N', anchor: [2, 1] },
      { id: 4, kind: 'car', color: 4, dir: 'N', anchor: [3, 1] },
      { id: 5, kind: 'car', color: 0, dir: 'N', anchor: [4, 1] },
    ],
    queue: [0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4],
    freeSlots: 4,
    difficulty: 1,
  };
}

describe('booster: canApplyBooster(\'sort\') means "would have a real effect" (Lane D gap fix)', () => {
  it('sort-무효: no queue entry (anywhere) matches a parked color — canApplyBooster false, applying is a no-op that returns false and changes nothing', () => {
    const sim = new Sim(stuckNoMatchLevel(), { unlockedSlots: 4 });
    for (let id = 1; id <= 4; id++) expect(sim.tap(id)).toBe('exited');
    expect(sim.status).toBe('stuck');

    expect(sim.canApplyBooster('sort')).toBe(false);
    const before = sim.snapshot();
    expect(sim.applyBooster('sort', undefined, { policies: 'all', maxSolves: 9, maxMs: Number.POSITIVE_INFINITY })).toBe(
      false,
    );
    expect(sim.snapshot()).toEqual(before);
  });

  it('sort-유효: a non-front queue entry matches a parked color — canApplyBooster true, and applying it resolves stuck all the way to a win', () => {
    const sim = new Sim(stuckSortableLevel(), { unlockedSlots: 4 });
    for (let id = 1; id <= 4; id++) expect(sim.tap(id)).toBe('exited');
    expect(sim.status).toBe('stuck');

    expect(sim.canApplyBooster('sort')).toBe(true);
    const applied = sim.applyBooster('sort', undefined, { policies: 'all', maxSolves: 9, maxMs: Number.POSITIVE_INFINITY });
    expect(applied).toBe(true);
    expect(sim.status).toBe('playing'); // front is now color 1, matching the still-parked vehicle 1

    sim.settle();
    expect(sim.tap(5)).toBe('exited'); // the color-0 vehicle can now park in a freed slot
    sim.settle();
    expect(sim.status).toBe('won');
  });
});

describe('booster: reachability of app.ts\'s lost precondition (3 boosters inapplicable + no more slots to unlock)', () => {
  it('with all slots already unlocked and the lot empty: sort and remove are both false in a genuine stuck state', () => {
    // 7 same-length cars, one per slot when unlockedSlots = TOTAL_SLOTS (7),
    // each a distinct color, all immediately tappable — parking all 7 fills
    // every active slot while the whole queue is an 8th, unrelated color
    // and the lot is left empty (nothing more to tap).
    const level: LevelData = {
      id: 912,
      grid: { w: TOTAL_SLOTS, h: 2 },
      vehicles: Array.from({ length: TOTAL_SLOTS }, (_, i) => ({
        id: i + 1,
        kind: 'car' as const,
        color: (i + 1) as 1 | 2 | 3 | 4 | 5 | 6 | 7,
        dir: 'N' as const,
        anchor: [i, 1] as [number, number],
      })),
      queue: [0, 0, 0, 0],
      freeSlots: TOTAL_SLOTS,
      difficulty: 1,
    };
    const sim = new Sim(level, { unlockedSlots: TOTAL_SLOTS });
    for (let id = 1; id <= TOTAL_SLOTS; id++) expect(sim.tap(id)).toBe('exited');
    expect(sim.status).toBe('stuck');
    expect(sim.snapshot().unlockedSlots).toBe(TOTAL_SLOTS); // no locked slot left to unlock

    expect(sim.canApplyBooster('sort')).toBe(false); // queue is entirely color 0, matches nothing parked
    expect(sim.canApplyBooster('remove')).toBe(false); // lot is empty, nothing left to remove
    // canApplyBooster('remix') is TRUE here (7 parked vehicles) — see note
    // below. This scenario reaches 2 of the 3 rule-level preconditions
    // app.ts's lost condition needs; the third does not close at the sim
    // level under remix's current (team-lead-endorsed) semantics.
    expect(sim.canApplyBooster('remix')).toBe(true);
  });

  // NOT SATISFIABLE AT THE SIM LEVEL, documented rather than forced: rule 7
  // stuck requires every ACTIVE slot occupied, and unlockedSlotsCount can
  // never be below rules.FREE_SLOTS (4, enforced by setUnlockedSlots'
  // validation and the constructor's effectiveSlots() default) — so any
  // genuinely 'stuck' sim always has >= 4 parked vehicles, and
  // canApplyBooster('remix') (kept as "any parked vehicle exists", per
  // team-lead direction: a successful remix is verify()-gated to guarantee
  // a win, so it's always a genuine escape attempt when there's anything to
  // recolor) is therefore unconditionally true throughout every reachable
  // stuck episode. "3 canApplyBooster all false" while sim.status ===
  // 'stuck' is mathematically unreachable under this contract — flagged to
  // team-lead; app.ts's lost condition likely needs to fold in remix's
  // charge/coin exhaustion (an economy-layer concern, deliberately outside
  // canApplyBooster's scope per D2) rather than expecting sim-level rule
  // infeasibility for all 3 simultaneously.
});

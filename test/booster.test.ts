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
// remix's reroll loop now routes each attempt through verifyAgainstSim (D3
// fix — see sim.ts's tryApplyRemix), so a single reroll can itself escalate
// through multiple policies before moving on to a fresh recoloring, rather
// than spending exactly 1 solve per reroll the way the old raw-greedy-only
// call did. Worst case, REMIX_MAX_REROLLS (30) rerolls x the full 9-policy
// escalation each is exactly tuning.ts's documented "at most 270 solves"
// ceiling — this offline property test has unlimited wall-clock (axis D),
// so it uses that full ceiling rather than an arbitrary smaller number.
const OFFLINE_REMIX_BUDGET = { policies: 'all' as const, maxSolves: 270, maxMs: Number.POSITIVE_INFINITY };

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
    expect(sim.canApplyBooster('remove')).toBe(false); // lot is empty (no targets) AND stuck (no real effect either way)
    // canApplyBooster('remix') is TRUE here (7 parked vehicles) — see note
    // below. This scenario reaches 2 of the 3 rule-level preconditions
    // app.ts's lost condition needs; the third does not close at the sim
    // level under remix's current (team-lead-endorsed) semantics.
    expect(sim.canApplyBooster('remix')).toBe(true);
  });

  it('remove stays false while stuck even when a lot target genuinely exists (real-effect principle, not just "no targets")', () => {
    // Same 4-parked/no-match stuck shape as stuckNoMatchLevel, plus a 5th
    // car left untapped in its own column — a real, valid remove target
    // (getRemoveTargets() is non-empty) that nonetheless can't help:
    // removing it only trims the queue *tail*, never the front, so it
    // cannot resolve rule 7 either way. This is what actually exercises
    // the "false even with targets" rule — the level-912 case above has an
    // empty lot, so it was already false for the OTHER (targets.length===0)
    // reason and didn't prove this one on its own.
    const level: LevelData = {
      id: 913,
      grid: { w: 5, h: 2 },
      vehicles: [
        { id: 1, kind: 'car', color: 1, dir: 'N', anchor: [0, 1] },
        { id: 2, kind: 'car', color: 2, dir: 'N', anchor: [1, 1] },
        { id: 3, kind: 'car', color: 3, dir: 'N', anchor: [2, 1] },
        { id: 4, kind: 'car', color: 4, dir: 'N', anchor: [3, 1] },
        { id: 5, kind: 'car', color: 5, dir: 'N', anchor: [4, 1] }, // stays in lot
      ],
      queue: [0, 0, 0, 0],
      freeSlots: 4,
      difficulty: 1,
    };
    const sim = new Sim(level, { unlockedSlots: 4 });
    for (let id = 1; id <= 4; id++) expect(sim.tap(id)).toBe('exited');
    expect(sim.status).toBe('stuck');
    expect(sim.getRemoveTargets()).toEqual([5]); // a real target exists
    expect(sim.canApplyBooster('remove')).toBe(false); // still false — stuck, no real effect
    const before = sim.snapshot();
    expect(sim.applyBooster('remove', 5)).toBe(false); // tryApplyRemove agrees, and changes nothing
    expect(sim.snapshot()).toEqual(before);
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

// D2/D3 fix: tryApplySort/tryApplyRemove/tryApplyRemix now pass
// this.level.policies[0] (when present — a CuratedLevelRecord-shaped
// LevelData) as verifyAgainstSim's firstPolicy hint, instead of always
// implicitly defaulting to 'greedy'. Each scenario below is a candidate
// state (constructed by hand for sort/remove, found by an offline search
// over generator output for remix) where 'greedy' provably solves it but
// a specific OTHER named policy provably does NOT — with budget.maxSolves
// pinned to 1 (exactly one policy attempt, no room to escalate), the
// applyBooster outcome flips true/false depending on whether the
// policies[0] hint is actually being read and honored. If the wiring
// regressed to always trying greedy first, every "hinted" case below would
// incorrectly return true.
describe('booster: D2/D3 — sort/remove/remix reverify actually tries level.policies[0] first', () => {
  it('sort: 2 free slots, 3 lot vehicles (R/P/Q) competing after a parked trigger (W) departs — greedy wins the race, capacityFirst (id-descending tiebreak) does not', () => {
    // R(id1,color3), P(id2,color1), Q(id3,color2): own columns, immediately
    // tappable. W(id4,color5): parked first, its departure (once its queue
    // block is consumed) frees the 2nd of only 2 slots right as R/P/Q's
    // block begins — capacityFirst ties on capacity (all cars) and
    // tie-breaks by id descending, so it taps Q then P (ids 3, 2) before
    // ever trying R (id 1), filling both slots with non-matching colors
    // while the queue front (color 3, R's) can never be satisfied: stuck.
    // greedy taps R immediately (its color matches the front) and wins.
    const level: LevelData = {
      id: 960,
      grid: { w: 4, h: 2 },
      vehicles: [
        { id: 1, kind: 'car', color: 3, dir: 'N', anchor: [0, 1] },
        { id: 2, kind: 'car', color: 1, dir: 'N', anchor: [1, 1] },
        { id: 3, kind: 'car', color: 2, dir: 'N', anchor: [2, 1] },
        { id: 4, kind: 'car', color: 5, dir: 'N', anchor: [3, 1] },
      ],
      queue: [3, 3, 3, 3, 1, 1, 1, 1, 5, 5, 5, 5, 2, 2, 2, 2],
      freeSlots: 2,
      difficulty: 1,
    };
    const budget = { policies: 'greedyFirst' as const, maxSolves: 1, maxMs: Number.POSITIVE_INFINITY };

    const defaultSim = new Sim(level, { unlockedSlots: 2 });
    expect(defaultSim.tap(4)).toBe('exited');
    expect(defaultSim.canApplyBooster('sort')).toBe(true);
    expect(defaultSim.applyBooster('sort', undefined, budget)).toBe(true); // defaults to greedy -> wins

    const hintedLevel = { ...level, policies: ['capacityFirst'] } as unknown as LevelData;
    const hintedSim = new Sim(hintedLevel, { unlockedSlots: 2 });
    expect(hintedSim.tap(4)).toBe('exited');
    const before = hintedSim.snapshot();
    expect(hintedSim.applyBooster('sort', undefined, budget)).toBe(false); // capacityFirst -> stuck, rejected
    expect(hintedSim.snapshot()).toEqual(before); // N5: rejected attempt leaves state untouched
  });

  it('remove: same R/P/Q race, reached by removing a 4th (S) lot vehicle instead of a sort — same greedy-wins/capacityFirst-fails split', () => {
    const level: LevelData = {
      id: 961,
      grid: { w: 4, h: 2 },
      vehicles: [
        { id: 1, kind: 'car', color: 3, dir: 'N', anchor: [0, 1] }, // R
        { id: 2, kind: 'car', color: 1, dir: 'N', anchor: [1, 1] }, // P
        { id: 3, kind: 'car', color: 2, dir: 'N', anchor: [2, 1] }, // Q
        { id: 4, kind: 'car', color: 4, dir: 'N', anchor: [3, 1] }, // S (removed)
      ],
      queue: [3, 3, 3, 3, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4],
      freeSlots: 2,
      difficulty: 1,
    };
    const budget = { policies: 'greedyFirst' as const, maxSolves: 1, maxMs: Number.POSITIVE_INFINITY };

    const defaultSim = new Sim(level, { unlockedSlots: 2 });
    expect(defaultSim.applyBooster('remove', 4, budget)).toBe(true); // defaults to greedy -> wins

    const hintedLevel = { ...level, policies: ['capacityFirst'] } as unknown as LevelData;
    const hintedSim = new Sim(hintedLevel, { unlockedSlots: 2 });
    const before = hintedSim.snapshot();
    expect(hintedSim.applyBooster('remove', 4, budget)).toBe(false); // capacityFirst -> stuck, rejected
    expect(hintedSim.snapshot()).toEqual(before);
  });

  it('remix: a generator-produced level (found by offline search) where greedy solves the recolored candidate but depthFirst does not', () => {
    // Hand-frozen output of generateLevel({ id:1, seed:1, w:6, h:6,
    // colors:4, vehicleCount:6, kindMix:{car:.5,shortBus:.3,longBus:.2},
    // densityMax:.6, targetFreeRatio:.4, shuffleStrength:'strong',
    // freeSlots:4 }) — frozen rather than generated live so this test
    // doesn't depend on generator.ts's exact output staying byte-identical
    // over time; found by searching generator output for a case with this
    // property, not hand-derived (remix's RNG-recolor makes hand-deriving
    // one impractical — see this describe block's header comment).
    const level: LevelData = {
      id: 1,
      seed: 1,
      grid: { w: 6, h: 6 },
      vehicles: [
        { id: 1, kind: 'shortBus', color: 2, dir: 'N', anchor: [0, 3] },
        { id: 2, kind: 'car', color: 0, dir: 'W', anchor: [4, 0] },
        { id: 3, kind: 'car', color: 1, dir: 'N', anchor: [2, 1] },
        { id: 4, kind: 'shortBus', color: 0, dir: 'W', anchor: [1, 4] },
        { id: 5, kind: 'shortBus', color: 1, dir: 'S', anchor: [5, 4] },
        { id: 6, kind: 'car', color: 0, dir: 'N', anchor: [0, 1] },
      ],
      queue: [1, 0, 1, 1, 0, 0, 0, 1, 0, 1, 0, 2, 0, 2, 1, 0, 2, 0, 1, 2, 2, 0, 0, 1, 1, 0, 1, 0, 0, 2],
      freeSlots: 4,
      difficulty: 1,
    };
    const budget = { policies: 'greedyFirst' as const, maxSolves: 1, maxMs: Number.POSITIVE_INFINITY };

    const defaultSim = new Sim(level, { unlockedSlots: 4 });
    expect(defaultSim.tap(5)).toBe('exited');
    expect(defaultSim.canApplyBooster('remix')).toBe(true);
    expect(defaultSim.applyBooster('remix', undefined, budget)).toBe(true); // defaults to greedy -> wins

    const hintedLevel = { ...level, policies: ['depthFirst'] } as unknown as LevelData;
    const hintedSim = new Sim(hintedLevel, { unlockedSlots: 4 });
    expect(hintedSim.tap(5)).toBe('exited');
    const before = hintedSim.snapshot();
    expect(hintedSim.applyBooster('remix', undefined, budget)).toBe(false); // depthFirst's first draw -> unsolvable, rejected
    expect(hintedSim.snapshot()).toEqual(before); // N5: rngCursor included — rejected reroll leaves it untouched too
  });
});

describe('booster: M2 fix — a remove that finishes the level must be accepted, not misclassified as a dead end', () => {
  it('removing the last lot vehicle, when it empties the candidate queue, wins immediately', () => {
    // A (color 0, cap 4) parks and fully boards first, departing and
    // freeing its slot (status stays 'playing', not stuck — 4 slots, only
    // 1 ever occupied at a time here). B (color 1, cap 4) is left
    // untouched in the lot the whole time. The remaining queue is then
    // exactly B's 4-entry color-1 block — removing B trims all 4 of them,
    // leaving an EMPTY candidate queue. Before the M2 fix,
    // buildCandidateSim hardcoded 'playing' regardless of whether the
    // candidate queue was already empty, so solveFromSim's settle pass was
    // a no-op (step() bails out on an undefined front before ever
    // reaching the win check) and the outer loop's "no lot vehicles left"
    // fallback reported the candidate unsolvable — a remove that would
    // finish the level was always rejected.
    const level: LevelData = {
      id: 914,
      grid: { w: 2, h: 2 },
      vehicles: [
        { id: 1, kind: 'car', color: 0, dir: 'N', anchor: [0, 1] }, // A
        { id: 2, kind: 'car', color: 1, dir: 'N', anchor: [1, 1] }, // B
      ],
      queue: [0, 0, 0, 0, 1, 1, 1, 1],
      freeSlots: 4,
      difficulty: 1,
    };
    const sim = new Sim(level, { unlockedSlots: 4 });
    expect(sim.tap(1)).toBe('exited');
    sim.settle();
    expect(sim.status).toBe('playing'); // A departed, slot freed, not stuck
    expect(sim.snapshot().remaining).toBe(4);
    expect(sim.getRemoveTargets()).toEqual([2]);

    expect(sim.applyBooster('remove', 2)).toBe(true);
    const after = sim.snapshot();
    expect(after.remaining).toBe(0);
    expect(after.status).toBe('won');
    expect(after.vehicles.find((v) => v.id === 2)!.zone).toBe('removed');
  });
});

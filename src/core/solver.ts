// Multi-policy headless solver (M1-T4, plan §4 + axis D). Drives an SimApi
// instance through tap()/settle() using deterministic candidate-ordering
// policies, so "can this level be won" is answered by literally trying to
// win it rather than by a separate hand-rolled reachability analysis (P2:
// BusOut is NP-complete, so only a constructive witness counts).
//
// NOTE on the sim.ts <-> solver.ts import cycle: sim.ts's applyBooster()
// needs solver's multi-policy verify/solve loop to re-check winnability of a
// mid-game state before committing sort/remix/remove (ADR-4); solver's own
// solve()/verify() convenience wrappers need to construct `new Sim(...)`
// from a LevelData. Both cross-references are confined to function/method
// bodies (never touched during either module's top-level evaluation), which
// is a safe, standard ES module circular-import pattern — by the time any
// cross-file call actually executes, both modules have finished loading.

import type {
  ColorId,
  LevelData,
  PolicyId,
  VehicleRuntime,
  VerifyBudget,
} from './types';
import type { SimApi } from './sim-api';
import { Sim } from './sim';
import { mulberry32, shuffle, type RngLike } from './rng';
import { buildOccupancy, cellsOf, frontCell, parseMask, rayCells, type MaskGrid } from './grid';
import { CAPACITY, LENGTH, VERIFY_SLOTS } from './rules';

/** Hard ceiling on tap decisions per solve() attempt. Never lowered for the
 * report pipeline (AC#6 R6: "MAX_STEPS 하향... 금지" — lowering it would
 * silently bias measured win rates upward by truncating hard levels). */
export const MAX_STEPS = 20000;

/** The 9-policy verify set (axis D): greedy + 4 named tiebreaks + 4 random
 * seeds. PolicyId collapses the 4 random instances to a single 'random' id,
 * distinguished by policySeed (types.ts comment). */
const NAMED_TIEBREAKS: readonly PolicyId[] = ['capacityFirst', 'queueColorFirst', 'depthFirst', 'farthestFirst'];
const RANDOM_SEEDS: readonly number[] = [1, 2, 3, 4];

export interface SolveResult {
  won: boolean;
  taps: number[];
  steps: number;
  /** Mean count of occupied slots across all decision points (spec T4:
   * "슬롯 압박도"), a difficulty proxy independent of generator input. */
  slotPressureAvg: number;
  /** Step index at which the bot gave up (stuck, or no candidate could be
   * tapped) — absent when won. */
  deadlockAt?: number;
}

export interface SolveOptions {
  policy: PolicyId;
  /** Required (and only meaningful) when policy === 'random'. */
  policySeed?: number;
  unlockedSlots?: number;
  maxSteps?: number;
}

export interface VerifyResult {
  accepted: boolean;
  /** 1..9 — position (1-based) of the first policy that solved it in the
   * ordered [greedy, capacityFirst, queueColorFirst, depthFirst,
   * farthestFirst, random x4] sequence. 0 when rejected. */
  solvedByCount: number;
  /** The single policy that solved it, `policies[0]` reused by callers as
   * the runtime first-attempt hint (R2). Empty when rejected. */
  policies: PolicyId[];
  taps: number[];
  /** Total solve() attempts actually consumed by this verify() call
   * (accepted or not) — lets callers with a shared, shrinking budget across
   * multiple verify() calls (e.g. sim.ts's remix reroll loop) account for
   * spend precisely. */
  attempts: number;
}

function cellKeyOf(c: number, r: number): string {
  return `${c},${r}`;
}

/**
 * Preference order in which a policy tries lot vehicles. Feasibility itself
 * is never computed here — the caller discovers it by literally calling
 * sim.tap() on each candidate in order and checking the result, which is
 * safe because tap() leaves state byte-for-byte unchanged on anything but
 * 'exited' (sim-api.ts contract, AC#2).
 */
function orderCandidates(
  policy: PolicyId,
  candidates: readonly VehicleRuntime[],
  queue: readonly ColorId[],
  gridSpec: MaskGrid,
  rng: RngLike | undefined,
): VehicleRuntime[] {
  // Tie-break by id DESCENDING: generator.ts assigns ids in insertion
  // order, and the reverse-insertion witness escape order is exactly
  // highest-id-first (see generator.ts's module header) — preferring
  // higher ids among otherwise-equal candidates biases every policy toward
  // that witness structure without requiring any policy to know it
  // explicitly, which matters a great deal once puzzles get large/dense
  // enough that "any" valid ordering stops being easy to stumble onto.
  const tieBreak = (a: VehicleRuntime, b: VehicleRuntime): number => b.id - a.id;
  const sortedBy = (key: (v: VehicleRuntime) => number): VehicleRuntime[] =>
    [...candidates].sort((a, b) => key(a) - key(b) || tieBreak(a, b));

  switch (policy) {
    case 'greedy': {
      const front = queue[0];
      return sortedBy((v) => (front !== undefined && v.color === front ? 0 : 1));
    }
    case 'capacityFirst':
      return sortedBy((v) => -CAPACITY[v.kind]);
    case 'queueColorFirst': {
      const firstPos = new Map<ColorId, number>();
      queue.forEach((c, i) => {
        if (!firstPos.has(c)) firstPos.set(c, i);
      });
      return sortedBy((v) => firstPos.get(v.color) ?? Number.POSITIVE_INFINITY);
    }
    case 'depthFirst': {
      // Prioritize vehicles currently blocking the most other lot vehicles
      // (clearing them first tends to unlock the largest number of future
      // moves at once).
      const cellSets = new Map<number, Set<string>>();
      for (const v of candidates) {
        const cells = new Set(cellsOf(v.anchor, v.dir, LENGTH[v.kind]).map(([c, r]) => cellKeyOf(c, r)));
        cellSets.set(v.id, cells);
      }
      const blockingCount = new Map<number, number>();
      for (const v of candidates) {
        const vCells = cellSets.get(v.id)!;
        let count = 0;
        for (const w of candidates) {
          if (w.id === v.id) continue;
          const path = rayCells(frontCell(w.anchor, w.dir, LENGTH[w.kind]), w.dir, gridSpec);
          if (path.some(([c, r]) => vCells.has(cellKeyOf(c, r)))) count++;
        }
        blockingCount.set(v.id, count);
      }
      return sortedBy((v) => -(blockingCount.get(v.id) ?? 0));
    }
    case 'farthestFirst':
      return sortedBy((v) => -rayCells(frontCell(v.anchor, v.dir, LENGTH[v.kind]), v.dir, gridSpec).length);
    case 'random':
      return shuffle(rng!, candidates);
  }
}

/**
 * Core policy-driven tap loop, operating on an already-constructed SimApi —
 * deliberately decoupled from *how* that instance was built, so it works
 * identically for solve()'s "fresh from LevelData" case and sim.ts's
 * "scratch clone of a live mid-game state" case.
 */
export function solveFromSim(
  sim: SimApi,
  level: LevelData,
  policy: PolicyId,
  policySeed: number | undefined,
  maxSteps: number,
): SolveResult {
  const gridSpec = parseMask(level.grid);
  const rng = policy === 'random' ? mulberry32(policySeed ?? 1) : undefined;
  const taps: number[] = [];
  let steps = 0;
  let pressureSum = 0;
  let pressureSamples = 0;

  const recordPressure = (): void => {
    const occupied = sim.snapshot().slots.filter((s) => s.occupantVehicleId !== null).length;
    pressureSum += occupied;
    pressureSamples++;
  };

  // Sampled after every individual step(), not just once per tap: queue
  // shuffling/color count change how much boarding happens *within* a
  // settle() cascade (spec T4's "슬롯 압박도" is the average occupied-slot
  // count across the whole simulation), and a single post-cascade sample
  // would have discarded that shape.
  const settleWithSampling = (): void => {
    while (sim.step()) recordPressure();
  };

  // A scratch sim built from an arbitrary mid-game state (booster
  // reverification, sim.ts's buildCandidateSim) can start with vehicles
  // already parked and immediately boardable — settle() before the very
  // first tap decision so that progress possible without any new tap isn't
  // missed (a fresh from-LevelData sim has nothing parked yet, so this is a
  // harmless no-op there).
  settleWithSampling();

  while (steps < maxSteps) {
    const snap = sim.snapshot();
    if (snap.status === 'won') {
      return { won: true, taps, steps, slotPressureAvg: pressureSamples ? pressureSum / pressureSamples : 0 };
    }
    if (snap.status === 'stuck') {
      return {
        won: false,
        taps,
        steps,
        slotPressureAvg: pressureSamples ? pressureSum / pressureSamples : 0,
        deadlockAt: steps,
      };
    }
    const lotVehicles = snap.vehicles.filter((v) => v.zone === 'lot');
    if (lotVehicles.length === 0) {
      return {
        won: false,
        taps,
        steps,
        slotPressureAvg: pressureSamples ? pressureSum / pressureSamples : 0,
        deadlockAt: steps,
      };
    }
    const ordered = orderCandidates(policy, lotVehicles, snap.queue, gridSpec, rng);
    let tapped = false;
    for (const v of ordered) {
      const result = sim.tap(v.id);
      if (result === 'exited') {
        taps.push(v.id);
        tapped = true;
        recordPressure();
        settleWithSampling();
        break;
      }
    }
    steps++;
    if (!tapped) {
      return {
        won: false,
        taps,
        steps,
        slotPressureAvg: pressureSamples ? pressureSum / pressureSamples : 0,
        deadlockAt: steps,
      };
    }
  }
  return {
    won: false,
    taps,
    steps,
    slotPressureAvg: pressureSamples ? pressureSum / pressureSamples : 0,
    deadlockAt: steps,
  };
}

/** Single-policy solve from a level's initial state. */
export function solve(level: LevelData, opts: SolveOptions): SolveResult {
  const unlockedSlots = opts.unlockedSlots ?? VERIFY_SLOTS;
  const maxSteps = opts.maxSteps ?? MAX_STEPS;
  const sim = new Sim(level, { unlockedSlots });
  return solveFromSim(sim, level, opts.policy, opts.policySeed, maxSteps);
}

/**
 * 2-stage verify (ADR-4): try `firstPolicy` (default 'greedy') — accept
 * immediately on success. On failure, escalate through the remaining 8
 * policies in a fixed order, accepting on the first success, bounded by
 * `budget.maxSolves` solve() attempts total. `budget.policies` doesn't
 * change this algorithm (offline callers just pass a large maxSolves to
 * effectively try all 9; runtime callers pass maxSolves<=12, R8) — see
 * module header for why maxMs isn't read here: src/core/** may never call
 * Date.now()/performance.now() (P1 purity ban), so the millisecond budget
 * is honored by keeping maxSolves tight and is verified empirically by
 * wall-clock-measuring tests outside core (test/booster.test.ts), not
 * enforced from inside this function.
 */
export function verifyAgainstSim(
  makeSim: () => SimApi,
  level: LevelData,
  budget: VerifyBudget,
  firstPolicy?: PolicyId,
): VerifyResult {
  let attempts = 0;
  const tried: PolicyId[] = [];

  const attempt = (policy: PolicyId, policySeed?: number): SolveResult | null => {
    if (attempts >= budget.maxSolves) return null;
    attempts++;
    tried.push(policy);
    return solveFromSim(makeSim(), level, policy, policySeed, MAX_STEPS);
  };

  const first = firstPolicy ?? 'greedy';
  const firstSeed = first === 'random' ? RANDOM_SEEDS[0] : undefined;
  const firstResult = attempt(first, firstSeed);
  if (firstResult?.won) {
    return { accepted: true, solvedByCount: tried.length, policies: [first], taps: firstResult.taps, attempts };
  }

  const rest: PolicyId[] = [];
  for (const p of NAMED_TIEBREAKS) {
    if (p !== first) rest.push(p);
  }
  if (first !== 'random') rest.push('random', 'random', 'random', 'random');

  let randomSeedIdx = 0;
  for (const p of rest) {
    if (attempts >= budget.maxSolves) break;
    const seed = p === 'random' ? RANDOM_SEEDS[randomSeedIdx++] : undefined;
    const r = attempt(p, seed);
    if (r?.won) {
      return { accepted: true, solvedByCount: tried.length, policies: [p], taps: r.taps, attempts };
    }
  }

  return { accepted: false, solvedByCount: 0, policies: [], taps: [], attempts };
}

/** Top-level convenience: verify a level from its initial (freshly
 * constructed) state. Used by generator.ts (P2 mandatory post-generation
 * check), the offline curated-50/report pipelines, and property tests. */
export function verify(
  level: LevelData,
  budget: VerifyBudget,
  opts?: { unlockedSlots?: number; firstPolicy?: PolicyId },
): VerifyResult {
  const unlockedSlots = opts?.unlockedSlots ?? VERIFY_SLOTS;
  return verifyAgainstSim(() => new Sim(level, { unlockedSlots }), level, budget, opts?.firstPolicy);
}

/** G2's primary metric: mean win rate of the color-blind random-order bot
 * ("randomWinRate" — types.ts's CuratedLevelRecord doc calls this the
 * "greedy-mismatch random bot": with C colors and 4 verify slots, a bot that
 * ignores color when choosing what to tap fails to match the queue front
 * with probability (1-1/C)^4 in a given round, which is exactly the
 * generator-input confounder the G2 confounding warning documents). */
export function randomWinRate(level: LevelData, trials = 20, unlockedSlots?: number): number {
  let wins = 0;
  for (let i = 0; i < trials; i++) {
    const result = solve(level, {
      policy: 'random',
      policySeed: i + 1,
      unlockedSlots: unlockedSlots ?? VERIFY_SLOTS,
      maxSteps: MAX_STEPS,
    });
    if (result.won) wins++;
  }
  return wins / trials;
}

/** Fraction of vehicles that can exit immediately from the level's initial
 * layout — a generator-INPUT-correlated observational metric (pilot/report
 * only), not a gate metric (difficulty.ts header, G2 confounding warning). */
export function immediateFreeRatio(level: LevelData): number {
  if (level.vehicles.length === 0) return 0;
  const gridSpec = parseMask(level.grid);
  const occupancy = buildOccupancy(
    level.vehicles.map((v) => ({ id: v.id, anchor: v.anchor, dir: v.dir, length: LENGTH[v.kind] })),
  );
  let free = 0;
  for (const v of level.vehicles) {
    const front = frontCell(v.anchor, v.dir, LENGTH[v.kind]);
    const path = rayCells(front, v.dir, gridSpec);
    if (path.every(([c, r]) => !occupancy.has(cellKeyOf(c, r)))) free++;
  }
  return free / level.vehicles.length;
}

/** Longest chain of "vehicle A's path is blocked by vehicle B, whose path is
 * blocked by C, ..." in the level's initial layout — a structural proxy for
 * how deep the forced ordering runs. Report/pilot metric only (G2 §6.2
 * condition ㄷ tracks its trend across bands, but it is still generator
 * input at its root, same confounding caveat as immediateFreeRatio). */
export function dependencyDepth(level: LevelData): number {
  const gridSpec = parseMask(level.grid);
  const cellsById = new Map<number, Set<string>>();
  for (const v of level.vehicles) {
    const set = new Set(cellsOf(v.anchor, v.dir, LENGTH[v.kind]).map(([c, r]) => cellKeyOf(c, r)));
    cellsById.set(v.id, set);
  }
  const blockedBy = new Map<number, number[]>();
  for (const w of level.vehicles) {
    const front = frontCell(w.anchor, w.dir, LENGTH[w.kind]);
    const path = rayCells(front, w.dir, gridSpec);
    const pathKeys = new Set(path.map(([c, r]) => cellKeyOf(c, r)));
    const blockers: number[] = [];
    for (const v of level.vehicles) {
      if (v.id === w.id) continue;
      const cells = cellsById.get(v.id)!;
      for (const key of cells) {
        if (pathKeys.has(key)) {
          blockers.push(v.id);
          break;
        }
      }
    }
    blockedBy.set(w.id, blockers);
  }
  const memo = new Map<number, number>();
  const visiting = new Set<number>();
  const depthOf = (id: number): number => {
    const cached = memo.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 0; // defensive cycle guard — shouldn't occur for generated levels
    visiting.add(id);
    let best = 0;
    for (const b of blockedBy.get(id) ?? []) best = Math.max(best, depthOf(b) + 1);
    visiting.delete(id);
    memo.set(id, best);
    return best;
  };
  let maxDepth = 0;
  for (const v of level.vehicles) maxDepth = Math.max(maxDepth, depthOf(v.id));
  return maxDepth;
}

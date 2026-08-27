// Reverse-insertion level generator (M1-T5, spec T4 line 152). Builds a
// level by inserting vehicles one at a time such that each new vehicle's own
// exit ray is clear of every previously-placed vehicle — which guarantees
// (see sim.ts's deadlock completeness argument) that playing the vehicles
// back in the REVERSE of insertion order is always a valid, complete escape
// sequence: a constructive witness, per P2 ("생성 후 검증 없이는 어떤 레벨도
// 출제하지 않는다"). The queue is then built from that escape order and put
// through a bounded local shuffle for variety; because shuffling the queue
// can (rarely) break solvability, generateLevel() NEVER returns a level that
// hasn't passed a real solver.verify() — shuffle failures fall back to the
// unshuffled (structurally guaranteed) queue, and structural placement
// failures fall back through the relaxation ladder before giving up (P2,
// R3).

import type { ColorId, Dir, LevelData, PolicyId, VehicleDef, VehicleKind, VerifyBudget } from './types';
import type { BandParams } from './difficulty';
import { mulberry32, randInt, type RngLike } from './rng';
import { cellsOf, frontCell, inMask, isPathClear, parseMask, rayCells, usableCells, type Occupancy } from './grid';
import { buildOccupancy, cellKey } from './grid';
import { CAPACITY, LENGTH, MIN_COLORS } from './rules';
import { verify } from './solver';

/** Full 9-policy escalation (offline default) — used for the curated-50
 * pipeline, where accepting via any of the 8 tiebreak/random policies is
 * the intended behavior (D1'/ADR-4). scripts/report.ts's main N=1000
 * population deliberately overrides this with a greedy-ONLY budget (R5,
 * plan §6.2 선행 B): accepting via other policies is an acceptance bias
 * that would contaminate the measured-output statistics G2 judges bands
 * on, so that population must be filtered uniformly by the same policy. */
const DEFAULT_VERIFY_BUDGET: VerifyBudget = { policies: 'all', maxSolves: 9, maxMs: Number.POSITIVE_INFINITY };

export type ShuffleStrength = BandParams['shuffleStrength'];
export type KindMix = BandParams['kindMix'];

export interface GeneratorParams {
  /** Level id to stamp onto the returned LevelData. */
  id: number;
  seed: number;
  w: number;
  h: number;
  mask?: string;
  /** Number of distinct colors in play, e.g. 3 => colors 0..2. */
  colors: number;
  vehicleCount: number;
  kindMix: KindMix;
  densityMax: number;
  /** Generator input only (difficulty.ts header) — not read by this module;
   * carried through the params type so callers/tests can pass band tables
   * unmodified, and so a future placement-bias heuristic has an obvious
   * place to plug in without touching every call site. */
  targetFreeRatio: number;
  shuffleStrength: ShuffleStrength;
  freeSlots?: number;
  /** Overrides the verify budget used for the mandatory post-generation
   * check (P2). Defaults to full 9-policy escalation ('all', DEFAULT_VERIFY_
   * BUDGET) — pass a greedy-only budget for an unbiased measurement
   * population (R5). */
  verifyBudget?: VerifyBudget;
}

export interface GeneratedLevel {
  level: LevelData;
  /** Winning tap sequence — the same one solver.verify() confirmed. */
  taps: number[];
  /** Single-element (the policy that solved it), matching CuratedLevelRecord
   * ("policies[0] first"). */
  policies: PolicyId[];
  solvedByCount: number;
}

const DIRS: readonly Dir[] = ['N', 'S', 'E', 'W'];
const KINDS: readonly VehicleKind[] = ['car', 'shortBus', 'longBus'];
const GLOBAL_PLACEMENT_RETRY_BUDGET = 200;
const RELAXATION_STEPS = 3;

const SHUFFLE_WINDOW: Record<ShuffleStrength, number> = {
  strong: 16,
  medium: 10,
  weak: 6,
  minimal: 2,
};

/** Windowed (bounded-lookahead) shuffle: each queue entry may only move to
 * another position within `window` slots of its original one. Local moves
 * loosely correspond to "the receiving color needs to already be within
 * simultaneous-slot reach" (spec T4's "제한 셔플") without requiring the
 * generator to reason about slot capacity directly — actual safety is
 * enforced by the mandatory post-shuffle verify(), not by this function. */
function limitedShuffle(rng: RngLike, queue: readonly ColorId[], strength: ShuffleStrength): ColorId[] {
  const lookahead = SHUFFLE_WINDOW[strength];
  const result = queue.slice();
  for (let i = 0; i < result.length; i++) {
    const span = Math.min(lookahead, result.length - i);
    if (span <= 1) continue;
    const j = i + randInt(rng, 0, span);
    const tmp = result[i]!;
    result[i] = result[j]!;
    result[j] = tmp;
  }
  return result;
}

function pickKind(rng: RngLike, kindMix: KindMix, remainingBudget: number): VehicleKind | null {
  const eligible = KINDS.filter((k) => LENGTH[k] <= remainingBudget);
  if (eligible.length === 0) return null;
  const weights = eligible.map((k) => Math.max(0, kindMix[k]));
  const total = weights.reduce((a, b) => a + b, 0);
  if (total <= 0) return eligible[0]!;
  let r = rng.next() * total;
  for (let i = 0; i < eligible.length; i++) {
    r -= weights[i]!;
    if (r <= 0) return eligible[i]!;
  }
  return eligible[eligible.length - 1]!;
}

interface PlacementResult {
  vehicles: VehicleDef[];
}

function tryPlaceVehicles(
  rng: RngLike,
  w: number,
  h: number,
  mask: string | undefined,
  colors: number,
  vehicleCount: number,
  kindMix: KindMix,
  densityMax: number,
): PlacementResult | null {
  const gridSpec = parseMask({ w, h, mask });
  const budget = usableCells(gridSpec) * densityMax;
  const occupancy: Occupancy = new Map();
  const placed: VehicleDef[] = [];
  let cellsUsed = 0;
  let globalRetries = 0;
  let nextId = 1;

  while (placed.length < vehicleCount) {
    if (globalRetries >= GLOBAL_PLACEMENT_RETRY_BUDGET) return null;
    const kind = pickKind(rng, kindMix, budget - cellsUsed);
    if (!kind) return null;
    const dir = DIRS[randInt(rng, 0, DIRS.length)]!;
    const anchor: [number, number] = [randInt(rng, 0, w), randInt(rng, 0, h)];
    const cells = cellsOf(anchor, dir, LENGTH[kind]);
    const withinMask = cells.every(([c, r]) => inMask(gridSpec, c, r));
    const unoccupied = cells.every(([c, r]) => !occupancy.has(cellKey(c, r)));
    if (!withinMask || !unoccupied) {
      globalRetries++;
      continue;
    }
    const front = frontCell(anchor, dir, LENGTH[kind]);
    const path = rayCells(front, dir, gridSpec);
    if (!isPathClear(path, occupancy)) {
      globalRetries++;
      continue;
    }
    const color = randInt(rng, 0, colors) as ColorId;
    const vehicle: VehicleDef = { id: nextId++, kind, color, dir, anchor };
    placed.push(vehicle);
    for (const [c, r] of cells) occupancy.set(cellKey(c, r), vehicle.id);
    cellsUsed += LENGTH[kind];
  }

  return { vehicles: placed };
}

function tryGenerateOnce(params: GeneratorParams): GeneratedLevel | null {
  const rng = mulberry32(params.seed);
  const placement = tryPlaceVehicles(
    rng,
    params.w,
    params.h,
    params.mask,
    params.colors,
    params.vehicleCount,
    params.kindMix,
    params.densityMax,
  );
  if (!placement) return null;

  // Escape order = reverse of insertion order (see module header).
  const escapeOrder = [...placement.vehicles].reverse();
  const baseQueue: ColorId[] = [];
  for (const v of escapeOrder) {
    for (let i = 0; i < CAPACITY[v.kind]; i++) baseQueue.push(v.color);
  }

  const candidateQueues: ColorId[][] = [limitedShuffle(rng, baseQueue, params.shuffleStrength), baseQueue];

  const level: LevelData = {
    id: params.id,
    seed: params.seed,
    grid: { w: params.w, h: params.h, mask: params.mask },
    vehicles: placement.vehicles,
    queue: baseQueue,
    freeSlots: params.freeSlots ?? 4,
    difficulty: 1,
  };

  const verifyBudget = params.verifyBudget ?? DEFAULT_VERIFY_BUDGET;
  for (const queue of candidateQueues) {
    const candidateLevel: LevelData = { ...level, queue };
    const result = verify(candidateLevel, verifyBudget);
    if (result.accepted) {
      return {
        level: candidateLevel,
        taps: result.taps,
        policies: result.policies,
        solvedByCount: result.solvedByCount,
      };
    }
  }
  return null;
}

/**
 * Generate + verify one level. Placement retries up to
 * GLOBAL_PLACEMENT_RETRY_BUDGET internally; on failure (or on a shuffle that
 * breaks solvability even with the unshuffled fallback), relaxes
 * vehicleCount by -2 and colors by -1 up to RELAXATION_STEPS times before
 * giving up and returning null (R3 — the caller, e.g. scripts/gen-levels.ts
 * or endless.ts, is responsible for incrementing the seed and retrying;
 * this function never loops forever on a single seed).
 */
export function generateLevel(params: GeneratorParams): GeneratedLevel | null {
  for (let step = 0; step <= RELAXATION_STEPS; step++) {
    const vehicleCount = Math.max(1, params.vehicleCount - step * 2);
    const colors = Math.max(MIN_COLORS, params.colors - step);
    const attempt = tryGenerateOnce({ ...params, vehicleCount, colors });
    if (attempt) return attempt;
  }
  return null;
}

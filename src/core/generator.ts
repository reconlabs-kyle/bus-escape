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
import { cellsOf, frontCell, inMask, isPathClear, parseMask, rayCells, usableCells, type MaskGrid, type Occupancy } from './grid';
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
  /** Generator input (difficulty.ts header) — also doubles as the
   * placement-bias strength driver (R1 mitigation 1, see tryGenerateOnce):
   * `1 - targetFreeRatio` scales how strongly new vehicles are preferred to
   * land on an existing vehicle's exit ray during placement. */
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

/** How many candidate anchors to sample per placement attempt and pick the
 * best-scoring valid one from — see pickBiasedAnchor. 1 = pure uniform
 * random (no bias), matching the original behavior. */
function candidateCountFor(biasStrength: number): number {
  return 1 + Math.round(Math.max(0, Math.min(1, biasStrength)) * 6);
}

/**
 * Placement-bias mitigation (plan §5 R1 mitigation 1: "역삽입 시 신규 차량을
 * 기존 차량의 레이 경로 위에 우선 배치하는 배치 편향을 파라미터화"). Among
 * several candidate anchors, prefers ones whose cells fall on an
 * already-placed vehicle's OWN exit ray — i.e. the new vehicle will end up
 * BLOCKING that earlier vehicle once inserted, deliberately deepening the
 * dependency chain instead of leaving placement purely uniform-random. This
 * can only ever tighten dependencies, never loosen the correctness
 * requirement checked by the caller (still-clear ray for the new vehicle
 * itself, still no overlap) — it only changes WHICH of several otherwise-
 * valid candidates gets chosen.
 */
function pickBiasedAnchor(
  rng: RngLike,
  freeCells: readonly (readonly [number, number])[],
  gridSpec: MaskGrid,
  occupancy: Occupancy,
  placed: readonly VehicleDef[],
  dir: Dir,
  length: number,
  biasStrength: number,
): { anchor: [number, number]; cells: Array<[number, number]> } | null {
  if (freeCells.length === 0) return null;
  const candidateCount = candidateCountFor(biasStrength);
  let best: { anchor: [number, number]; cells: Array<[number, number]> } | null = null;
  let bestScore = -1;

  for (let i = 0; i < candidateCount; i++) {
    // Sample the ANCHOR from currently-free cells rather than blindly
    // across the whole grid — at high density (B4/B5's ~78% fill target),
    // most uniform-grid picks land directly on an already-occupied cell
    // and are wasted instantly; this alone is the difference between
    // placement succeeding and exhausting the retry budget a few vehicles
    // short of the target (empirically ~17% -> comfortably >40% raw
    // success at B5's exact geometry). The REST of the vehicle's footprint
    // (length-1 more cells) can still land on occupied/out-of-mask cells,
    // so all the same validity checks below still apply.
    const anchor: [number, number] = [...freeCells[randInt(rng, 0, freeCells.length)]!];
    const cells = cellsOf(anchor, dir, length);
    const withinMask = cells.every(([c, r]) => inMask(gridSpec, c, r));
    const unoccupied = cells.every(([c, r]) => !occupancy.has(cellKey(c, r)));
    if (!withinMask || !unoccupied) continue;
    const front = frontCell(anchor, dir, length);
    const ownPath = rayCells(front, dir, gridSpec);
    if (!isPathClear(ownPath, occupancy)) continue; // must stay immediately exitable at insertion time

    let score = 0;
    if (biasStrength > 0) {
      const cellSet = new Set(cells.map(([c, r]) => cellKey(c, r)));
      for (const other of placed) {
        const otherFront = frontCell(other.anchor, other.dir, LENGTH[other.kind]);
        const otherPath = rayCells(otherFront, other.dir, gridSpec);
        if (otherPath.some(([c, r]) => cellSet.has(cellKey(c, r)))) score++;
      }
    }
    if (best === null || score > bestScore) {
      best = { anchor, cells };
      bestScore = score;
    }
  }

  return best;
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
  biasStrength: number,
): PlacementResult | null {
  const gridSpec = parseMask({ w, h, mask });
  const budget = usableCells(gridSpec) * densityMax;
  let occupancy: Occupancy = new Map();
  const placed: VehicleDef[] = [];
  let cellsUsed = 0;
  let globalRetries = 0;
  let nextId = 1;

  const freeCells: Array<[number, number]> = [];
  for (let row = 0; row < h; row++) {
    for (let col = 0; col < w; col++) {
      if (inMask(gridSpec, col, row)) freeCells.push([col, row]);
    }
  }

  while (placed.length < vehicleCount) {
    if (globalRetries >= GLOBAL_PLACEMENT_RETRY_BUDGET) return null;
    const kind = pickKind(rng, kindMix, budget - cellsUsed);
    if (!kind) return null;
    const dir = DIRS[randInt(rng, 0, DIRS.length)]!;
    const picked = pickBiasedAnchor(rng, freeCells, gridSpec, occupancy, placed, dir, LENGTH[kind], biasStrength);
    if (!picked) {
      globalRetries++;
      continue;
    }
    const { anchor, cells } = picked;
    const color = randInt(rng, 0, colors) as ColorId;
    const vehicle: VehicleDef = { id: nextId++, kind, color, dir, anchor };
    placed.push(vehicle);
    const occupiedNow = new Set(cells.map(([c, r]) => cellKey(c, r)));
    // Rebuild via grid.ts's buildOccupancy (the canonical constructor)
    // rather than a hand-rolled Map — it's the same O(n) cost as the
    // manual .set() loop this replaces (n <= ~43 vehicles, negligible
    // either way) but also gets buildOccupancy's overlap-detection throw
    // as a real safety net instead of silently trusting placement never
    // produces one.
    occupancy = buildOccupancy(
      placed.map((v) => ({ id: v.id, anchor: v.anchor, dir: v.dir, length: LENGTH[v.kind] })),
    );
    // Remove the just-occupied cells from the free-cell pool (in place,
    // O(freeCells.length) — only runs once per successful placement, not
    // per retry attempt).
    let writeIdx = 0;
    for (let readIdx = 0; readIdx < freeCells.length; readIdx++) {
      const cell = freeCells[readIdx]!;
      if (!occupiedNow.has(cellKey(cell[0], cell[1]))) {
        freeCells[writeIdx++] = cell;
      }
    }
    freeCells.length = writeIdx;
    cellsUsed += LENGTH[kind];
  }

  return { vehicles: placed };
}

function tryGenerateOnce(params: GeneratorParams): GeneratedLevel | null {
  const rng = mulberry32(params.seed);
  // targetFreeRatio doubles as the placement-bias driver (mitigation 1):
  // bands with a lower target free ratio (harder bands, by difficulty.ts's
  // own design) get a proportionally stronger bias toward deliberately
  // blocking earlier-placed vehicles, deepening dependency chains rather
  // than leaving placement purely uniform-random. No new difficulty.ts
  // field needed — this reuses an existing band parameter for a second
  // purpose.
  const biasStrength = Math.max(0, Math.min(1, 1 - params.targetFreeRatio));
  const placement = tryPlaceVehicles(
    rng,
    params.w,
    params.h,
    params.mask,
    params.colors,
    params.vehicleCount,
    params.kindMix,
    params.densityMax,
    biasStrength,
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

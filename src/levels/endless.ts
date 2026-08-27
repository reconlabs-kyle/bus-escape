// Endless mode: levels 51+ (plan §4 M5-T2, AC#5). Runtime-generated, one
// level at a time, using the runtime verify budget (axis D: greedy-only,
// 1 attempt — "그리디 1회 우선 수용") rather than the curated-50 pipeline's
// unbounded 9-policy offline budget. On failure, retries with seed+1 up to
// MAX_SEED_RETRIES times; if every retry fails, substitutes a real curated
// B5 level instead (see substituteCuratedLevel below) rather than ever
// returning nothing.
//
// Deliberately does NOT import scripts/curated-pipeline.ts (node:crypto,
// only meant for the offline pipeline) or src/levels/index.ts's node:fs
// loader — this module (and endless.worker.ts, which wraps it in a Web
// Worker) must be safe to bundle into the browser. It DOES import
// `levelCatalog` from ./index.ts (the browser-safe static-JSON-import
// loader, M5-T1 item 3) for the curated-level substitution fallback.
//
// `unlockedSlots` is never a generation input here — verification always
// uses rules.VERIFY_SLOTS (AC#5: "생성 입력에 unlockedSlots 없음"), matching
// every other generation/verification path in the codebase (rules.ts's
// VERIFY_SLOTS monotonicity argument).

import type { CuratedLevelRecord, VerifyBudget } from '../core/types';
import { generateLevel } from '../core/generator';
import { BAND_TABLE } from '../core/difficulty';
import { DENSITY_MAX } from '../core/difficulty';
import { FREE_SLOTS, MAX_GRID, VERIFY_SLOTS } from '../core/rules';
import { hashLevelSeed } from '../core/rng';
import { levelCatalog } from './index';

export const LAST_CURATED_LEVEL = 50;

/** Runtime generation verify budget (axis D, plan §2.3): a single greedy
 * attempt — "그리디 1회 우선 수용". Unlike the booster-reverify runtime path
 * (sim.ts, maxSolves 12/maxMs 400), endless generation does NOT escalate to
 * more policies on failure; the plan's own retry mechanism for endless is
 * "실패 시 시드+1 ≤20회" (retry with a different seed), not "try more
 * policies on the same seed" — simpler and keeps each individual attempt
 * cheap, which matters more here since there can be up to 20 of them. */
const RUNTIME_VERIFY_BUDGET: VerifyBudget = { policies: 'greedyFirst', maxSolves: 1, maxMs: Number.POSITIVE_INFINITY };

/** Per-level generation attempts before falling back to a curated
 * substitute — plan-specified ("재시도 ≤20회"). */
const MAX_SEED_RETRIES = 20;

/** Endless difficulty ramps GENTLY from B5's own [vehicleRange[0],
 * colorRange[0]] up toward B5's own upper bound over this many endless
 * levels, then stays clamped there ("완만 램프, MAX 상한 클램프") — B5's
 * upper bound (43 vehicles / 8 colors, difficulty.ts) already sits at the
 * geometric ceiling difficulty.ts's own N1 arithmetic check derived (120
 * cells, DENSITY_MAX 0.78, MIN_SLACK_CELLS 4 leaves essentially no further
 * room), so "ramp" here means climbing from B5's OWN lower bound to its own
 * upper bound across the first ENDLESS_RAMP_LEVELS levels, not exceeding a
 * ceiling B5 hasn't already established. */
const ENDLESS_RAMP_LEVELS = 50;

function b5Band() {
  return BAND_TABLE[BAND_TABLE.length - 1]!;
}

function rampFraction(overflowIndex: number): number {
  return Math.min(1, overflowIndex / ENDLESS_RAMP_LEVELS);
}

function endlessVehicleCount(overflowIndex: number): number {
  const b5 = b5Band();
  const t = rampFraction(overflowIndex);
  return Math.round(b5.vehicleRange[0] + t * (b5.vehicleRange[1] - b5.vehicleRange[0]));
}

function endlessColors(overflowIndex: number): number {
  const b5 = b5Band();
  const t = rampFraction(overflowIndex);
  return Math.round(b5.colorRange[0] + t * (b5.colorRange[1] - b5.colorRange[0]));
}

/**
 * Deterministic curated-level substitute for when all MAX_SEED_RETRIES
 * generation attempts fail (should be exceedingly rare given B5's own
 * generous MIN_SLACK_CELLS headroom, but the plan requires a defined
 * fallback rather than ever surfacing "no level"). Cycles deterministically
 * through the 10 real B5 curated levels (41..50, always difficulty-matched
 * since B5 IS the hardest curated band) keyed off the endless level number,
 * and re-stamps `id` to the requested endless level number for a uniform
 * outward-facing shape.
 *
 * Critically, `seed` is NOT re-derived from the new `id` — it stays the
 * curated level's own original seed (the one it was actually generated AND
 * verified with). Callers MUST construct `new Sim(level, { seed: level.seed,
 * ... })` explicitly for any endless-mode level (generated OR substituted)
 * rather than relying on Sim's `opts.seed ?? hashLevelSeed(level.id)`
 * default — for a substituted level those two would disagree, and only
 * `level.seed` is actually correct for its own `taps`/verification.
 */
function substituteCuratedLevel(n: number): CuratedLevelRecord {
  const b5 = b5Band();
  const [lo, hi] = b5.levelRange;
  const span = hi - lo + 1;
  const sourceId = lo + (((n - LAST_CURATED_LEVEL - 1) % span) + span) % span;
  const source = levelCatalog.getLevel(sourceId);
  return { ...source, id: n };
}

function toCuratedRecord(
  n: number,
  generated: NonNullable<ReturnType<typeof generateLevel>>,
): CuratedLevelRecord {
  return {
    id: n,
    seed: generated.level.seed,
    grid: generated.level.grid,
    vehicles: generated.level.vehicles,
    queue: generated.level.queue,
    freeSlots: generated.level.freeSlots,
    // Endless levels are, by construction, always at or beyond B5's own
    // difficulty ceiling — there's no larger band to rank them against, so
    // unlike the curated 50's measured/ranked score, this is simply pinned
    // to the top of the 1..10 scale.
    difficulty: 10,
    verified: true,
    solvedByCount: generated.solvedByCount,
    // Not measured at runtime: solver.randomWinRate's default 20 trials
    // would multiply the per-level generation cost far past AC#5's
    // <=300ms/level budget (each trial is a full solve() call). -1 is an
    // explicit out-of-[0,1]-range sentinel meaning "unmeasured", not a
    // fabricated number — offline curated levels (scripts/curated-
    // pipeline.ts) DO measure this for real, since that pipeline has no
    // such wall-clock budget (axis D).
    randomWinRate: -1,
    taps: generated.taps,
    policies: generated.policies,
  };
}

/**
 * Generate (or substitute) endless level `n` (n > LAST_CURATED_LEVEL).
 * Pure/synchronous, deterministic (see test/endless.test.ts's "same number
 * twice -> deep-equal" requirement) — the async/Worker-backed API is
 * `generateEndlessLevelAsync` below; this is the function it (and tests)
 * actually call.
 */
export function generateEndlessLevel(n: number): CuratedLevelRecord {
  if (!Number.isInteger(n) || n <= LAST_CURATED_LEVEL) {
    throw new Error(`endless: level number must be an integer > ${LAST_CURATED_LEVEL}, got ${n}`);
  }
  const overflowIndex = n - LAST_CURATED_LEVEL;
  const b5 = b5Band();
  const vehicleCount = endlessVehicleCount(overflowIndex);
  const colors = endlessColors(overflowIndex);
  const baseSeed = hashLevelSeed(n);

  for (let attempt = 0; attempt < MAX_SEED_RETRIES; attempt++) {
    const seed = baseSeed + attempt;
    const generated = generateLevel({
      id: n,
      seed,
      w: MAX_GRID.w,
      h: MAX_GRID.h,
      // B5 (the band endless ramps from) is a full rectangular grid, no
      // mask — see difficulty.ts's mask: 'full' for B5/B4.
      colors,
      vehicleCount,
      kindMix: b5.kindMix,
      densityMax: DENSITY_MAX,
      targetFreeRatio: b5.targetFreeRatio,
      shuffleStrength: b5.shuffleStrength,
      freeSlots: FREE_SLOTS,
      verifyBudget: RUNTIME_VERIFY_BUDGET,
    });
    if (generated) return toCuratedRecord(n, generated);
  }

  return substituteCuratedLevel(n);
}

// ---------------------------------------------------------------------------
// Async API (Web Worker-backed, with a synchronous fallback) — M5-T2 item 4.
// ---------------------------------------------------------------------------

interface PendingRequest {
  resolve: (level: CuratedLevelRecord) => void;
  reject: (err: Error) => void;
}

let worker: Worker | null | undefined;
let requestCounter = 0;
const pending = new Map<number, PendingRequest>();

function getWorker(): Worker | null {
  if (worker !== undefined) return worker;
  if (typeof Worker === 'undefined') {
    worker = null;
    return null;
  }
  try {
    const instance = new Worker(new URL('./endless.worker.ts', import.meta.url), { type: 'module' });
    instance.onmessage = (event: MessageEvent<EndlessWorkerResponse>) => {
      const msg = event.data;
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      if (msg.ok) entry.resolve(msg.level);
      else entry.reject(new Error(msg.error));
    };
    instance.onerror = (event: ErrorEvent) => {
      // A worker-level failure (e.g. a syntax/load error) can't be
      // attributed to any single pending request id — reject them all so
      // callers don't hang forever.
      //
      // M3 fix (Phase 4 review, Major): this used to leave the dead
      // `worker` reference in place after unblocking pending callers, with
      // a comment claiming "fall back to sync generation for any future
      // request" that the code never actually did — getWorker()'s
      // `if (worker !== undefined) return worker` short-circuit would keep
      // handing out this SAME broken (but still non-null/non-undefined)
      // instance forever, and postMessage into a worker whose script
      // already failed to load never gets a response (no onmessage, and
      // browsers don't re-fire onerror for further messages into an
      // already-failed worker) — so every subsequent
      // generateEndlessLevelAsync() call hung forever. With M4-T4's
      // loading modal awaiting exactly this promise and no way to dismiss
      // it, that's a full game lock, not just a missed level.
      //
      // Terminating and clearing the reference here makes `worker` become
      // `null` (not `undefined`) — getWorker()'s `worker !== undefined`
      // check is then satisfied by the cached `null` itself, so it
      // returns `null` directly WITHOUT attempting `new Worker(...)`
      // again (verified: this is a one-strike circuit breaker, not a
      // per-call retry). `generateEndlessLevelAsync`'s own `!w` branch
      // then takes over permanently, matching what this comment always
      // claimed it did.
      const err = new Error(`endless: worker error: ${event.message}`);
      for (const [, entry] of pending) entry.reject(err);
      pending.clear();
      instance.terminate();
      worker = null;
    };
    worker = instance;
  } catch {
    worker = null;
  }
  return worker;
}

/**
 * Async wrapper around generateEndlessLevel — routes through a Web Worker
 * when available (keeps generation off the main thread during M4-T4's
 * loading modal), and falls back to synchronous generation, still Promise-
 * shaped, in environments without Worker support so callers never need two
 * code paths.
 */
export function generateEndlessLevelAsync(n: number): Promise<CuratedLevelRecord> {
  const w = getWorker();
  if (!w) {
    try {
      return Promise.resolve(generateEndlessLevel(n));
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }
  const id = requestCounter++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ id, level: n } satisfies EndlessWorkerRequest);
  });
}

/** Test-only escape hatch: drops the cached worker instance so tests can
 * re-exercise getWorker()'s environment-detection branch from a clean
 * slate. Not part of normal usage. */
export function __resetWorkerForTests(): void {
  worker?.terminate();
  worker = undefined;
  pending.clear();
}

// endless.worker.ts imports these two types (type-only — erased at compile
// time, so it costs nothing in the worker's own bundle even though this
// module also has runtime Worker-CLIENT code below that the worker itself
// never calls).
export interface EndlessWorkerRequest {
  id: number;
  level: number;
}

export type EndlessWorkerResponse =
  | { id: number; ok: true; level: CuratedLevelRecord }
  | { id: number; ok: false; error: string };

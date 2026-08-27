// Shared curated-50 generation pipeline (plan §4 M5-T1, §2.3 axis C). Both
// scripts/gen-levels.ts (writes src/levels/levels.json + seeds.json) and
// test/levels.checksum.slow.test.ts (regenerates in-memory and diffs
// against what's committed) import `buildCuratedCatalog` from here, so the
// "recipe" used to produce the committed files and the recipe used to
// detect drift from them can never accidentally diverge.
//
// Determinism contract: `buildCuratedCatalog()` is a pure function of
// src/core/difficulty.ts's BAND_TABLE + src/core/generator.ts's algorithm —
// no wall-clock, no unseeded randomness (P4). Re-running it (even from a
// fresh process) reproduces byte-identical CuratedLevelRecord[]/seed
// metadata, which is exactly what the checksum test exercises and what
// keeps `npm run gen:levels` git-diff-stable across reruns with no real
// input change.

import { createHash } from 'node:crypto';
import type { CuratedLevelRecord, VerifyBudget } from '../src/core/types';
import { generateLevel, type GeneratedLevel } from '../src/core/generator';
import { dependencyDepth, randomWinRate } from '../src/core/solver';
import { pressureFromTaps } from './report-shared';
import { BAND_TABLE, bandForLevel, DENSITY_MAX, MIN_SLACK_CELLS, type BandParams } from '../src/core/difficulty';
import { FREE_SLOTS, VERIFY_SLOTS } from '../src/core/rules';
import { hashLevelSeed } from '../src/core/rng';

export const FIRST_CURATED_LEVEL = 1;
export const LAST_CURATED_LEVEL = 50;

/** Offline verify budget (axis D): full 9-policy escalation, unbounded wall
 * clock — accuracy over speed, this only ever runs offline. */
const OFFLINE_BUDGET: VerifyBudget = { policies: 'all', maxSolves: 9, maxMs: Number.POSITIVE_INFINITY };

/** How many `random`-policy trials randomWinRate() runs per curated level.
 * Offline budget is unbounded (axis D table), so this is picked for label
 * accuracy rather than speed — well above solver.randomWinRate's own
 * default (20) since the curated 50 only ever run this once per commit. */
const CURATED_RANDOM_WIN_TRIALS = 30;

/** A single seed is retried this many times (base seed, base+1, base+2, …)
 * before a curated level id is treated as a hard failure. In practice
 * generateLevel()'s own internal 200-attempt placement retry + 3-step
 * relaxation ladder (generator.ts) essentially never needs this — every
 * band was sized (difficulty.ts's gridW/gridH) with comfortable
 * MIN_SLACK_CELLS headroom — but a bounded outer retry keeps this pipeline
 * robust to an unlucky individual seed draw without ever looping forever. */
const MAX_SEED_RETRIES_PER_LEVEL = 20;

export interface SeedRecord {
  id: number;
  band: BandParams['band'];
  seed: number;
  vehicleCount: number;
  colors: number;
  /** SHA-256 hex digest of the level's final CuratedLevelRecord (see
   * digestRecord below) — what test/levels.checksum.slow.test.ts diffs
   * against after a from-scratch regeneration. */
  digest: string;
}

export interface SeedsFile {
  /** Snapshot of the shared generation parameters at the time levels.json
   * was produced — informational (drift itself is caught by the digests
   * below, which are sensitive to DENSITY_MAX/VERIFY_SLOTS changes too
   * since regeneration re-reads the live constants, not these numbers). */
  densityMax: number;
  minSlackCells: number;
  verifySlots: number;
  levels: SeedRecord[];
}

export interface CuratedCatalog {
  levels: CuratedLevelRecord[];
  seeds: SeedsFile;
}

/**
 * Deterministic per-curated-level generation inputs. Seed comes from
 * rng.hashLevelSeed(id) — the SAME function `Sim`'s default seed derivation
 * uses (rng.ts/sim-api.ts contract note 1), reused here rather than
 * reinvented so "seed derived deterministically from level number" means
 * one canonical thing project-wide. vehicleCount/colors linearly
 * interpolate across the level's band range by the level's position within
 * the band, giving a smooth 1..50 progression rather than i.i.d. noise
 * level-to-level (this is the curated/hand-tuned catalog — random sampling
 * within band ranges is what scripts/pilot.ts and scripts/report.ts's
 * large populations already do, for a different purpose: measuring band
 * trends, not authoring a specific playable progression).
 */
function baseParamsForLevel(id: number): { band: BandParams; vehicleCount: number; colors: number; seed: number } {
  const band = bandForLevel(id);
  const [lo, hi] = band.levelRange;
  const span = hi - lo;
  const t = span === 0 ? 0 : (id - lo) / span;
  const vehicleCount = Math.round(band.vehicleRange[0] + t * (band.vehicleRange[1] - band.vehicleRange[0]));
  const colors = Math.round(band.colorRange[0] + t * (band.colorRange[1] - band.colorRange[0]));
  return { band, vehicleCount, colors, seed: hashLevelSeed(id) };
}

/**
 * Deterministic irregular-lot mask: cuts a stair-stepped triangular notch
 * of size `k` off each of the grid's 4 corners (a cheap approximation of an
 * octagon-ish lot silhouette), leaving the interior fully open. `k` scales
 * with the smaller grid dimension so the cut stays proportionate across
 * band grid sizes rather than a fixed absolute size eating a much bigger
 * fraction of a small B1 grid than a larger B3 one.
 *
 * Every (gridW, gridH, k) combination used by CURATED_MASK_CUT below was
 * numerically checked against difficulty.ts's own slack invariant
 * (usableCells * DENSITY_MAX - Σ LENGTH[kind] at the band's vehicleRange
 * upper bound >= MIN_SLACK_CELLS) before being picked — see the band-by-
 * band worked numbers in this module's test coverage
 * (test/levels.test.ts's band-grid sanity checks).
 */
export function cornerCutMask(w: number, h: number, k: number): string {
  let out = '';
  for (let row = 0; row < h; row++) {
    for (let col = 0; col < w; col++) {
      const dTL = col + row;
      const dTR = w - 1 - col + row;
      const dBL = col + (h - 1 - row);
      const dBR = w - 1 - col + (h - 1 - row);
      const cut = Math.min(dTL, dTR, dBL, dBR) < k;
      out += cut ? '0' : '1';
    }
  }
  return out;
}

function cornerCutSizeFor(band: BandParams): number {
  return Math.max(1, Math.floor(Math.min(band.gridW, band.gridH) / 4));
}

function maskForBand(band: BandParams): string | undefined {
  if (band.mask === 'full') return undefined;
  return cornerCutMask(band.gridW, band.gridH, cornerCutSizeFor(band));
}

function usableCellCount(mask: string | undefined, gridW: number, gridH: number): number {
  if (mask === undefined) return gridW * gridH;
  let n = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i] === '1') n++;
  return n;
}

/** Sanity-checks difficulty.ts's own documented slack invariant against a
 * band's actual (possibly masked) usable-cell count — thrown, not silently
 * logged, because a band that fails this at commit time would otherwise
 * only surface as a slow/flaky generation loop, which is much harder to
 * diagnose than a clear startup error naming the exact shortfall. */
function assertSlackInvariant(band: BandParams, mask: string | undefined): void {
  const usable = usableCellCount(mask, band.gridW, band.gridH);
  const budget = usable * DENSITY_MAX;
  // Worst-case cell usage at the band's own vehicleRange upper bound and
  // its own kindMix average length — matches difficulty.ts's N1 arithmetic
  // check's methodology.
  const avgLength = band.kindMix.car * 2 + band.kindMix.shortBus * 2 + band.kindMix.longBus * 3;
  const worstCaseCells = band.vehicleRange[1] * avgLength;
  const slack = budget - worstCaseCells;
  if (slack < MIN_SLACK_CELLS) {
    throw new Error(
      `curated-pipeline: band ${band.band} fails the MIN_SLACK_CELLS invariant — ` +
        `usable=${usable} budget=${budget.toFixed(2)} worstCaseCells=${worstCaseCells.toFixed(2)} ` +
        `slack=${slack.toFixed(2)} < ${MIN_SLACK_CELLS} (difficulty.ts gridW/gridH need adjusting)`,
    );
  }
}

interface RawLevel {
  id: number;
  band: BandParams['band'];
  seed: number;
  vehicleCount: number;
  colors: number;
  generated: GeneratedLevel;
  randomWinRateValue: number;
  slotPressureAvg: number;
  dependencyDepthValue: number;
}

function generateOneLevel(id: number): RawLevel {
  const { band, vehicleCount, colors, seed: baseSeed } = baseParamsForLevel(id);
  const mask = maskForBand(band);

  for (let attempt = 0; attempt < MAX_SEED_RETRIES_PER_LEVEL; attempt++) {
    const seed = baseSeed + attempt;
    const generated = generateLevel({
      id,
      seed,
      w: band.gridW,
      h: band.gridH,
      mask,
      colors,
      vehicleCount,
      kindMix: band.kindMix,
      densityMax: DENSITY_MAX,
      targetFreeRatio: band.targetFreeRatio,
      shuffleStrength: band.shuffleStrength,
      freeSlots: FREE_SLOTS,
      verifyBudget: OFFLINE_BUDGET,
    });
    if (!generated) continue;

    const randomWinRateValue = randomWinRate(generated.level, CURATED_RANDOM_WIN_TRIALS, VERIFY_SLOTS);
    const slotPressureAvg = pressureFromTaps(generated.level, generated.taps, VERIFY_SLOTS);
    const dependencyDepthValue = dependencyDepth(generated.level);

    return {
      id,
      band: band.band,
      seed,
      vehicleCount,
      colors,
      generated,
      randomWinRateValue,
      slotPressureAvg,
      dependencyDepthValue,
    };
  }

  throw new Error(
    `curated-pipeline: level ${id} (band ${band.band}) failed to generate+verify across ` +
      `${MAX_SEED_RETRIES_PER_LEVEL} seed attempts starting at ${baseSeed} — this should not ` +
      `happen given the band's MIN_SLACK_CELLS headroom; check for a difficulty.ts/generator.ts regression`,
  );
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Min-max normalize `value` into [0, 1] against the observed [min, max] of
 * a whole batch. Falls back to the batch midpoint (0.5) when every level in
 * the batch produced the same value (max === min) — an "unknown, treat as
 * average" default rather than an arbitrary 0 or a division by zero. */
function normalize(value: number, min: number, max: number): number {
  if (max === min) return 0.5;
  return (value - min) / (max - min);
}

/**
 * Measured-output difficulty score (M5-T1 spec): a weighted blend of the
 * same 4 signals the plan names —
 *
 *   0.5 * (1 - randomWinRate)   0.2 * (1 - 1/solvedByCount)
 *   0.2 * normalize(slotPressureAvg)   0.1 * normalize(dependencyDepth)
 *
 * — but empirically (see this function's own generation run) two of those
 * four saturate almost immediately past band B1 and stop discriminating
 * anything:
 *
 *   - randomWinRate collapses to ~0.00 for essentially every B2..B5 level
 *     (colors >= 3 already drives the color-blind random bot's per-round
 *     miss probability (1-1/C)^4 high enough — see solver.ts's
 *     randomWinRate doc and the G2 confounding warning, plan §6.2 — that a
 *     full playthrough almost never survives by chance). It stays a
 *     genuine, fine-grained signal ONLY within B1 (colors 2-3).
 *   - solvedByCount is 1 for literally every curated level (verified
 *     against this pipeline's own actual output): these are all
 *     constructively generated by reverse insertion, and solver.ts's
 *     greedy policy tie-breaks id-descending specifically to match that
 *     witness order (orderCandidates's own comment), so greedy always
 *     solves its own witness on the first try. `(1 - 1/solvedByCount)` is
 *     therefore a constant 0 across the whole curated 50 — kept in the sum
 *     per the plan's named term list (weight 0.2, contributes 0) rather
 *     than silently dropped, so this comment is the record of why it never
 *     moves rather than a mystery flat column.
 *
 * Using GLOBAL (whole-batch) min-max normalization for the other two terms
 * on top of that saturation produced a genuinely broken result: because
 * dependencyDepth and slotPressureAvg both scale with vehicleCount as much
 * as with band-intended difficulty (more vehicles -> structurally deeper
 * dependency chains and higher slot occupancy, independent of how "hard"
 * the band is meant to feel), and because slotPressureAvg specifically was
 * already found NON-monotonic across bands and demoted to observational-
 * only by G2's own re-judgment (EA-1: rho=-0.400 FAIL, shuffleStrength/
 * color-count tension), a flat `1 + globalScore*9` mapping produced B5's
 * mean difficulty (6.10) BELOW B2's (7.10) and B3/B4's (6.80/6.90) — an
 * inversion of the intended B1<B2<B3<B4<B5 progression that G2's own large-
 * N population trend (Spearman rho=-0.925 on R_b, rho=1.0 on
 * dependencyDepth — reports/difficulty-report.md) says IS real at the band
 * level, just not resolvable from a 10-level-per-band sample's raw metrics
 * alone without band identity as an anchor.
 *
 * Fix, part 1 (normalization scope): normalize slotPressureAvg and
 * dependencyDepth WITHIN each band's own 10-level sample (so they always
 * span their full [0,1] range inside a band, regardless of that band's
 * absolute vehicleCount scale) rather than across the whole 50 — band
 * identity itself (which G2 already validated as the real difficulty axis:
 * colors/vehicleCount/densityMax/targetFreeRatio + placement bias, EA-1's
 * conclusion) supplies CROSS-band ordering, so within-band metrics only
 * need to supply WITHIN-band variety, not repeat the cross-band job.
 *
 * Fix, part 2 (RANK, not raw score, decides position-in-band): a first
 * attempt anchored `floor + withinBandScore` (floor = 1 + 2*bandIndex, a
 * 2-wide bucket per band) and rounded to nearest integer — but rwrTerm
 * alone contributes exactly 0.5 * 1 = 0.50 once randomWinRate has already
 * saturated to 0 (every B3+ level, per the saturation note above), which
 * sits exactly ON Math.round's round-half-up boundary; ANY non-negative
 * contribution from the other three terms then pushes every single level
 * in that band to `floor + 1`, collapsing the entire band's variety to one
 * value (verified empirically: B3/B4/B5 all came out perfectly flat).
 * Using each level's RANK within its band's withinBandScore ordering
 * (ties broken by id) instead of the raw score's magnitude sidesteps the
 * saturation entirely — a band's worst 5 (by rank) land on `floor`, its
 * best 5 on `floor + 1`, regardless of how close together (or saturated)
 * the raw scores actually are.
 */
function computeWithinBandScore(
  level: RawLevel,
  bandPressureRange: { min: number; max: number },
  bandDepthRange: { min: number; max: number },
): number {
  const rwrTerm = 1 - level.randomWinRateValue;
  const sbcTerm = 1 - 1 / level.generated.solvedByCount;
  const pressureTerm = normalize(level.slotPressureAvg, bandPressureRange.min, bandPressureRange.max);
  const depthTerm = normalize(level.dependencyDepthValue, bandDepthRange.min, bandDepthRange.max);
  return 0.5 * rwrTerm + 0.2 * sbcTerm + 0.2 * pressureTerm + 0.1 * depthTerm;
}

/** rank: 0-based position (ascending withinBandScore) among `bandSize`
 * peers in the same band. rankFraction spans exactly [0, 1] across the
 * band regardless of how bunched the underlying scores are. */
function difficultyFromRank(bandIndex: number, rank: number, bandSize: number): number {
  const floor = 1 + bandIndex * 2;
  const rankFraction = bandSize <= 1 ? 0.5 : rank / (bandSize - 1);
  return clamp(Math.round(floor + rankFraction), floor, floor + 1);
}

/** Stable field order — JSON.stringify preserves object-literal insertion
 * order for string keys, so building the digest input this same way every
 * time is sufficient for a reproducible digest without a general-purpose
 * canonicalizer. Includes every field CuratedLevelRecord actually stores,
 * so a change to ANY of them (including the computed `difficulty`) shows up
 * as a digest mismatch. */
function digestRecord(record: CuratedLevelRecord): string {
  const canonical = {
    id: record.id,
    seed: record.seed,
    grid: record.grid,
    vehicles: record.vehicles,
    queue: record.queue,
    freeSlots: record.freeSlots,
    difficulty: record.difficulty,
    verified: record.verified,
    solvedByCount: record.solvedByCount,
    randomWinRate: record.randomWinRate,
    taps: record.taps,
    policies: record.policies,
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

/**
 * Regenerates the full curated 1..50 catalog from BAND_TABLE + generator.ts
 * from scratch — deterministic, no filesystem access (callers decide
 * whether/where to write it). This is the single recipe both
 * scripts/gen-levels.ts and test/levels.checksum.slow.test.ts run.
 */
export function buildCuratedCatalog(): CuratedCatalog {
  for (const band of BAND_TABLE) {
    assertSlackInvariant(band, maskForBand(band));
  }

  const raw: RawLevel[] = [];
  for (let id = FIRST_CURATED_LEVEL; id <= LAST_CURATED_LEVEL; id++) {
    raw.push(generateOneLevel(id));
  }

  // Per-band (not global) min-max ranges for the within-band normalization
  // computeWithinBandScore relies on, and per-band rank (not raw score
  // magnitude) for the actual difficulty bucket — see difficultyFromRank's
  // doc comment for why rank, not the raw score, decides the bucket.
  const bandIndexOf = new Map(BAND_TABLE.map((b, i) => [b.band, i]));
  const difficultyById = new Map<number, number>();
  for (const band of BAND_TABLE) {
    const inBand = raw.filter((r) => r.band === band.band);
    const pressures = inBand.map((r) => r.slotPressureAvg);
    const depths = inBand.map((r) => r.dependencyDepthValue);
    const pressureRange = { min: Math.min(...pressures), max: Math.max(...pressures) };
    const depthRange = { min: Math.min(...depths), max: Math.max(...depths) };
    const scored = inBand
      .map((r) => ({ id: r.id, score: computeWithinBandScore(r, pressureRange, depthRange) }))
      .sort((a, b) => a.score - b.score || a.id - b.id);
    const bandIndex = bandIndexOf.get(band.band)!;
    scored.forEach((entry, rank) => {
      difficultyById.set(entry.id, difficultyFromRank(bandIndex, rank, scored.length));
    });
  }

  const levels: CuratedLevelRecord[] = raw.map((r) => {
    const difficulty = difficultyById.get(r.id)!;
    const record: CuratedLevelRecord = {
      id: r.generated.level.id,
      seed: r.generated.level.seed,
      grid: r.generated.level.grid,
      vehicles: r.generated.level.vehicles,
      queue: r.generated.level.queue,
      freeSlots: r.generated.level.freeSlots,
      difficulty,
      verified: true,
      solvedByCount: r.generated.solvedByCount,
      randomWinRate: r.randomWinRateValue,
      taps: r.generated.taps,
      policies: r.generated.policies,
    };
    return record;
  });

  const seedRecords: SeedRecord[] = raw.map((r, i) => ({
    id: r.id,
    band: r.band,
    seed: r.seed,
    vehicleCount: r.vehicleCount,
    colors: r.colors,
    digest: digestRecord(levels[i]!),
  }));

  return {
    levels,
    seeds: {
      densityMax: DENSITY_MAX,
      minSlackCells: MIN_SLACK_CELLS,
      verifySlots: VERIFY_SLOTS,
      levels: seedRecords,
    },
  };
}

export { digestRecord };

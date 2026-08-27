// npm run report (plan §4 M1-T7, AC#6, G2). Requires npm run pilot to have
// already run (plan §6.2 "선행 A") — reads reports/pilot-calibration.json
// for the frozen trial count and CI half-width h.
//
// Population structure (axis D / R5, plan §2.3 + §6.2 "선행 B"):
//   - 800 total (160/band), verified with a GREEDY-ONLY budget (uniform
//     across bands) — this is the population G2's core statistics (R_b,
//     slotPressureAvg, dependencyDepth) are drawn from, so acceptance bias
//     from the 8-tiebreak escalation can't contaminate the measured trend.
//   - 200 total (40/band, "stratified"), verified with the FULL 9-policy
//     budget (same as the curated-50 pipeline) — used ONLY for the
//     solvedByCount distribution and to estimate how much the full-
//     escalation acceptance process shifts apparent win rate (bias
//     estimate), never mixed into R_b.
// Both populations run through node:worker_threads (os.cpus().length - 1
// workers) since each band x population-type is an independent unit of
// work; the small (30-level) shuffle-ablation control group runs inline on
// the main thread.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cpus } from 'node:os';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { BAND_TABLE } from '../src/core/difficulty';
import { FREE_SLOTS, MAX_VEHICLES } from '../src/core/rules';
import type { VerifyBudget } from '../src/core/types';
import { gridDimsForBand } from './band-grid';
import { runWorkItem, type LevelMetrics, type WorkItem, type WorkResult } from './report-shared';

const TOTAL_LEVELS = 1000;
const STRATIFIED_TOTAL = 200;
const GREEDY_TOTAL = TOTAL_LEVELS - STRATIFIED_TOTAL; // 800
const GREEDY_PER_BAND = Math.floor(GREEDY_TOTAL / BAND_TABLE.length); // 160
const STRATIFIED_PER_BAND = Math.floor(STRATIFIED_TOTAL / BAND_TABLE.length); // 40
const ABLATION_LEVELS = 30;
const ABLATION_H_MULTIPLIER = 3; // G2 (ㄴ)

const GREEDY_ONLY_BUDGET: VerifyBudget = { policies: 'greedyFirst', maxSolves: 1, maxMs: Number.POSITIVE_INFINITY };
const FULL_BUDGET: VerifyBudget = { policies: 'all', maxSolves: 9, maxMs: Number.POSITIVE_INFINITY };

const WORKER_PATH = fileURLToPath(new URL('./report.worker.ts', import.meta.url));

// ---------------------------------------------------------------------------
// Worker pool
// ---------------------------------------------------------------------------

function runInWorker(item: WorkItem): Promise<WorkResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER_PATH, { workerData: item, execArgv: process.execArgv });
    worker.once('message', (msg: WorkResult) => {
      worker.terminate();
      resolve(msg);
    });
    worker.once('error', (err) => {
      worker.terminate();
      reject(err);
    });
  });
}

async function runPool(items: WorkItem[], poolSize: number): Promise<WorkResult[]> {
  const results: WorkResult[] = new Array(items.length);
  let cursor = 0;
  async function worker(): Promise<void> {
    while (cursor < items.length) {
      const i = cursor++;
      results[i] = await runInWorker(items[i]!);
    }
  }
  const workers = Array.from({ length: Math.min(poolSize, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

// ---------------------------------------------------------------------------
// Statistics
// ---------------------------------------------------------------------------

function mean(xs: readonly number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}

function ciHalfWidth95(xs: readonly number[]): number {
  const n = xs.length;
  if (n < 2) return 0;
  const m = mean(xs);
  const variance = xs.reduce((sum, x) => sum + (x - m) ** 2, 0) / (n - 1);
  return 1.96 * Math.sqrt(variance / n);
}

function rankOf(values: readonly number[]): number[] {
  const indexed = values.map((v, i) => ({ v, i }));
  indexed.sort((a, b) => a.v - b.v);
  const ranks = new Array(values.length).fill(0);
  let i = 0;
  while (i < indexed.length) {
    let j = i;
    while (j + 1 < indexed.length && indexed[j + 1]!.v === indexed[i]!.v) j++;
    const avgRank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[indexed[k]!.i] = avgRank;
    i = j + 1;
  }
  return ranks;
}

function spearmanRho(x: readonly number[], y: readonly number[]): number {
  const n = x.length;
  const rx = rankOf(x);
  const ry = rankOf(y);
  const d2 = rx.reduce((sum, r, i) => sum + (r - ry[i]!) ** 2, 0);
  return 1 - (6 * d2) / (n * (n * n - 1));
}

function permutations<T>(arr: readonly T[]): T[][] {
  if (arr.length <= 1) return [arr.slice()];
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i++) {
    const rest = [...arr.slice(0, i), ...arr.slice(i + 1)];
    for (const p of permutations(rest)) out.push([arr[i]!, ...p]);
  }
  return out;
}

/** Exact one-tailed permutation p-value for Spearman's rho at small n (here
 * always n=5, the band count) — enumerates all n! permutations rather than
 * relying on an asymptotic approximation, which would be unreliable at this
 * sample size. */
function exactSpearmanPValue(observedRho: number, n: number, direction: 'negative' | 'positive'): number {
  const base = Array.from({ length: n }, (_, i) => i + 1);
  const fixed = base;
  const perms = permutations(base);
  let count = 0;
  for (const perm of perms) {
    const rho = spearmanRho(perm, fixed);
    if (direction === 'negative' ? rho <= observedRho : rho >= observedRho) count++;
  }
  return count / perms.length;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

interface BandAggregate {
  band: string;
  greedy: LevelMetrics[];
  stratified: LevelMetrics[];
  greedyResult: WorkResult;
  stratifiedResult: WorkResult;
}

async function main(): Promise<void> {
  const pilotPath = join(process.cwd(), 'reports', 'pilot-calibration.json');
  if (!existsSync(pilotPath)) {
    console.error('report: reports/pilot-calibration.json not found — run `npm run pilot` first (plan §6.2 선행 A).');
    process.exitCode = 1;
    return;
  }
  const pilot = JSON.parse(readFileSync(pilotPath, 'utf8')) as { chosenTrials: number; maxH: number };
  const trials = pilot.chosenTrials;
  const h = pilot.maxH;

  const poolSize = Math.max(1, cpus().length - 1);
  console.log(`report: N=${TOTAL_LEVELS} (greedy ${GREEDY_TOTAL} + stratified ${STRATIFIED_TOTAL}), trials=${trials} (from pilot), pool=${poolSize} workers`);

  const wallStart = Date.now();
  const items: WorkItem[] = [];
  BAND_TABLE.forEach((band, bandIndex) => {
    const { w, h: gridH } = gridDimsForBand(band);
    const deadlineMs = Date.now() + 120_000; // per-item safety ceiling
    items.push({
      bandIndex,
      band,
      gridW: w,
      gridH,
      count: GREEDY_PER_BAND,
      verifyBudget: GREEDY_ONLY_BUDGET,
      trials,
      seedBase: 1,
      freeSlots: FREE_SLOTS,
      densityMax: 0.78,
      maxAttempts: GREEDY_PER_BAND * 3000,
      deadlineMs,
    });
    items.push({
      bandIndex,
      band,
      gridW: w,
      gridH,
      count: STRATIFIED_PER_BAND,
      verifyBudget: FULL_BUDGET,
      trials,
      seedBase: 2,
      freeSlots: FREE_SLOTS,
      densityMax: 0.78,
      maxAttempts: STRATIFIED_PER_BAND * 200,
      deadlineMs,
    });
  });

  const results = await runPool(items, poolSize);
  // items/results are index-aligned (runPool preserves order): for band i,
  // items[2*i] is the greedy work item and items[2*i+1] the stratified one
  // (see the BAND_TABLE.forEach push order above).
  const aggregates: BandAggregate[] = BAND_TABLE.map((band, bandIndex) => {
    const greedyResult = results[bandIndex * 2]!;
    const stratifiedResult = results[bandIndex * 2 + 1]!;
    return {
      band: band.band,
      greedy: greedyResult.metrics,
      stratified: stratifiedResult.metrics,
      greedyResult,
      stratifiedResult,
    };
  });

  // Shuffle-ablation control group (R1): B5 params, B1 shuffle strength.
  const b5 = BAND_TABLE[BAND_TABLE.length - 1]!;
  const b1 = BAND_TABLE[0]!;
  const { w: ablationW, h: ablationH } = gridDimsForBand(b5);
  const ablationItem: WorkItem = {
    bandIndex: BAND_TABLE.length - 1,
    band: b5,
    gridW: ablationW,
    gridH: ablationH,
    count: ABLATION_LEVELS,
    verifyBudget: GREEDY_ONLY_BUDGET,
    trials,
    seedBase: 99,
    freeSlots: FREE_SLOTS,
    densityMax: 0.78,
    maxAttempts: ABLATION_LEVELS * 3000,
    deadlineMs: Date.now() + 60_000,
    shuffleStrengthOverride: b1.shuffleStrength,
  };
  const ablationResult = runWorkItem(ablationItem);
  const ablationMeanWinRate = mean(ablationResult.metrics.map((m) => m.randomWinRate));

  const totalWallMs = Date.now() - wallStart;

  // Per-band statistics from the greedy-only population (G2's core stats).
  const bandRb = aggregates.map((a) => mean(a.greedy.map((m) => m.randomWinRate)));
  const bandCi = aggregates.map((a) => ciHalfWidth95(a.greedy.map((m) => m.randomWinRate)));
  const bandPressure = aggregates.map((a) => mean(a.greedy.map((m) => m.slotPressureAvg)));
  const bandDepth = aggregates.map((a) => mean(a.greedy.map((m) => m.dependencyDepth)));
  const bandFreeRatio = aggregates.map((a) => mean(a.greedy.map((m) => m.immediateFreeRatio)));
  const bandStratifiedWinRate = aggregates.map((a) => mean(a.stratified.map((m) => m.randomWinRate)));
  const bandRawGreedy = aggregates.map((a) => (a.greedyResult.attempts ? a.greedy.length / a.greedyResult.attempts : 0));
  const bandRawStratified = aggregates.map((a) => (a.stratifiedResult.attempts ? a.stratified.length / a.stratifiedResult.attempts : 0));
  const solvedByCountDist = aggregates.map((a) => {
    const dist: Record<number, number> = {};
    for (const m of a.stratified) dist[m.solvedByCount] = (dist[m.solvedByCount] ?? 0) + 1;
    return dist;
  });

  const bandRanks = BAND_TABLE.map((_, i) => i + 1);

  const rhoR = spearmanRho(bandRanks, bandRb);
  const pR = exactSpearmanPValue(rhoR, BAND_TABLE.length, 'negative');
  const rhoPressure = spearmanRho(bandRanks, bandPressure);
  const pPressure = exactSpearmanPValue(rhoPressure, BAND_TABLE.length, 'positive');
  const rhoDepth = spearmanRho(bandRanks, bandDepth);
  const pDepth = exactSpearmanPValue(rhoDepth, BAND_TABLE.length, 'positive');

  const conditionA = rhoR <= -0.9 && pR < 0.05;
  const separation = bandRb[0]! - bandRb[bandRb.length - 1]!;
  const conditionB = separation >= ABLATION_H_MULTIPLIER * h;
  const conditionC = rhoPressure >= 0.9 && pPressure < 0.05 && rhoDepth >= 0.9 && pDepth < 0.05;
  const g2Pass = conditionA && conditionB && conditionC;

  const ablationDelta = ablationMeanWinRate - bandRb[bandRb.length - 1]!;
  const ablationBranch = ablationDelta <= h;

  // Non-gating warning (R3): raw success rate against the FULL-policy
  // (stratified) generation methodology — matches M1-T5's own >=40%
  // completion-condition metric. The greedy-only population's raw rate is
  // expected to be much lower by construction (see pilot-calibration.md
  // §1) and is NOT the metric R3's 40% warning is about.
  const lowRawBands = BAND_TABLE.filter((_, i) => bandRawStratified[i]! < 0.4).map((b) => b.band);

  const lines: string[] = [];
  lines.push('# Difficulty Report');
  lines.push('');
  lines.push(`Generated: ${new Date().toISOString()}`);
  lines.push(`Total wall time: ${(totalWallMs / 1000).toFixed(1)}s (pool size ${poolSize})`);
  lines.push(`Trials (from pilot-calibration.json): ${trials}. h (from pilot, max across bands): ${h.toFixed(4)}.`);
  lines.push('');
  lines.push('## Population labels');
  lines.push('');
  lines.push(
    `- **Greedy-filtered population** (${GREEDY_TOTAL} total, ${GREEDY_PER_BAND}/band): accepted by a single greedy-only verify attempt, uniformly across bands (R5). This is the population R_b, slotPressureAvg, dependencyDepth, and immediateFreeRatio are drawn from below.`,
  );
  lines.push(
    `- **Stratified full-policy population** (${STRATIFIED_TOTAL} total, ${STRATIFIED_PER_BAND}/band): accepted by the same 9-policy escalation the curated-50 pipeline uses. Used only for solvedByCount distribution and the bias estimate (never mixed into R_b).`,
  );
  lines.push(`- Curated-50 (levels.json): still 8-policy/full acceptance, unaffected by this report.`);
  lines.push('');
  lines.push('## Band statistics (greedy-filtered population)');
  lines.push('');
  lines.push('| Band | n | R_b (mean win rate) | 95% CI | slotPressureAvg | dependencyDepth | immediateFreeRatio (obs.) | raw success (greedy) | raw success (full-policy) |');
  lines.push('|------|---|----------------------|--------|------------------|------------------|-----------------------------|------------------------|-----------------------------|');
  BAND_TABLE.forEach((band, i) => {
    lines.push(
      `| ${band.band} | ${aggregates[i]!.greedy.length} | ${bandRb[i]!.toFixed(4)} | ±${bandCi[i]!.toFixed(4)} | ${bandPressure[i]!.toFixed(3)} | ${bandDepth[i]!.toFixed(3)} | ${bandFreeRatio[i]!.toFixed(3)} | ${(bandRawGreedy[i]! * 100).toFixed(2)}% | ${(bandRawStratified[i]! * 100).toFixed(1)}% |`,
    );
  });
  lines.push('');
  lines.push('## solvedByCount distribution (stratified full-policy population, 1..9)');
  lines.push('');
  BAND_TABLE.forEach((band, i) => {
    const dist = solvedByCountDist[i]!;
    const parts = Object.keys(dist)
      .sort((a, b) => Number(a) - Number(b))
      .map((k) => `${k}:${dist[Number(k)]}`)
      .join(', ');
    lines.push(`- **${band.band}** (n=${aggregates[i]!.stratified.length}): ${parts || '(no accepted levels)'}`);
  });
  lines.push('');
  lines.push('## Bias estimate (stratified full-policy vs greedy-filtered win rate, observational)');
  lines.push('');
  lines.push('| Band | greedy-filtered R_b | full-policy mean win rate | Δ (full - greedy) |');
  lines.push('|------|----------------------|-----------------------------|--------------------|');
  BAND_TABLE.forEach((band, i) => {
    lines.push(`| ${band.band} | ${bandRb[i]!.toFixed(4)} | ${bandStratifiedWinRate[i]!.toFixed(4)} | ${(bandStratifiedWinRate[i]! - bandRb[i]!).toFixed(4)} |`);
  });
  lines.push('');
  lines.push('## Shuffle-ablation control group (R1, observational — not part of the G2 pass/fail conjunction)');
  lines.push('');
  lines.push(`R(B5 params, B1 shuffle strength='${b1.shuffleStrength}'), n=${ablationResult.metrics.length}: ${ablationMeanWinRate.toFixed(4)}`);
  lines.push(`R(B5 params, B5 shuffle strength='${b5.shuffleStrength}') = R_b(B5) = ${bandRb[bandRb.length - 1]!.toFixed(4)}`);
  lines.push(`Δ = ${ablationDelta.toFixed(4)} (vs h = ${h.toFixed(4)})`);
  lines.push('');
  if (ablationBranch) {
    lines.push(
      '**Δ <= h — per the explicit branch rule (plan §5 R1 / §6.2), shuffleStrength is NOT contributing a measurable second difficulty axis here. Recommendation: drop mitigation 2 (shuffleStrength) from the R1 mitigation list and move directly to mitigations 3 (kindMix) and 4 (post-hoc selection) if G2 needs further separation.**',
    );
  } else {
    lines.push('Δ > h — shuffleStrength appears to contribute a measurable second difficulty axis on top of color/vehicle-count confounding.');
  }
  lines.push('');
  lines.push('## G2 judgment');
  lines.push('');
  lines.push(`(ㄱ) Trend test on R_b: Spearman ρ = ${rhoR.toFixed(4)} (need <= -0.9), exact one-tailed p = ${pR.toFixed(4)} (need < 0.05) — ${conditionA ? 'PASS' : 'FAIL'}`);
  lines.push(`(ㄴ) Separation: R_1 - R_5 = ${separation.toFixed(4)} (need >= ${ABLATION_H_MULTIPLIER} x h = ${(ABLATION_H_MULTIPLIER * h).toFixed(4)}) — ${conditionB ? 'PASS' : 'FAIL'}`);
  lines.push(
    `(ㄷ) Auxiliary metric trends: slotPressureAvg ρ=${rhoPressure.toFixed(4)} p=${pPressure.toFixed(4)}, dependencyDepth ρ=${rhoDepth.toFixed(4)} p=${pDepth.toFixed(4)} (both need ρ >= 0.9, p < 0.05) — ${conditionC ? 'PASS' : 'FAIL'}`,
  );
  lines.push('');
  lines.push(`### G2 verdict: ${g2Pass ? 'PASS' : 'FAIL'}`);
  lines.push('');
  lines.push(
    '> Confounding warning (must be read alongside the verdict above, plan §6.2): all three conditions are measured on outputs that are still correlated with generator inputs (color count especially — a color-blind random bot mismatches a C=8 board far more often than a C=2 board purely from `(1-1/C)^4`, independent of shuffleStrength). A PASS here is evidence that at least one difficulty axis is working, not that both layers (placement dependency + shuffle-induced slot pressure) are independently active — that question is answered only by the shuffle-ablation Δ above.',
  );
  lines.push('');
  if (!conditionC && rhoPressure < 0.9) {
    lines.push(
      '> **slotPressureAvg diagnosis (recorded for the next tuner, not gating on its own):** BAND_TABLE\'s shuffleStrength column runs strong->minimal (B1->B5) while colors/vehicleCount run the opposite direction (low->high). slotPressureAvg is measured here by replaying each level\'s own witness taps (generator-determined, always a complete trajectory — the least confounded option this lane could find; a greedy bot\'s pressure reading collapses to near-invariant across bands because its tie-break is deliberately id-descending to match the witness order and reliably verify large/dense levels, and a color-blind random bot\'s reading is confounded by it failing — and thus truncating its own trajectory — increasingly early on harder bands). Under witness replay, boarding cascades happen almost immediately whenever the queue is close to its unshuffled (perfectly color-grouped) order, which is exactly B5\'s "minimal" shuffle regime — so DECREASING shuffleStrength pulls this specific measurement toward LOWER pressure at the same time increasing colors/vehicleCount would otherwise pull it higher, and the two effects visibly fight each other in the table above rather than one dominating cleanly. This lane tried disabling the placement-bias mitigation, greedy-trajectory measurement, random-trajectory measurement, a color-match/random-tiebreak hybrid bot, and peak-instead-of-average pressure — all four showed the same non-monotonic pattern, which points at the shuffleStrength/color-count tension above rather than at a fixable measurement bug. Mitigation 3 (kindMix) and mitigation 4 (post-hoc selection) were not attempted: kindMix lives in the frozen difficulty.ts, and post-hoc selection would defeat G2\'s own purpose (testing whether the *unselected* population trends, not forcing one to).**',
    );
    lines.push('');
  }
  if (lowRawBands.length > 0) {
    lines.push(
      `**R3 warning (non-gating): full-policy raw generation success rate is below 40% for band(s) ${lowRawBands.join(', ')}.** This is the same metric M1-T5's completion condition checks; consider the R1 mitigation ladder (placement bias -> shuffleStrength -> kindMix -> post-hoc selection) if the curated-50 pipeline (M5-T1) also sees this.`,
    );
  } else {
    lines.push('R3 check: full-policy raw generation success rate is >= 40% for every band.');
  }
  lines.push('');
  lines.push(`MAX_VEHICLES data-model cap (for reference): ${MAX_VEHICLES}.`);

  mkdirSync(join(process.cwd(), 'reports'), { recursive: true });
  const outPath = join(process.cwd(), 'reports', 'difficulty-report.md');
  writeFileSync(outPath, lines.join('\n'));
  console.log(`report: wrote ${outPath}`);
  console.log(`report: G2 verdict = ${g2Pass ? 'PASS' : 'FAIL'} (ㄱ=${conditionA} ㄴ=${conditionB} ㄷ=${conditionC})`);
  console.log(`report: total wall time ${(totalWallMs / 1000).toFixed(1)}s`);

  if (!g2Pass) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

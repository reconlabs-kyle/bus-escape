// npm run pilot (plan §4 M1-T7, G2). Produces the calibration inputs
// scripts/report.ts's G2 judgment depends on, BEFORE report.ts runs
// (plan §6.2 "선행 A"):
//   1. Variance decomposition (R4+R6): 50 levels/band x randomWinRate(trials)
//      -> between-level / within-level (binomial) variance split, giving the
//      real 95% CI half-width `h` on a band's mean win rate R_b. This h is
//      what report.ts's G2 (ㄴ) separation condition and the shuffle-ablation
//      Delta-vs-h decision rule are measured against — it must NOT be an
//      assumed constant.
//   2. Wall-clock decomposition: generation time vs solve (randomWinRate)
//      time, measured separately and extrapolated to N=1000, to confirm the
//      report's total budget (~300s target) and decide the trial count lever
//      (20 -> 12) per R6 — MAX_STEPS and N are never the adjustable levers.
//
// Performance pilot (N4, playwright backend + worst-case frame-time
// distribution to freeze AC#2's headless thresholds) is EXPLICITLY scoped to
// only its render-independent part here (per this lane's assignment) — the
// actual measurement needs Lane B's src/render/spike.ts scene, which is a
// parallel, independent deliverable. This script documents that dependency
// in the output report rather than fabricating a number; G2 itself (this
// script's actual job) does not depend on it — only G3 (Lane B's gate) does.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cpus } from 'node:os';
import { generateLevel } from '../src/core/generator';
import { randomWinRate } from '../src/core/solver';
import { BAND_TABLE, DENSITY_MAX, type BandParams } from '../src/core/difficulty';
import { FREE_SLOTS } from '../src/core/rules';
import { mulberry32, randInt } from '../src/core/rng';
import type { VerifyBudget } from '../src/core/types';
import { gridDimsForBand } from './band-grid';

const LEVELS_PER_BAND = 50;
const TRIALS_CANDIDATES = [20, 12] as const;
const WALLCLOCK_BUDGET_S = 300;
const REPORT_TOTAL_LEVELS = 1000;

/** Greedy-only acceptance (R5) — the population report.ts's G2 statistics
 * are drawn from must be filtered by exactly one policy, uniformly, so
 * acceptance bias from the 8-tiebreak escalation doesn't contaminate the
 * measured trend. Matches DEFAULT for scripts/report.ts's main population. */
const GREEDY_ONLY_BUDGET: VerifyBudget = { policies: 'greedyFirst', maxSolves: 1, maxMs: Number.POSITIVE_INFINITY };

interface GenTiming {
  level: ReturnType<typeof generateLevel>;
  genMs: number;
}

function generateBandPopulation(
  band: BandParams,
  bandIndex: number,
  count: number,
  verifyBudget: VerifyBudget,
): { timings: GenTiming[]; rawSuccessRate: number; attempts: number } {
  const { w, h } = gridDimsForBand(band);
  const sampleRng = mulberry32(bandIndex * 104729 + 7);
  const timings: GenTiming[] = [];
  let attempts = 0;
  // Higher bands (more colors/vehicles) have a much lower greedy-only
  // acceptance rate by construction (greedy is deliberately the weakest
  // policy — see solver.ts), so the raw-attempt budget needed to reach
  // `count` successes grows steeply. Bound by both an attempt ceiling and a
  // wall-clock ceiling per band so a pathological band can't hang the pilot.
  const maxAttempts = count * 2000;
  const perBandDeadlineMs = Date.now() + 60_000;

  while (timings.length < count && attempts < maxAttempts && Date.now() < perBandDeadlineMs) {
    const vehicleCount = randInt(sampleRng, band.vehicleRange[0], band.vehicleRange[1] + 1);
    const colors = randInt(sampleRng, band.colorRange[0], band.colorRange[1] + 1);
    const seed = bandIndex * 1_000_000 + attempts + 1;
    attempts++;
    const start = Date.now();
    const generated = generateLevel({
      id: timings.length + 1,
      seed,
      w,
      h,
      colors,
      vehicleCount,
      kindMix: band.kindMix,
      densityMax: DENSITY_MAX,
      targetFreeRatio: band.targetFreeRatio,
      shuffleStrength: band.shuffleStrength,
      freeSlots: FREE_SLOTS,
      verifyBudget,
    });
    const genMs = Date.now() - start;
    if (generated) timings.push({ level: generated, genMs });
  }

  return { timings, rawSuccessRate: timings.length / attempts, attempts };
}

interface BandStats {
  band: string;
  n: number;
  mean: number;
  between: number;
  within: number;
  h: number; // 95% CI half-width on the band mean
  rawSuccessRate: number;
  avgGenMs: number;
  avgSolveMs: number;
}

function decomposeVariance(winRates: number[], trials: number): { mean: number; between: number; within: number; h: number } {
  const n = winRates.length;
  const mean = winRates.reduce((a, b) => a + b, 0) / n;
  const totalVar = n > 1 ? winRates.reduce((sum, r) => sum + (r - mean) ** 2, 0) / (n - 1) : 0;
  const meanWithin = winRates.reduce((sum, r) => sum + r * (1 - r), 0) / n / trials;
  const between = Math.max(0, totalVar - meanWithin);
  const seOfMean = Math.sqrt(totalVar / n);
  const h = 1.96 * seOfMean;
  return { mean, between, within: meanWithin, h };
}

function runPilot(trials: number): { stats: BandStats[]; totalGenMs: number; totalSolveMs: number } {
  const stats: BandStats[] = [];
  let totalGenMs = 0;
  let totalSolveMs = 0;

  BAND_TABLE.forEach((band, bandIndex) => {
    const { timings, rawSuccessRate } = generateBandPopulation(band, bandIndex, LEVELS_PER_BAND, GREEDY_ONLY_BUDGET);
    const winRates: number[] = [];
    let bandGenMs = 0;
    let bandSolveMs = 0;

    for (const { level, genMs } of timings) {
      bandGenMs += genMs;
      const solveStart = Date.now();
      const wr = randomWinRate(level!.level, trials);
      bandSolveMs += Date.now() - solveStart;
      winRates.push(wr);
    }

    totalGenMs += bandGenMs;
    totalSolveMs += bandSolveMs;

    const { mean, between, within, h } = decomposeVariance(winRates, trials);
    stats.push({
      band: band.band,
      n: winRates.length,
      mean,
      between,
      within,
      h,
      rawSuccessRate,
      avgGenMs: timings.length ? bandGenMs / timings.length : 0,
      avgSolveMs: timings.length ? bandSolveMs / timings.length : 0,
    });
  });

  return { stats, totalGenMs, totalSolveMs };
}

function main(): void {
  console.log(`pilot: running ${LEVELS_PER_BAND} levels/band x ${BAND_TABLE.length} bands, trials=${TRIALS_CANDIDATES[0]}...`);
  const wallStart = Date.now();
  const primary = runPilot(TRIALS_CANDIDATES[0]);
  const primaryWallMs = Date.now() - wallStart;

  // Wall-clock extrapolation to N=1000 (report.ts's real population size),
  // using this pilot's own measured per-level averages.
  const pilotLevelCount = LEVELS_PER_BAND * BAND_TABLE.length;
  const avgGenMsPerLevel = primary.totalGenMs / pilotLevelCount;
  const avgSolveMsPerLevel = primary.totalSolveMs / pilotLevelCount;
  const extrapolatedSerialS = ((avgGenMsPerLevel + avgSolveMsPerLevel) * REPORT_TOTAL_LEVELS) / 1000;

  const cpuParallelism = Math.max(1, cpus().length - 1);
  const extrapolatedParallelS = extrapolatedSerialS / cpuParallelism;

  let chosenTrials: number = TRIALS_CANDIDATES[0];
  let chosenStats = primary.stats;
  let secondaryNote = '';
  if (extrapolatedParallelS > WALLCLOCK_BUDGET_S) {
    console.log(
      `pilot: extrapolated N=1000 wall time ${extrapolatedParallelS.toFixed(1)}s exceeds ${WALLCLOCK_BUDGET_S}s budget at trials=${TRIALS_CANDIDATES[0]} — retrying with trials=${TRIALS_CANDIDATES[1]} (the only permitted lever, MAX_STEPS/N unchanged)`,
    );
    const fallback = runPilot(TRIALS_CANDIDATES[1]);
    const avgGenMsPerLevel2 = fallback.totalGenMs / pilotLevelCount;
    const avgSolveMsPerLevel2 = fallback.totalSolveMs / pilotLevelCount;
    const extrapolatedSerialS2 = ((avgGenMsPerLevel2 + avgSolveMsPerLevel2) * REPORT_TOTAL_LEVELS) / 1000;
    const extrapolatedParallelS2 = extrapolatedSerialS2 / cpuParallelism;
    chosenTrials = TRIALS_CANDIDATES[1];
    chosenStats = fallback.stats;
    secondaryNote = `\nAt trials=${TRIALS_CANDIDATES[1]}: extrapolated N=1000 wall time (serial) ${extrapolatedSerialS2.toFixed(1)}s, (parallel /${cpuParallelism}) ${extrapolatedParallelS2.toFixed(1)}s.`;
  }

  const maxH = Math.max(...chosenStats.map((s) => s.h));

  const lines: string[] = [];
  lines.push('# Pilot Calibration Report');
  lines.push('');
  lines.push(`Generated: ${new Date().toISOString()}`);
  lines.push(`Node: ${process.version}, CPUs available for parallelism: ${cpuParallelism} (os.cpus().length - 1)`);
  lines.push('');
  lines.push('## 1. Variance decomposition (R4+R6) and chosen trial count');
  lines.push('');
  lines.push(
    `Population: ${LEVELS_PER_BAND} levels/band, greedy-only-filtered (R5 unbiased population), grid dims and vehicleCount/colors sampled uniformly within each band's difficulty.ts range.`,
  );
  lines.push('');
  lines.push(`Trial count decision: pilot ran at trials=${TRIALS_CANDIDATES[0]} first (wall time ${(primaryWallMs / 1000).toFixed(1)}s for this pilot run itself).`);
  lines.push(`N=1000 extrapolation at trials=${TRIALS_CANDIDATES[0]}: serial ${extrapolatedSerialS.toFixed(1)}s, parallel (/${cpuParallelism}) ${extrapolatedParallelS.toFixed(1)}s.`);
  if (secondaryNote) lines.push(secondaryNote);
  lines.push('');
  lines.push(`**Chosen trials for scripts/report.ts: ${chosenTrials}.**`);
  lines.push('');
  lines.push('| Band | n | mean R_b | between-level var | within-level (binomial) var | 95% CI half-width h | raw success rate | avg gen ms | avg solve ms |');
  lines.push('|------|---|----------|--------------------|-------------------------------|----------------------|-------------------|------------|---------------|');
  for (const s of chosenStats) {
    lines.push(
      `| ${s.band} | ${s.n} | ${s.mean.toFixed(4)} | ${s.between.toFixed(5)} | ${s.within.toFixed(5)} | ${s.h.toFixed(4)} | ${(s.rawSuccessRate * 100).toFixed(1)}% | ${s.avgGenMs.toFixed(2)} | ${s.avgSolveMs.toFixed(2)} |`,
    );
  }
  lines.push('');
  lines.push(`**h (max across bands, used by G2 conditions ㄴ and the shuffle-ablation Δ<=h branch rule): ${maxH.toFixed(4)}**`);
  lines.push('');
  lines.push('## 2. Wall-clock decomposition (already folded into §1\'s extrapolation above)');
  lines.push('');
  lines.push(
    `Generation (placement + greedy-only verify) and randomWinRate (solve) time were measured separately per level so the N=1000 extrapolation isn't a blind multiply of a single combined pilot run — see the per-band avg gen/solve ms columns above.`,
  );
  lines.push('');
  lines.push('## 3. Performance pilot (N4) — scope note');
  lines.push('');
  lines.push(
    'The render-dependent portion of the performance pilot (playwright GPU/SwiftShader backend detection + worst-case scene frame-time distribution, used to freeze AC#2\'s headless thresholds) requires Lane B\'s src/render/spike.ts scene, which is this lane\'s parallel dependency, not this lane\'s deliverable. This section is intentionally left for that lane\'s script (scripts/perf-headless.ts) to populate once available; G2 (this script\'s actual gate) does not depend on it — only G3 does.',
  );
  lines.push('');

  mkdirSync(join(process.cwd(), 'reports'), { recursive: true });
  const outPath = join(process.cwd(), 'reports', 'pilot-calibration.md');
  writeFileSync(outPath, lines.join('\n'));

  // Machine-readable sidecar — scripts/report.ts reads this directly rather
  // than parsing the markdown, so the frozen thresholds (chosenTrials, h)
  // flow from pilot -> report without a fragile text-scraping step.
  const jsonPath = join(process.cwd(), 'reports', 'pilot-calibration.json');
  writeFileSync(
    jsonPath,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        chosenTrials,
        maxH,
        bands: chosenStats,
      },
      null,
      2,
    ),
  );
  console.log(`pilot: wrote ${jsonPath}`);
  console.log(`pilot: wrote ${outPath}`);
  console.log(`pilot: chosen trials=${chosenTrials}, h(max)=${maxH.toFixed(4)}`);
}

main();

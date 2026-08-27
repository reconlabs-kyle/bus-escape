// Shared generation/measurement logic for scripts/report.ts's worker pool —
// imported by both the main thread (for the small shuffle-ablation control
// group, run inline rather than through a worker) and scripts/report.worker.ts
// (for the bulk of the N=1000 population), so the two paths can never drift.

import type { BandParams } from '../src/core/difficulty';
import type { LevelData, VerifyBudget } from '../src/core/types';
import { generateLevel } from '../src/core/generator';
import { dependencyDepth, immediateFreeRatio, randomWinRate } from '../src/core/solver';
import { Sim } from '../src/core/sim';
import { mulberry32, randInt } from '../src/core/rng';

export interface WorkItem {
  bandIndex: number;
  band: BandParams;
  gridW: number;
  gridH: number;
  count: number;
  verifyBudget: VerifyBudget;
  trials: number;
  seedBase: number;
  freeSlots: number;
  densityMax: number;
  maxAttempts: number;
  deadlineMs: number;
  /** Overrides band.shuffleStrength — used by the shuffle-ablation control
   * group (R1): B5 params + B1 shuffle strength. */
  shuffleStrengthOverride?: BandParams['shuffleStrength'];
}

export interface LevelMetrics {
  randomWinRate: number;
  slotPressureAvg: number;
  dependencyDepth: number;
  immediateFreeRatio: number;
  solvedByCount: number;
}

export interface WorkResult {
  bandIndex: number;
  metrics: LevelMetrics[];
  attempts: number;
  genMsTotal: number;
  solveMsTotal: number;
}

/**
 * slotPressureAvg (spec T4's "average occupied slots during the
 * simulation") is measured by replaying the level's own recorded witness
 * taps — generator-determined (reverse insertion order), independent of
 * which solver.ts policy/tie-break ends up confirming the level. Two
 * bot-driven alternatives were tried and rejected: greedy's tie-break is
 * deliberately id-descending (matching the witness order, needed for
 * verify() to reliably confirm dense/large levels — see solver.ts's
 * orderCandidates), which makes greedy's own play near-optimal and its
 * pressure reading nearly invariant across bands; the color-blind random
 * bot fails (gets 'stuck') increasingly early as bands get harder, which
 * *truncates* its trajectory and confounds "average pressure" with "how
 * many steps it survived" rather than true difficulty. The witness replay
 * has neither problem: it's always a complete, generator-determined
 * trajectory, sampled after every state-changing operation (each tap and
 * each individual boarding step inside settle(), not just once per tap).
 */
export function pressureFromTaps(level: LevelData, taps: readonly number[], freeSlots: number): number {
  const sim = new Sim(level, { unlockedSlots: freeSlots });
  let sum = 0;
  let samples = 0;
  const sample = (): void => {
    const occupied = sim.snapshot().slots.filter((s) => s.occupantVehicleId !== null).length;
    sum += occupied;
    samples++;
  };
  for (const id of taps) {
    sim.tap(id);
    sample();
    while (sim.step()) sample();
  }
  return samples ? sum / samples : 0;
}

export function runWorkItem(item: WorkItem): WorkResult {
  const sampleRng = mulberry32(item.bandIndex * 104729 + item.seedBase);
  const metrics: LevelMetrics[] = [];
  let attempts = 0;
  let genMsTotal = 0;
  let solveMsTotal = 0;

  while (metrics.length < item.count && attempts < item.maxAttempts && Date.now() < item.deadlineMs) {
    const vehicleCount = randInt(sampleRng, item.band.vehicleRange[0], item.band.vehicleRange[1] + 1);
    const colors = randInt(sampleRng, item.band.colorRange[0], item.band.colorRange[1] + 1);
    const seed = item.bandIndex * 10_000_000 + item.seedBase * 1_000_000 + attempts + 1;
    attempts++;

    const genStart = Date.now();
    const generated = generateLevel({
      id: metrics.length + 1,
      seed,
      w: item.gridW,
      h: item.gridH,
      colors,
      vehicleCount,
      kindMix: item.band.kindMix,
      densityMax: item.densityMax,
      targetFreeRatio: item.band.targetFreeRatio,
      shuffleStrength: item.shuffleStrengthOverride ?? item.band.shuffleStrength,
      freeSlots: item.freeSlots,
      verifyBudget: item.verifyBudget,
    });
    genMsTotal += Date.now() - genStart;
    if (!generated) continue;

    const solveStart = Date.now();
    const wr = randomWinRate(generated.level, item.trials, item.freeSlots);
    const pressure = pressureFromTaps(generated.level, generated.taps, item.freeSlots);
    solveMsTotal += Date.now() - solveStart;

    metrics.push({
      randomWinRate: wr,
      slotPressureAvg: pressure,
      dependencyDepth: dependencyDepth(generated.level),
      immediateFreeRatio: immediateFreeRatio(generated.level),
      solvedByCount: generated.solvedByCount,
    });
  }

  return { bandIndex: item.bandIndex, metrics, attempts, genMsTotal, solveMsTotal };
}

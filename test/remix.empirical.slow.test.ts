// EA-3 empirical validation (plan Execution Amendments — see tuning.ts's
// remixSwapCandidates doc comment and sim.ts's tryApplyRemix). Test-ified
// version of the reproduction harness the team lead originally handed over
// for the C2 finding ("remix 0/372" under the old independent-recolor
// design) — same walk, same play heuristic, same 8-trials-per-curated-level
// structure — now measuring the swap-based redesign instead.
//
// Separated into *.slow.test.ts (run via `npm run test:levels`, not the
// default `npm run test`) because it plays all 50 curated levels x 8 trials
// each to failure, calling the real solver through every stuck encounter —
// far more solver work than any other single test file.
//
// What this file is NOT: a claim that remix now "works" unconditionally.
// The C2 proof (tuning.ts's doc comment) already established that a swap
// without a front-color match can never unstick a genuinely stuck state —
// those ("priority-2-only") cases are asserted to fail 100% of the time,
// on purpose, as a standing regression check on that same mathematical
// necessity (if this ever starts passing, something is very wrong: it
// would mean either the balance invariant broke, or verifyAgainstSim
// accepted a witness that doesn't actually exist). Where a front-color
// match exists ("priority-1"), the measured baseline (see the harness run
// this file's floors are derived from) is 96.5% (82/85) success for
// small/medium puzzles (remaining < 100) and only 26.0% (71/273) for huge
// (B4/B5-scale, remaining >= 100) puzzles — the huge-bucket shortfall is a
// SOLVER-STRENGTH limitation (verifyAgainstSim's policies/maxSolves ceiling
// struggling on very large search spaces), not a swap-candidate-design
// flaw; separately confirmed by measuring conditional-on-candidate-exists
// success against a much larger offline maxSolves budget, which recovers
// most of the shortfall. Floors below are set comfortably below the
// measured baseline (regression detection, not a target) so unrelated
// solver/generator tuning doesn't flake this file.

import { describe, expect, it } from 'vitest';
import { Sim } from '../src/core/sim';
import { remixSwapCandidates } from '../src/core/tuning';
import { getLevel, levelCount } from '../src/levels/node-loader';
import type { SimState, VehicleZone } from '../src/core/types';

interface RunStats {
  stuckSeen: number;
  noCandidate: number;
  remixTried: number;
  remixOk: number;
  p1Total: number;
  p1Ok: number;
  p2Total: number;
  p2Ok: number;
  smallTotal: number; // priority-1, remaining < 100
  smallOk: number;
  hugeTotal: number; // priority-1, remaining >= 100
  hugeOk: number;
  canApplyMismatches: number;
}

/** Same walk as the original C2 reproduction harness: for every curated
 * level, 8 trials, tapping lot vehicles by a fixed (seed-independent of
 * Math.random — P1) deterministic heuristic until stuck, then evaluating
 * remix (recording detailed stats) before falling through to sort/remove
 * exactly as the original harness did, so the "stuck states encountered"
 * count stays comparable to the historical C2 baseline (372). */
function runEmpiricalHarness(): RunStats {
  const stats: RunStats = {
    stuckSeen: 0,
    noCandidate: 0,
    remixTried: 0,
    remixOk: 0,
    p1Total: 0,
    p1Ok: 0,
    p2Total: 0,
    p2Ok: 0,
    smallTotal: 0,
    smallOk: 0,
    hugeTotal: 0,
    hugeOk: 0,
    canApplyMismatches: 0,
  };

  for (let id = 1; id <= levelCount(); id++) {
    const level = getLevel(id);
    for (let trial = 0; trial < 8; trial++) {
      const sim = new Sim(level, { seed: level.seed });
      let guard = 0;
      while (guard++ < 400) {
        if (sim.status === 'won') break;
        if (sim.status === 'stuck') {
          stats.stuckSeen++;
          const snap: SimState = sim.snapshot();
          const candidates = remixSwapCandidates(snap);
          const canRemix = sim.canApplyBooster('remix');
          if (canRemix !== (candidates.length > 0)) stats.canApplyMismatches++;

          if (candidates.length === 0) {
            stats.noCandidate++;
          } else {
            stats.remixTried++;
            const first = candidates[0]!;
            const lotColor = snap.vehicles.find((v) => v.id === first.lotId)!.color;
            const isPriority1 = snap.queue.length > 0 && lotColor === snap.queue[0];
            const remaining = snap.remaining;
            const ok = sim.applyBooster('remix'); // DEFAULT_RUNTIME_BUDGET (R8): greedyFirst, maxSolves 12
            if (ok) stats.remixOk++;
            if (isPriority1) {
              stats.p1Total++;
              if (ok) stats.p1Ok++;
              if (remaining < 100) {
                stats.smallTotal++;
                if (ok) stats.smallOk++;
              } else {
                stats.hugeTotal++;
                if (ok) stats.hugeOk++;
              }
            } else {
              stats.p2Total++;
              if (ok) stats.p2Ok++;
            }
          }

          if (sim.status === 'stuck' && sim.canApplyBooster('sort')) sim.applyBooster('sort');
          if (sim.status === 'stuck') {
            const targets = sim.getRemoveTargets();
            if (targets.length > 0) sim.applyBooster('remove', targets[trial % targets.length]!);
          }
          if (sim.status === 'stuck') break;
          continue;
        }

        const lot = sim.snapshot().vehicles.filter((v) => v.zone === ('lot' as VehicleZone));
        if (lot.length === 0) break;
        const pick = lot[(trial * 7 + guard) % lot.length]!;
        if (sim.tap(pick.id) === 'exited') {
          sim.settle();
        } else {
          let moved = false;
          for (const v of lot) {
            if (sim.tap(v.id) === 'exited') {
              sim.settle();
              moved = true;
              break;
            }
          }
          if (!moved) break;
        }
      }
    }
  }
  return stats;
}

describe('remix EA-3 empirical validation (curated-50 stuck-state harness, slow)', () => {
  const stats = runEmpiricalHarness();

  it('reaches a realistic number of real stuck encounters via actual play (sanity — not a remix-correctness assertion)', () => {
    // Historical C2 baseline on this exact harness/curated set was 372. Not
    // pinned exactly (levels.json could legitimately regenerate with a
    // different byte-identical-but-not-numerically-identical catalog), but
    // this many curated levels x 8 trials each should reliably produce
    // several hundred real stuck encounters.
    expect(stats.stuckSeen).toBeGreaterThan(300);
    expect(stats.remixTried).toBeGreaterThan(300);
    console.log(
      `remix EA-3 empirical: ${stats.stuckSeen} stuck encounters, ` +
        `${stats.noCandidate} with no valid swap candidate, ` +
        `${stats.remixTried} attempted (canApplyBooster=true).`,
    );
  });

  it('canApplyBooster("remix") exactly tracks "a valid swap candidate exists" (real-effect principle, EA-3)', () => {
    expect(stats.canApplyMismatches).toBe(0);
  });

  it('priority-2-only candidates (no front-color match available) NEVER succeed — mathematically necessary, not a solver weakness', () => {
    // C2's proof: a genuinely stuck state permits zero moves until the
    // queue's front color has somewhere to board. A swap that doesn't
    // create a front match cannot unstick the state, regardless of solver
    // strength or budget. If this ever starts passing, investigate rather
    // than raising the floor — it would mean the invariant or the verify
    // gate broke, not that remix "got better".
    expect(stats.p2Total).toBeGreaterThan(0); // the case actually occurs in real play
    expect(stats.p2Ok).toBe(0);
    console.log(`remix EA-3 empirical: priority-2-only (no front match) ${stats.p2Ok}/${stats.p2Total} (expected 0).`);
  });

  it('priority-1 (front-color match exists), small/medium puzzles (remaining < 100) succeed at a high rate', () => {
    expect(stats.smallTotal).toBeGreaterThan(0);
    const rate = stats.smallOk / stats.smallTotal;
    // Measured baseline: 82/85 = 96.5%. Floor set well below that —
    // regression detection, not a target.
    expect(rate).toBeGreaterThanOrEqual(0.85);
    console.log(
      `remix EA-3 empirical: priority-1 small/med (remaining<100) ${stats.smallOk}/${stats.smallTotal} ` +
        `(${(rate * 100).toFixed(1)}%).`,
    );
  });

  it('priority-1 (front-color match exists), huge puzzles (remaining >= 100) succeed at a rate consistent with a solver-strength (not swap-design) limitation', () => {
    expect(stats.hugeTotal).toBeGreaterThan(0);
    const rate = stats.hugeOk / stats.hugeTotal;
    // Measured baseline: 71/273 = 26.0%. Floor set comfortably below that —
    // this bucket is bounded by verifyAgainstSim's runtime policy/maxSolves
    // ceiling on very large search spaces (a separate, already-reported
    // limitation), not by remixSwapCandidates's design, so this assertion
    // exists to catch a severe regression (e.g. the swap or verify wiring
    // breaking outright), not to hold the solver to today's exact strength.
    expect(rate).toBeGreaterThanOrEqual(0.15);
    console.log(
      `remix EA-3 empirical: priority-1 huge (remaining>=100) ${stats.hugeOk}/${stats.hugeTotal} ` +
        `(${(rate * 100).toFixed(1)}%) — solver-strength-bounded, not a swap-design gap.`,
    );
  });

  it('reports the overall aggregate success rate', () => {
    const overallRate = stats.remixOk / stats.remixTried;
    console.log(
      `remix EA-3 empirical: OVERALL ${stats.remixOk}/${stats.remixTried} (${(overallRate * 100).toFixed(1)}%) ` +
        `[priority-1: ${stats.p1Ok}/${stats.p1Total}, priority-2-only: ${stats.p2Ok}/${stats.p2Total}] ` +
        `over ${stats.stuckSeen} total stuck encounters (${stats.noCandidate} had no valid candidate).`,
    );
    expect(overallRate).toBeGreaterThan(0); // EA-3's whole point vs. C2's 0/372 baseline
  });
});

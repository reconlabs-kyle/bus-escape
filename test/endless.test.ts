// AC#5 (plan §3, §4 M5-T2): endless mode, levels 51+. Node-headless by
// design — exercises generateEndlessLevel (the core sync function) directly
// rather than through the Worker wrapper (endless.worker.ts), matching the
// plan's own framing: "이 테스트는 노드 헤드리스이므로 UI(로딩 모달)에
// 의존하지 않는다 — G6이 UI 완성을 기다리지 않는다."

import { describe, expect, it } from 'vitest';
import { generateEndlessLevel, LAST_CURATED_LEVEL } from '../src/levels/endless';
import { Sim } from '../src/core/sim';
import { verify } from '../src/core/solver';
import { VERIFY_SLOTS } from '../src/core/rules';

const SAMPLE_START = LAST_CURATED_LEVEL + 1; // 51
const SAMPLE_COUNT = 100;
const SAMPLE_IDS = Array.from({ length: SAMPLE_COUNT }, (_, i) => SAMPLE_START + i); // 51..150

describe('endless.generateEndlessLevel: rejects out-of-range input', () => {
  it('throws for a level number at or below LAST_CURATED_LEVEL', () => {
    expect(() => generateEndlessLevel(50)).toThrow(/> 50/);
    expect(() => generateEndlessLevel(0)).toThrow();
    expect(() => generateEndlessLevel(-1)).toThrow();
  });

  it('throws for a non-integer level number', () => {
    expect(() => generateEndlessLevel(51.5)).toThrow();
  });
});

describe('endless.generateEndlessLevel: 51..150 (100 levels) all win, within budget', () => {
  const results = SAMPLE_IDS.map((n) => {
    const start = Date.now();
    const level = generateEndlessLevel(n);
    const elapsedMs = Date.now() - start;
    return { n, level, elapsedMs };
  });

  it('every level replays its own taps to a win against a fresh Sim seeded with its OWN level.seed', () => {
    let won = 0;
    for (const { n, level } of results) {
      // Endless levels (generated or curated-substitute) must be
      // constructed with an explicit seed — level.id does not derive
      // level.seed for these (endless.ts's substituteCuratedLevel doc
      // comment), unlike the curated 1..50 catalog where they coincide by
      // construction.
      const sim = new Sim(level, { seed: level.seed, unlockedSlots: VERIFY_SLOTS });
      for (const vehicleId of level.taps) {
        const result = sim.tap(vehicleId);
        expect(result).toBe('exited');
        sim.settle();
      }
      if (sim.status === 'won') won++;
      else console.error(`[endless.test] level ${n} taps replay left status '${sim.status}'`);
    }
    expect(won).toBe(SAMPLE_COUNT);
  });

  it('every level independently re-verifies via solver.verify()', () => {
    let accepted = 0;
    for (const { level } of results) {
      const outcome = verify(level, { policies: 'all', maxSolves: 9, maxMs: Number.POSITIVE_INFINITY }, { firstPolicy: level.policies[0] });
      if (outcome.accepted) accepted++;
    }
    expect(accepted).toBe(SAMPLE_COUNT);
  });

  it('queue.length === sum of vehicle capacities for every level', () => {
    for (const { level } of results) {
      const totalCapacity = level.vehicles.reduce((sum, v) => {
        const capacity = { car: 4, shortBus: 6, longBus: 10 }[v.kind];
        return sum + capacity;
      }, 0);
      expect(level.queue.length).toBe(totalCapacity);
    }
  });

  it('every level averages <= 300ms wall-clock (generation + verify)', () => {
    const slow = results.filter((r) => r.elapsedMs > 300);
    if (slow.length > 0) {
      console.error(`[endless.test] levels over 300ms: ${slow.map((s) => `${s.n} (${s.elapsedMs}ms)`).join(', ')}`);
    }
    const avgMs = results.reduce((sum, r) => sum + r.elapsedMs, 0) / results.length;
    const maxMs = Math.max(...results.map((r) => r.elapsedMs));
    console.info(`[endless.test] 100-level timing: avg=${avgMs.toFixed(2)}ms max=${maxMs}ms`);
    // AC#5's exact wording is "1레벨당 생성 + 그리디 1회 <= 300ms" — read as
    // a per-level average budget (matching how the curated pipeline and
    // pilot.ts both reason about per-level cost), asserted here on both the
    // mean (the actual AC#5 number) and generously on the max (catches a
    // single pathological outlier the mean could hide).
    expect(avgMs).toBeLessThanOrEqual(300);
    expect(maxMs).toBeLessThanOrEqual(300 * 5);
  });
});

describe('endless.generateEndlessLevel: determinism', () => {
  it('the same level number generated twice is deep-equal', () => {
    for (const n of [51, 75, 100, 150]) {
      const a = generateEndlessLevel(n);
      const b = generateEndlessLevel(n);
      expect(a).toEqual(b);
    }
  });

  it('different level numbers produce different vehicle layouts', () => {
    const a = generateEndlessLevel(51);
    const b = generateEndlessLevel(52);
    expect(a.vehicles).not.toEqual(b.vehicles);
  });
});

describe('endless.generateEndlessLevel: generation input contract (AC#5)', () => {
  it('never takes unlockedSlots as an input — TypeScript enforces this at the call site (no such parameter exists)', () => {
    // generateEndlessLevel's signature is (n: number) => CuratedLevelRecord
    // — there is no unlockedSlots parameter to pass, which IS the contract
    // (AC#5: "생성 입력에 unlockedSlots 없음(검증은 항상 4)"). This test
    // exists as an explicit, greppable record of that contract rather than
    // leaving it implicit in the type signature alone.
    expect(generateEndlessLevel.length).toBe(1);
  });

  it('always verifies against exactly VERIFY_SLOTS (4), regardless of what a caller might later play with', () => {
    const level = generateEndlessLevel(60);
    // If generation had (incorrectly) targeted a slot count other than
    // VERIFY_SLOTS, replaying against VERIFY_SLOTS specifically could fail
    // even though the level "is" winnable at some other slot count —
    // rules.ts's monotonicity argument makes 4 the safe floor to check.
    const sim = new Sim(level, { seed: level.seed, unlockedSlots: VERIFY_SLOTS });
    for (const vehicleId of level.taps) {
      expect(sim.tap(vehicleId)).toBe('exited');
      sim.settle();
    }
    expect(sim.status).toBe('won');
  });
});

describe('endless.generateEndlessLevel: ramp stays clamped at B5\'s own ceiling', () => {
  it('vehicle count and colors never exceed B5\'s upper bound, even far into endless mode', () => {
    const far = generateEndlessLevel(LAST_CURATED_LEVEL + 5000);
    expect(far.vehicles.length).toBeLessThanOrEqual(43);
    const colors = new Set(far.vehicles.map((v) => v.color)).size;
    expect(colors).toBeLessThanOrEqual(8);
  });
});

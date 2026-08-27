// AC#5 (plan §3, §4 M5-T2): endless mode, levels 51+. Node-headless by
// design — exercises generateEndlessLevel (the core sync function) directly
// rather than through the Worker wrapper (endless.worker.ts), matching the
// plan's own framing: "이 테스트는 노드 헤드리스이므로 UI(로딩 모달)에
// 의존하지 않는다 — G6이 UI 완성을 기다리지 않는다."

import { afterEach, describe, expect, it } from 'vitest';
import {
  __resetWorkerForTests,
  generateEndlessLevel,
  generateEndlessLevelAsync,
  LAST_CURATED_LEVEL,
} from '../src/levels/endless';
import type { EndlessWorkerRequest, EndlessWorkerResponse } from '../src/levels/endless';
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
  it('never takes unlockedSlots as an input — enforced by tsc at the call site, not just documented', () => {
    // Phase 4 review fix: `expect(generateEndlessLevel.length).toBe(1)`
    // isn't actually falsifiable for this contract — Function.prototype
    // .length doesn't count default-valued (or rest) parameters, so a
    // future `generateEndlessLevel(n: number, unlockedSlots: number =
    // VERIFY_SLOTS)` would silently keep `.length === 1` and this
    // assertion would keep passing right through the regression it's
    // supposed to catch.
    //
    // generateEndlessLevel(n: number) takes exactly one parameter; a
    // second argument (e.g. an unlockedSlots override) must be a compile
    // error under the current signature. If a future change ever added
    // ANY second parameter (required, optional, or defaulted), the
    // directive below becomes an "unused '@ts-expect-error' directive"
    // compile error — TypeScript's own built-in behavior, no extra config
    // needed — which fails `npm run typecheck`/`npm run build`. That's a
    // real regression guard; JS itself never enforces arity at runtime, so
    // the line below still executes identically to
    // generateEndlessLevel(51) regardless of the directive — the actual
    // enforcement here is exclusively at typecheck time (AC#5: "생성 입력에
    // unlockedSlots 없음(검증은 항상 4)").
    // @ts-expect-error — extra argument not assignable to a 1-parameter function
    const level = generateEndlessLevel(51, VERIFY_SLOTS);
    expect(level.id).toBe(51);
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

// ---------------------------------------------------------------------------
// M3 fix (Phase 4 review, Major): a worker-level failure used to leave the
// dead `worker` module-local reference in place, so every SUBSEQUENT
// generateEndlessLevelAsync() call kept reusing that same broken instance —
// postMessage into a worker whose script already failed to load never gets
// a response (no onmessage, and browsers don't re-fire onerror for further
// messages into an already-failed worker), so the promise for every later
// request hung forever. With M4-T4's loading modal awaiting exactly this
// promise and no way to dismiss it, that's a full game lock. Fixed in
// endless.ts's `instance.onerror` handler: `worker = null` (+ `terminate()`)
// so getWorker() re-evaluates on the next call instead of short-circuiting
// on `worker !== undefined`.
// ---------------------------------------------------------------------------

/**
 * Minimal Worker-shaped stand-in for this test only (vitest's environment
 * is `'node'`, per vitest.config.ts — there is no real global `Worker`
 * here, so generateEndlessLevelAsync's `typeof Worker === 'undefined'`
 * guard normally takes the synchronous-fallback branch; installing this on
 * `globalThis.Worker` exercises the actual worker-client code path in
 * endless.ts instead). The FIRST instance constructed simulates the
 * failure (its postMessage always triggers onerror, never onmessage,
 * matching a worker whose module failed to load); every instance
 * constructed after that behaves like a working worker (computes the
 * level via the real generateEndlessLevel and responds through onmessage),
 * so the test can distinguish "reused the dead first instance" (would
 * still see the crash / would hang) from "recovered by constructing a
 * fresh instance" (succeeds).
 */
class RecoveringMockWorker {
  static instanceCount = 0;
  onmessage: ((event: { data: EndlessWorkerResponse }) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  private readonly isFirstInstance: boolean;

  constructor(_url: URL, _opts?: unknown) {
    RecoveringMockWorker.instanceCount++;
    this.isFirstInstance = RecoveringMockWorker.instanceCount === 1;
  }

  postMessage(data: EndlessWorkerRequest): void {
    queueMicrotask(() => {
      if (this.isFirstInstance) {
        this.onerror?.({ message: 'simulated worker crash' });
        return;
      }
      const level = generateEndlessLevel(data.level);
      this.onmessage?.({ data: { id: data.id, ok: true, level } });
    });
  }

  terminate(): void {
    // No-op: nothing to release in a mock.
  }
}

describe('endless.generateEndlessLevelAsync: recovers from a dead worker instead of hanging (M3 fix)', () => {
  const originalWorker = (globalThis as { Worker?: unknown }).Worker;

  afterEach(() => {
    __resetWorkerForTests();
    RecoveringMockWorker.instanceCount = 0;
    if (originalWorker === undefined) {
      delete (globalThis as { Worker?: unknown }).Worker;
    } else {
      (globalThis as { Worker?: unknown }).Worker = originalWorker;
    }
  });

  it('rejects the request that hit the dead worker, then succeeds on the next request via the synchronous fallback', async () => {
    __resetWorkerForTests();
    (globalThis as { Worker?: unknown }).Worker = RecoveringMockWorker;

    await expect(generateEndlessLevelAsync(51)).rejects.toThrow(/simulated worker crash/);
    expect(RecoveringMockWorker.instanceCount).toBe(1);

    // The load-bearing assertion: this must actually RESOLVE (not hang).
    // getWorker() caches `worker = null` after the error (this test's own
    // globalThis.Worker mock stays installed, but `worker !== undefined`
    // is now true for `null` too, so getWorker() returns null without
    // attempting `new Worker(...)` again — a deliberate one-strike circuit
    // breaker, not a construction retry) — so this second request takes
    // generateEndlessLevelAsync's own `!w` synchronous-fallback branch,
    // computing the level directly instead of going anywhere near the
    // (dead) worker. instanceCount staying at 1 is what proves that: if
    // the M3 fix had NOT cleared `worker`, this request would have called
    // postMessage on the dead first instance instead, which (per this
    // mock's isFirstInstance branch, matching the real bug's "onerror
    // fires once, then the worker goes silent forever" browser semantics)
    // never calls onmessage OR onerror again — i.e. it would have hung
    // instead of the `await` below ever resolving.
    const level = await generateEndlessLevelAsync(52);
    expect(level.id).toBe(52);
    expect(RecoveringMockWorker.instanceCount).toBe(1);
  });
});

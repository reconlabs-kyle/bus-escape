// AC#1 + AC#4 automated headless checks (plan §4 M3-T5, §6.2 G4). Drives
// createApp({ renderer: nullRenderer, bridge: 'immediate', levels }) end to
// end with no WebGL context at all — this is what makes the 50-level
// curated-catalog replay and the CI gate both actually runnable.

import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { LevelData } from '../src/core/types';
import type { SimApi } from '../src/core/sim-api';
import { generateLevel } from '../src/core/generator';
import { TOTAL_SLOTS } from '../src/core/rules';
import { createApp, hasObservableEscape } from '../src/game/app';
import { createNullRenderer } from '../src/game/null-renderer';
import { smallGeneratorParams } from './fixtures';

const LEVELS_JSON_PATH = fileURLToPath(new URL('../src/levels/levels.json', import.meta.url));
const LEVELS_JSON_EXISTS = existsSync(LEVELS_JSON_PATH);

// eslint-disable-next-line no-console -- names which branch is exercised, per
// the project's "동적 스킵 사유 로깅" convention (test.skip is banned).
console.info(
  `[app.headless.test] src/levels/levels.json ${LEVELS_JSON_EXISTS ? 'found' : 'not found'} — ` +
    `exercising the ${LEVELS_JSON_EXISTS ? "'present'" : "'absent'"} branch via describe.runIf.`,
);

// 4 same-color(1) cars, each immediately tappable, 4 free slots — parking
// all 4 leaves every active slot full of color 1 while the queue is entirely
// color 0 (rule 7's stuck condition). Same construction as
// test/sim.deadlock.test.ts's deadlockLevel(), inlined here so this file
// doesn't reach across test files.
function deadlockLevel(id: number): LevelData {
  return {
    id,
    grid: { w: 4, h: 2 },
    vehicles: [
      { id: 1, kind: 'car', color: 1, dir: 'N', anchor: [0, 1] },
      { id: 2, kind: 'car', color: 1, dir: 'N', anchor: [1, 1] },
      { id: 3, kind: 'car', color: 1, dir: 'N', anchor: [2, 1] },
      { id: 4, kind: 'car', color: 1, dir: 'N', anchor: [3, 1] },
    ],
    queue: [0, 0, 0, 0],
    freeSlots: 4,
    difficulty: 1,
  };
}

/**
 * Same as deadlockLevel(), plus one extra same-kind ('car') vehicle (id 5)
 * whose color (0) matches what the queue needs, left UNTAPPED in the lot —
 * callers must only tap ids 1..4 to preserve that. EA-3 (Wave 4 round-3
 * verification, src/core/sim.ts commit 9a3bb11) redefined remix as a
 * capacity-matched color SWAP between an empty parked vehicle and a
 * same-kind LOT vehicle; deadlockLevel() alone leaves the lot fully empty
 * once all 4 are tapped, which gives remix no swap partner
 * (canApplyBooster('remix') === false) — this fixture is for tests that
 * specifically need remix to stay structurally usable while stuck.
 */
function deadlockLevelWithSwapTarget(id: number): LevelData {
  const level = deadlockLevel(id);
  return {
    ...level,
    grid: { w: 5, h: 2 },
    vehicles: [...level.vehicles, { id: 5, kind: 'car', color: 0, dir: 'N', anchor: [4, 1] }],
  };
}

describe('M3-T5 app.headless — generated-level e2e (tap -> park -> board -> depart -> win)', () => {
  it('replays a generated level\'s winning tap sequence to a win, driving visuals through the renderer', () => {
    const generated = generateLevel(smallGeneratorParams({ id: 301, seed: 301 }));
    if (!generated) throw new Error('app.headless.test: failed to generate level seed=301');
    const { level, taps } = generated;

    const renderer = createNullRenderer();
    const app = createApp({ renderer, bridge: 'immediate', levels: [level] });
    app.loadLevel(level.id);
    expect(app.status).toBe('playing');
    expect(renderer.calls.some((c) => c.method === 'loadLevel')).toBe(true);

    // D1 regression coverage: no manual .settle() call here — app.sim.tap()
    // must auto-settle on its own (wrapSimWithEconomy's proxy) for this to
    // ever reach 'won', exactly like the real game path (main.ts ->
    // input.ts -> sim.tap()) does. A manual settle() call here would mask
    // a regression of the D1 fix rather than prove it's still in place.
    for (const vehicleId of taps) {
      const result = app.sim.tap(vehicleId);
      expect(result).toBe('exited');
    }

    expect(app.sim.status).toBe('won');
    expect(app.status).toBe('won');
    expect(renderer.calls.some((c) => c.method === 'setVehicleParked' && c.parked === true)).toBe(true);
    expect(renderer.calls.some((c) => c.method === 'playEffect' && c.kind === 'confetti')).toBe(true);
  });

  it('restart() resets sim to the initial state and app.status back to playing', () => {
    const generated = generateLevel(smallGeneratorParams({ id: 302, seed: 302 }));
    if (!generated) throw new Error('app.headless.test: failed to generate level seed=302');
    const { level, taps } = generated;

    const renderer = createNullRenderer();
    const app = createApp({ renderer, bridge: 'immediate', levels: [level] });
    app.loadLevel(level.id);

    for (const vehicleId of taps) app.sim.tap(vehicleId); // D1: tap() alone auto-settles
    expect(app.status).toBe('won');

    app.restart();
    expect(app.status).toBe('playing');
    expect(app.sim.status).toBe('playing');
    expect(app.sim.snapshot().remaining).toBe(level.queue.length);
  });
});

describe('M3-T5 app.headless — deadlock -> stuck -> lost determination', () => {
  it('a real stuck state does NOT become lost (remix stays structurally available even when sort cannot help)', () => {
    const level = deadlockLevelWithSwapTarget(303);
    const renderer = createNullRenderer();
    const app = createApp({ renderer, bridge: 'immediate', levels: [level] });
    app.loadLevel(level.id);

    for (let id = 1; id <= 4; id++) expect(app.sim.tap(id)).toBe('exited'); // id 5 (swap target) stays untapped
    expect(app.sim.status).toBe('stuck');
    expect(app.status).toBe('stuck');
    // sim.ts's canApplyBooster('sort') is only true when some queue entry's
    // color matches a currently-parked vehicle (hasSortableMatch) — this
    // fixture's PARKED vehicles (ids 1-4) are color 1 while the queue is
    // entirely color 0, so sort is correctly inapplicable here (Lane A
    // semantics fix — sort must never be a no-op "true"). Vehicle 5's color
    // 0 doesn't help sort either — it's still in the lot, not parked.
    expect(app.sim.canApplyBooster('sort')).toBe(false);
    // remix stays available (EA-3: a capacity-matched color swap between an
    // empty parked vehicle and the same-kind swap-target lot vehicle), which
    // is exactly why hasObservableEscape — and therefore app.status — does
    // not degrade to 'lost' even though sort alone can't help.
    expect(app.sim.canApplyBooster('remix')).toBe(true);
  });

  it('applying a booster from a stuck state carries app.status forward (부스터 경유 흐름) — through to won here, since D1\'s auto-settle drains this fixture\'s whole queue in one pass', () => {
    const level = deadlockLevelWithSwapTarget(304);
    const renderer = createNullRenderer();
    const app = createApp({ renderer, bridge: 'immediate', levels: [level] });
    app.loadLevel(level.id);

    for (let id = 1; id <= 4; id++) app.sim.tap(id); // id 5 (swap target) stays untapped
    expect(app.status).toBe('stuck');

    const applied = app.sim.applyBooster('remix', undefined, { policies: 'greedyFirst', maxSolves: 30, maxMs: 100000 });
    expect(applied).toBe(true);
    // D1 fix: app.sim.applyBooster (routed through wrapSimWithEconomy's
    // apply -> tryUseBooster) now calls settle() automatically on success,
    // matching the real game path (main.ts -> input.ts -> sim.tap()/
    // applyBooster() never called it before, so real play never boarded
    // anyone). EA-3's swap gives the recolored parked car exactly the
    // queue's own 4-entry length worth of capacity, so the drain reaches
    // 'won' directly rather than pausing at 'playing'.
    expect(app.sim.status).toBe('won');
    expect(app.status).toBe('won');
  });

  it('restart() also recovers app.status from stuck back to playing', () => {
    const level = deadlockLevel(305);
    const renderer = createNullRenderer();
    const app = createApp({ renderer, bridge: 'immediate', levels: [level] });
    app.loadLevel(level.id);

    for (let id = 1; id <= 4; id++) app.sim.tap(id);
    expect(app.status).toBe('stuck');

    app.restart();
    expect(app.status).toBe('playing');
    expect(app.sim.status).toBe('playing');
  });

  // hasObservableEscape is the pure decision function app.ts's lost
  // determination is built on. sim.ts's canApplyBooster('sort') is `true`
  // whenever the queue is non-empty (a precondition of 'stuck' itself, see
  // sim.ts's isDeadlocked()), which makes "all 3 canApplyBooster false"
  // structurally UNREACHABLE via a real Sim instance mid-game — so the
  // AND-condition itself is exercised directly here against a synthetic
  // SimApi, proving the exact conditional the plan specifies (AC#4: "(3종
  // canApplyBooster 전부 false) ∧ (... 잠금 슬롯 해제 모두 불가)"), decoupled
  // from whether today's sim.ts implementation can ever produce that input.
  describe('hasObservableEscape — exact AND-condition unit coverage', () => {
    function fakeSim(overrides: {
      sort?: boolean;
      remix?: boolean;
      remove?: boolean;
      unlockedSlots?: number;
    }): SimApi {
      const { sort = false, remix = false, remove = false, unlockedSlots = TOTAL_SLOTS } = overrides;
      return {
        status: 'stuck',
        snapshot: () =>
          ({
            vehicles: [],
            slots: [],
            queue: [0],
            passengers: [],
            remaining: 1,
            status: 'stuck',
            unlockedSlots,
            rngCursor: 0,
          }) as ReturnType<SimApi['snapshot']>,
        tap: () => 'rejected',
        step: () => false,
        settle: () => {},
        setUnlockedSlots: () => {},
        canApplyBooster: (kind) => (kind === 'sort' ? sort : kind === 'remix' ? remix : remove),
        getRemoveTargets: () => [],
        applyBooster: () => false,
        restart: () => {},
      };
    }

    it('returns false (no escape -> lost) only when all 3 boosters are inapplicable AND every slot is unlocked', () => {
      expect(hasObservableEscape(fakeSim({ sort: false, remix: false, remove: false, unlockedSlots: TOTAL_SLOTS }))).toBe(false);
    });

    it('returns true when any single booster remains applicable, regardless of slot state', () => {
      expect(hasObservableEscape(fakeSim({ sort: true, remix: false, remove: false, unlockedSlots: TOTAL_SLOTS }))).toBe(true);
      expect(hasObservableEscape(fakeSim({ sort: false, remix: true, remove: false, unlockedSlots: TOTAL_SLOTS }))).toBe(true);
      expect(hasObservableEscape(fakeSim({ sort: false, remix: false, remove: true, unlockedSlots: TOTAL_SLOTS }))).toBe(true);
    });

    it('returns true when all boosters are inapplicable but a locked slot remains', () => {
      expect(hasObservableEscape(fakeSim({ sort: false, remix: false, remove: false, unlockedSlots: TOTAL_SLOTS - 1 }))).toBe(true);
    });
  });

  it('unlocking every slot on a fully-parked deadlock level escapes stuck via R9 (no full active slot remains), independent of any booster', () => {
    // deadlockLevel has exactly 4 vehicles, all already parked after the 4
    // taps below — unlocking the 3 remaining locked slots leaves 3 EMPTY
    // active slots (no more lot vehicles exist to fill them), so
    // isDeadlocked()'s "every active slot occupied" precondition stops
    // holding and reevaluateEscape() clears stuck on its own. This
    // documents that reaching a genuine AppStatus 'lost' end-to-end would
    // additionally require a level shape where slots stay fully occupied
    // even at TOTAL_SLOTS — the isolated hasObservableEscape unit coverage
    // above proves app.ts's own decision logic handles that combination
    // correctly regardless of whether today's fixtures happen to construct
    // one.
    const level = deadlockLevel(306);
    const renderer = createNullRenderer();
    const app = createApp({ renderer, bridge: 'immediate', levels: [level] });
    app.loadLevel(level.id);
    for (let id = 1; id <= 4; id++) app.sim.tap(id);
    expect(app.status).toBe('stuck');

    app.sim.setUnlockedSlots(TOTAL_SLOTS);
    expect(app.status).toBe('playing');
    expect(app.status).not.toBe('lost');
  });

  it('a status read from WITHIN a sim-event listener during a deferred mutation does not bypass withStatusRefreshDeferred and mis-latch lost (R9 latch race, final polish)', () => {
    // Regression for the getter-level escape hatch: withStatusRefreshDeferred
    // suppresses bindSim's onEvent-triggered refreshStatus() for the
    // duration of tap()/applyBooster()/setUnlockedSlots()'s settle()
    // cascade, but the public `get status()` getter used to call
    // refreshStatus() unconditionally — so a perfectly ordinary consumer
    // (an onSimEvent listener that reads app.status, e.g. for logging or a
    // UI update) reached straight past the suppression and forced the
    // exact premature/stale 'stuck'-with-slots-already-maxed read the
    // deferral exists to prevent, permanently latching 'lost' instead of
    // the correct 'playing'.
    const level = deadlockLevel(307);
    const renderer = createNullRenderer();
    const app = createApp({ renderer, bridge: 'immediate', levels: [level] });
    app.loadLevel(level.id);
    app.onSimEvent(() => {
      void app.status; // an ordinary consumer, reading mid-mutation
    });

    for (let id = 1; id <= 4; id++) app.sim.tap(id);
    expect(app.status).toBe('stuck');

    app.sim.setUnlockedSlots(TOTAL_SLOTS);
    expect(app.status).toBe('playing');
    expect(app.status).not.toBe('lost');
  });
});

describe.runIf(LEVELS_JSON_EXISTS)('M3-T5 app.headless — L1..L50 curated catalog sequential replay (AC#1)', () => {
  it('loads every curated level in order and replays its stored taps to a win', async () => {
    const { getLevel } = await import('../src/levels/node-loader');
    const levels = Array.from({ length: 50 }, (_, i) => getLevel(i + 1));
    const renderer = createNullRenderer();
    const app = createApp({ renderer, bridge: 'immediate', levels });

    // D1 regression coverage (Critical, Wave 4 verification round): no
    // manual .settle() call anywhere in this loop — the real game path
    // (main.ts -> game/input.ts -> sim.tap()) never called step()/settle()
    // on its own, so real play never boarded a single passenger despite
    // every headless test up to this point calling app.sim.settle()
    // manually right after tap(), which is exactly what let the defect
    // ship unnoticed. app.sim.tap() must auto-settle by itself
    // (app.ts's wrapSimWithEconomy proxy) for all 50 curated levels to
    // reach 'won' here — this is the single most direct assertion that the
    // fix actually matches the real game's call pattern.
    let saveLevel = 1;
    for (const level of levels) {
      app.loadLevel(level.id);
      expect(app.status).toBe('playing');
      for (const vehicleId of level.taps) {
        expect(app.sim.tap(vehicleId)).toBe('exited');
      }
      expect(app.sim.status).toBe('won');
      expect(app.status).toBe('won');
      saveLevel++;
      app.nextLevel();
    }
    expect(saveLevel).toBe(51); // one +1 per level cleared, L1..L50
  });
});

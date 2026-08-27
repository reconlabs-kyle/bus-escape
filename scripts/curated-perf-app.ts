// Browser-only bootstrap for scripts/perf-headless.ts's curated-level
// measurement pass (plan §4 M6-T1: perf:headless re-measured against a
// real curated B5 level's actual scene, not just src/render/spike.ts's
// synthetic worst-case). Boots the SAME production stack src/main.ts
// uses — createSceneRenderer + createApp + the committed curated level
// catalog — restricted to a single level selected via `?level=N`, and
// replays that level's own stored winning tap sequence on a loop so the
// measurement window captures actual sustained gameplay animation load
// (cars exiting, parking, passengers boarding, full departures) rather
// than a single idle frame.
//
// The tap+settle replay loop below is exactly
// test/app.headless.test.ts's established pattern ("loads every curated
// level in order and replays its stored taps to a win": `app.sim.tap(id)`
// then `app.sim.settle()` per id) — reused verbatim rather than
// reimplemented, just driven under the real `'animated'` bridge instead of
// that test's `'immediate'` one, so every event actually animates here.
//
// Deliberately does NOT mount the DOM UI shell (hud/boosters/modals) —
// this measures render/animation cost only, matching spike.ts's scope
// (no UI overlay there either).
//
// No access to the underlying THREE.WebGLRenderer.info here —
// src/game/sceneBinder.ts's RendererPort abstraction does not expose it,
// and this pass intentionally does not touch src/render or src/game to go
// get it (out of scope for this wave). So this reports frame-time
// distribution + detected GPU/SwiftShader backend only; draw-call/
// triangle/geometry budgets stay covered by test/render.budget.test.ts +
// spike.ts's measurement (G3's hard gate, already passed against a scene
// that structurally bounds every real curated level — see this script's
// npm run perf:headless caller for the full rationale).

import { createSceneRenderer } from '../src/game/sceneBinder';
import { createApp } from '../src/game/app';
import { levelCatalog } from '../src/levels/index';
import { FrameTimeRingBuffer } from '../src/render/perf';

export interface CuratedPerfSnapshot {
  timestamp: string;
  levelId: number;
  vehicleCount: number;
  colorCount: number;
  backend: string;
  count: number;
  medianMs: number;
  p95Ms: number;
  longFrameRatio: number;
}

declare global {
  interface Window {
    __busEscapeCuratedPerf?: {
      getSnapshot: () => CuratedPerfSnapshot;
      frameCount: () => number;
    };
  }
}

function detectBackend(canvas: HTMLCanvasElement): string {
  const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
  if (!gl) return 'unknown';
  const dbgExt = gl.getExtension('WEBGL_debug_renderer_info');
  if (dbgExt) return String(gl.getParameter(dbgExt.UNMASKED_RENDERER_WEBGL));
  return String(gl.getParameter(gl.RENDERER));
}

function main(): void {
  const canvas = document.querySelector<HTMLCanvasElement>('#scene-canvas');
  const appRoot = document.querySelector<HTMLDivElement>('#app');
  if (!canvas || !appRoot) {
    throw new Error('curated-perf-app: expected #app and #scene-canvas in curated-perf.html');
  }

  const params = new URLSearchParams(window.location.search);
  const levelId = Number(params.get('level') ?? '48');
  const level = levelCatalog.getLevel(levelId);

  const renderer = createSceneRenderer(canvas);
  const app = createApp({ renderer, bridge: 'animated', levels: [level] });
  const backend = detectBackend(canvas);
  const frames = new FrameTimeRingBuffer(4000);

  // Paced, not a tight synchronous loop. This is a courtesy pacing, NOT a
  // workaround for a GSAP/bridge defect (an earlier version of this file's
  // comment here misdiagnosed one — see the corrected note on the
  // onStatusChange listener below, and reports/acceptance.md §4, for the
  // real root cause: this harness's own reentrancy, not src/game/bridge.ts
  // or src/game/anim.ts, which were confirmed correct as written by the
  // Wave 4 verification round). 60ms/tap keeps the replay visually close
  // to a fast human tap rate for a realistic-looking measurement window;
  // firing all ~40 taps in one synchronous burst would still be fine at
  // the Sim/bridge level on its own (each vehicle gets its own
  // resource-scoped track), just less representative of real play.
  const TAP_INTERVAL_MS = 60;

  function replayToWin(): void {
    let i = 0;
    const tapNext = (): void => {
      if (i >= level.taps.length) return;
      app.sim.tap(level.taps[i]!);
      app.sim.settle();
      i++;
      setTimeout(tapNext, TAP_INTERVAL_MS);
    };
    tapNext();
  }

  // Keep the scene continuously busy for the whole measurement window:
  // every win restarts and replays again (real production restart(), not
  // a scene rebuild) rather than settling into an idle post-win frame
  // partway through.
  //
  // Deferred via setTimeout(...,0) — REQUIRED, not stylistic — per
  // renderer-port.ts's AppApi.onStatusChange REENTRANCY CONTRACT
  // (src/game/renderer-port.ts:175-190): this callback fires synchronously
  // nested inside Sim's own emit() call stack (tap()/settle() ->
  // onEvent -> refreshStatus() -> this listener, still all on the stack).
  // Calling app.restart() directly from in here reenters that in-progress
  // mutation — bridge.clear() kills timelines and bumps epoch mid-emit
  // while the OLD tap()/settle() call further up the stack is still
  // iterating — which is what actually produced the GSAP `RangeError` this
  // harness hit while it called restart() synchronously here (an earlier
  // version of this file's comment on the pacing above misattributed that
  // crash to bridge.ts/anim.ts; Wave 4's verification round traced it to
  // this reentrancy instead, and bridge.ts/anim.ts needed no change).
  app.onStatusChange((status) => {
    if (status === 'won') {
      setTimeout(() => {
        app.restart();
        replayToWin();
      }, 0);
    }
  });

  renderer.mount(appRoot);
  app.loadLevel(level.id);
  replayToWin();

  let last = performance.now();
  function loop(now: number): void {
    frames.push(now - last);
    last = now;
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);

  window.__busEscapeCuratedPerf = {
    getSnapshot: () => ({
      timestamp: new Date().toISOString(),
      levelId: level.id,
      vehicleCount: level.vehicles.length,
      colorCount: new Set(level.vehicles.map((v) => v.color)).size,
      backend,
      ...frames.snapshot(),
    }),
    frameCount: () => frames.size,
  };
}

main();

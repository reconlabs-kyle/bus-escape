// Boot entry point (plan §4 M3-T5). Wires the real (three.js-backed)
// RendererPort into the game orchestrator. Per the W1-T1 contract
// (src/game/renderer-port.ts), this file always injects bridge: 'animated'
// — the other BridgeMode values ('fastForward', 'immediate') exist only for
// headless tests and gates.
//
// Level supply: reads src/levels/levels.json directly + validates with
// src/levels/schema.ts's isCuratedLevelRecord, both genuinely browser-safe
// (no node builtins) — DELIBERATELY NOT src/levels/index.ts's `levelCatalog`
// despite that being the interface this file was told to depend on
// (levelCatalog is real and correct at the type level, and IS what a fixed
// version of that module should expose). `vite build` currently fails hard
// on it: index.ts imports `node:fs`/`node:url` unconditionally at module top
// level for its OTHER (node-only) loading path, and Vite's browser
// externalization shim doesn't export `fileURLToPath` from the stub it
// substitutes for `node:url` — "fileURLToPath is not exported by
// __vite-browser-external" — which fails the whole bundle the instant
// anything (even a dynamic import, since ES module bytecode is bound
// eagerly regardless of static/dynamic call site) reaches that module. This
// is a real defect in a file outside this lane's scope (src/levels/**) —
// flagged to the team, not fixed here. Falls back to a single
// freshly-generated L1-band level if the JSON is missing/invalid so the app
// still boots rather than showing a blank screen. Wrapped in an async IIFE
// rather than top-level await — vite.config.ts's build.target 'es2020'
// predates that syntax.

import { injectLayoutVars } from './render/layout';
import { createSceneRenderer } from './game/sceneBinder';
import { createApp } from './game/app';
import { generateLevel } from './core/generator';
import { isCuratedLevelRecord } from './levels/schema';
import type { LevelData } from './core/types';

const canvas = document.querySelector<HTMLCanvasElement>('#scene-canvas');
const uiRoot = document.querySelector<HTMLDivElement>('#ui-root');
const appRoot = document.querySelector<HTMLDivElement>('#app');

if (!canvas || !uiRoot || !appRoot) {
  throw new Error('bus-escape: expected #app, #scene-canvas, and #ui-root in index.html');
}

injectLayoutVars(appRoot);

/** L1-band-ish generator params for the boot fallback — deliberately small
 * and reliable rather than difficulty-band-accurate (difficulty.ts's real
 * bands are M1-T5/M5-T1's concern); this only exists so the app can boot
 * and be played if the curated catalog is ever missing/corrupt. */
function generateFallbackLevel(): LevelData {
  const generated = generateLevel({
    id: 1,
    seed: 1,
    w: 8,
    h: 8,
    colors: 3,
    vehicleCount: 10,
    kindMix: { car: 0.4, shortBus: 0.4, longBus: 0.2 },
    densityMax: 0.6,
    targetFreeRatio: 0.5,
    shuffleStrength: 'weak',
    freeSlots: 4,
  });
  if (!generated) {
    throw new Error('bus-escape: boot fallback level generation failed — cannot start without at least one level');
  }
  return generated.level;
}

async function loadLevels(): Promise<LevelData[]> {
  try {
    const { default: rawLevelsJson } = await import('./levels/levels.json');
    if (Array.isArray(rawLevelsJson)) {
      // Cast to unknown[] first — the JSON module's structurally-inferred
      // element type (a big union of per-entry shapes) doesn't satisfy
      // filter's `S extends T` type-guard overload directly; `unknown`
      // trivially does, and isCuratedLevelRecord is the actual runtime
      // check doing the real narrowing work anyway.
      const valid = (rawLevelsJson as unknown[]).filter(isCuratedLevelRecord);
      if (valid.length > 0) return valid;
    }
  } catch (err) {
    console.error('[bus-escape] curated level catalog unavailable, falling back to a generated level', err);
  }
  return [generateFallbackLevel()];
}

async function boot(): Promise<void> {
  const levels = await loadLevels();
  const renderer = createSceneRenderer(canvas!);
  const app = createApp({ renderer, bridge: 'animated', levels });

  renderer.mount(appRoot!);
  app.loadLevel(levels[0]!.id);

  console.info(`[bus-escape] booted with ${levels.length} level(s), starting at id ${levels[0]!.id}.`);
}

void boot();

// Boot entry point (plan §4 M3-T5, final assembly Wave 4 M4). Wires the
// real (three.js-backed) RendererPort into the game orchestrator alongside
// the full economy + UI stack: HUD, booster bar, locked-slot strip, and
// meta modals. Per the W1-T1 contract (src/game/renderer-port.ts), this
// file always injects bridge: 'animated' — the other BridgeMode values
// ('fastForward', 'immediate') exist only for headless tests and gates.
//
// Level supply: src/levels/index.ts's `levelCatalog` (a static
// `import rawLevelsJson from './levels.json'`, resolved by Vite) — the
// genuinely browser-safe loader Lane E split out of what used to be one
// file with an unconditional top-level `node:fs` import (that landmine is
// what forced an earlier version of this file to route around index.ts
// entirely with its own duplicate JSON import; that workaround is gone now
// that the split has landed).

import './ui/styles.css';
import { injectLayoutVars } from './render/layout';
import { createSceneRenderer } from './game/sceneBinder';
import { createApp } from './game/app';
import { generateLevel } from './core/generator';
import { levelCatalog } from './levels/index';
import { generateEndlessLevelAsync } from './levels/endless';
import { mountShell } from './ui/shell';
import { createSaveStore } from './ui/save';
import { createHud } from './ui/hud';
import { createBoosters } from './ui/boosters';
import { createSlots } from './ui/slots';
import { createModals } from './ui/modals';
import { isDebugRequested, mountDebugOverlay } from './ui/debug-overlay';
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
 * and be played in the (now purely defensive — levels.json is committed
 * real data as of M5-T1) case that the curated catalog comes back empty. */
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

function loadLevels(): LevelData[] {
  try {
    const count = levelCatalog.levelCount();
    if (count > 0) return Array.from({ length: count }, (_, i) => levelCatalog.getLevel(i + 1));
  } catch (err) {
    console.error('[bus-escape] curated level catalog unavailable, falling back to a generated level', err);
  }
  return [generateFallbackLevel()];
}

function boot(): void {
  const levels = loadLevels();
  const renderer = createSceneRenderer(canvas!);
  const store = createSaveStore(localStorage);
  const app = createApp({ renderer, bridge: 'animated', levels, economy: { store } });

  renderer.mount(appRoot!);
  const shell = mountShell(uiRoot!);

  // Resume from the saved level when it's a known curated id; otherwise
  // (fresh install, or a corrupted/out-of-range save) start at the first
  // level in the catalog. Endless-mode resume (a saved level > 50 from a
  // previous session) is intentionally NOT reconstructed here — regenerating
  // an arbitrarily deep endless level on every boot is unbounded work with
  // no verification guarantee at that specific number, so a returning
  // player past L50 restarts the endless run rather than the whole game
  // (their curated 1..50 progress and economy stay fully intact either way).
  const savedLevel = store.load().level;
  const startId = levels.some((l) => l.id === savedLevel) ? savedLevel : levels[0]!.id;
  app.loadLevel(startId);

  if (isDebugRequested()) {
    mountDebugOverlay(document.body, {
      canvas: canvas!,
      onSimEventText: (cb) => {
        app.onSimEvent((e) => cb(`${e.event.type} rem=${app.sim.snapshot().remaining}`));
      },
    });
  }

  // Highest level id this app currently knows about — starts at the
  // curated catalog's max and advances by exactly 1 each time an endless
  // level is generated+registered below, so modals.ts's isLastCuratedLevel
  // predicate stays correct for every subsequent endless win too, not just
  // the very first L50->L51 transition (see onEnterEndless below).
  let highestKnownLevelId = Math.max(...levels.map((l) => l.id));

  const modals = createModals({
    root: shell,
    app,
    isLastCuratedLevel: (id) => id === highestKnownLevelId,
    onEnterEndless: () => {
      const nextId = app.saveData.level + 1;
      modals.showEndlessLoading();
      generateEndlessLevelAsync(nextId)
        .then((level) => {
          highestKnownLevelId = level.id;
          modals.hideEndlessLoading();
          app.loadGeneratedLevel(level);
        })
        .catch((err: unknown) => {
          console.error(`[bus-escape] endless level ${nextId} generation failed`, err);
          modals.hideEndlessLoading();
        });
    },
  });

  createHud({ root: shell, app, onPause: () => modals.showSettings() });
  createBoosters({ root: shell, app });
  createSlots({ root: shell, app });

  window.addEventListener('resize', () => {
    renderer.resize(appRoot!.clientWidth, appRoot!.clientHeight);
  });

  console.info(`[bus-escape] booted with ${levels.length} curated level(s), starting at id ${startId}.`);
}

boot();

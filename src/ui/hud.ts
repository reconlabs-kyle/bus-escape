// HUD live bindings (plan §4 M4-T2). Wires src/ui/shell.ts's static DOM
// skeleton (built ahead of time by mountShell()/buildShell(), consumed here
// via its documented `data-role` hooks) to a live `AppApi` instance: the
// coin badge (no ⊕ purchase button — spec §1.4's "코인 ⊕ 버튼" decision is
// REMOVE, not decorate, since there is no real IAP), the "레벨 N" label,
// the pause button, and the "N명 남음" remaining-passenger signage.
//
// Deliberately does NOT touch the queue-strip/slot-strip/booster-bar zones
// — those are ui/slots.ts's and ui/boosters.ts's territory (M4-T3); this
// file only owns the facade-hud and queue-plaza signage elements described
// in the plan's M4-T2 scope. The 3D scene (game/sceneBinder.ts) owns the
// actual animated queue pipeline visualization via
// `RendererPort.setQueueDisplay` — the DOM `queue-strip` zone shell.ts
// builds stays an empty passthrough here, not a competing implementation.
//
// Requires `app.loadLevel(id)` to already have been called once before
// `createHud` runs (same precondition as `AppApi.sim`'s own getter) — the
// initial `renderRemaining()` reads `app.sim.snapshot()`.

import type { AppApi } from '../game/renderer-port';
import type { SaveData } from '../core/types';

export interface HudOptions {
  root: HTMLElement;
  app: AppApi;
  /** Called when the pause button is tapped. Kept decoupled from
   * ui/modals.ts (M4-T4, a parallel task per the plan) — main.ts wires this
   * to the settings modal. */
  onPause?: () => void;
}

export interface HudController {
  dispose(): void;
}

function requireEl<T extends HTMLElement>(root: HTMLElement, role: string): T {
  const el = root.querySelector<T>(`[data-role="${role}"]`);
  if (!el) throw new Error(`hud: expected an element with data-role="${role}" under the mounted shell`);
  return el;
}

export function createHud(opts: HudOptions): HudController {
  const { root, app, onPause } = opts;

  const coinCount = requireEl<HTMLElement>(root, 'coin-count');
  const levelLabel = requireEl<HTMLElement>(root, 'level-label');
  const pauseButton = requireEl<HTMLButtonElement>(root, 'pause-button');
  const signage = requireEl<HTMLElement>(root, 'remaining-signage');

  function renderSaveData(data: SaveData): void {
    coinCount.textContent = String(data.coins);
    levelLabel.textContent = `레벨 ${data.level}`;
  }

  /** Reads directly from `sim.snapshot().remaining` rather than tracking a
   * running count locally — the single source of truth stays the sim, so
   * this can never drift regardless of which event triggered the call
   * (passengerBoarded, a booster's queueChanged, a level/restart resync). */
  function renderRemaining(): void {
    signage.textContent = `${app.sim.snapshot().remaining}명 남음`;
  }

  renderSaveData(app.saveData);
  renderRemaining();

  const unsubscribeSaveData = app.onSaveDataChange(renderSaveData);
  // Synchronous with the sim's own state change (plan M4-T2 completion
  // condition), independent of however long the bridge's animation for
  // that same event takes to visually settle.
  const unsubscribeSimEvent = app.onSimEvent(renderRemaining);
  // Covers loadLevel()/restart() specifically — neither necessarily emits a
  // SimEvent on its own (a freshly constructed/reset Sim stays silent until
  // the first tap/step), so onSimEvent alone would leave this signage
  // showing the previous level's count until the player's first action.
  const unsubscribeLevelChange = app.onLevelChange(renderRemaining);

  function handlePause(): void {
    onPause?.();
  }
  pauseButton.addEventListener('click', handlePause);

  return {
    dispose(): void {
      unsubscribeSaveData();
      unsubscribeSimEvent();
      unsubscribeLevelChange();
      pauseButton.removeEventListener('click', handlePause);
    },
  };
}

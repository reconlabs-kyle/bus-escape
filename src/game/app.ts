// Game orchestrator (plan §4 M3-T5). createApp({renderer, bridge, levels})
// owns level loading/restart/advance and the 'lost' determination — Sim
// itself never sets 'lost' (sim-api.ts's contract), so this is the one and
// only place that decision gets made. Deliberately imports NO renderer
// implementation and no 'three' — every visual effect flows through the
// injected RendererPort via the bridge (P1, asserted by
// test/purity.test.ts's "app.ts never imports three" check, AC#1's headless
// precondition).

import type { LevelData } from '../core/types';
import type { SimApi } from '../core/sim-api';
import { Sim } from '../core/sim';
import { TOTAL_SLOTS } from '../core/rules';
import { createBridge } from './bridge';
import { createInputController, type InputController } from './input';
import type { AppApi, AppStatus, CreateApp, CreateAppOptions } from './renderer-port';

/**
 * Whether `sim` (currently 'stuck') has any observable escape path left —
 * see renderer-port.ts's AppStatus doc comment for why this stands in for
 * "코인으로 부스터 구매·잠금 슬롯 해제 모두 불가" in the absence of an
 * economy channel on CreateAppOptions: a booster is "possibly still useful"
 * if canApplyBooster(kind) is true (regardless of whether the player can
 * currently afford a charge — that affordability lives entirely in
 * ui/economy.ts, which this function has no access to), and slot unlocking
 * is "possibly still useful" as long as any locked slot remains at all.
 * Only once EVERY one of those is exhausted — no booster would help even if
 * applied, and there is no locked slot left to unlock even with unlimited
 * coins — is the position a true dead end.
 */
export function hasObservableEscape(sim: SimApi): boolean {
  if (sim.canApplyBooster('sort') || sim.canApplyBooster('remix') || sim.canApplyBooster('remove')) return true;
  return sim.snapshot().unlockedSlots < TOTAL_SLOTS;
}

export const createApp: CreateApp = (opts: CreateAppOptions): AppApi => {
  const { renderer, bridge: bridgeMode, levels } = opts;
  const bridge = createBridge(renderer, bridgeMode);

  const byId = new Map<number, LevelData>(levels.map((level) => [level.id, level]));
  const sortedIds = [...byId.keys()].sort((a, b) => a - b);

  let currentLevel: LevelData | undefined;
  let sim: SimApi | undefined;
  let status: AppStatus = 'playing';
  // Sticky once true — see refreshStatus's doc comment for why a plain
  // event-driven push isn't enough on its own: sim.ts's reevaluateEscape()
  // silently flips 'stuck' back to 'playing' with NO accompanying SimEvent
  // when setUnlockedSlots()/a successful applyBooster() resolves it (there
  // is no 'playing' SimEvent in the events.ts union at all), and UI is
  // expected to call those directly on the exposed `sim` (AppApi's own doc
  // comment), bypassing anything app.ts could intercept. `lostLatched`
  // exists purely so 'lost', once declared, stays declared across a read
  // that would otherwise recompute a different answer; it does NOT stand in
  // for "no event fired" — see refreshStatus.
  let lostLatched = false;
  const statusListeners = new Set<(s: AppStatus) => void>();
  // Owned here (not by main.ts) because input.ts needs the `bridge`
  // instance for isBusy gating, and AppApi never exposes it directly —
  // createApp is the one place that already has renderer/sim/bridge all in
  // scope together. Recreated on every loadLevel() (its closure captures a
  // specific `sim` reference); restart() keeps the same Sim instance in
  // place, so it doesn't need recreating there.
  let inputController: InputController | undefined;

  function setStatus(next: AppStatus): void {
    if (status === next) return;
    status = next;
    for (const listener of statusListeners) listener(next);
  }

  /**
   * Recomputes `status` fresh from `sim.status`/hasObservableEscape and
   * notifies listeners if it changed. Called from the Sim onEvent hook
   * (best-effort proactive push) AND from the `status` getter itself (the
   * correctness guarantee) — event-driven alone would miss the silent
   * stuck->playing recovery described above, since nothing calls back into
   * app.ts when it happens; a getter that always recomputes can never be
   * stale, regardless of how the underlying sim state changed.
   */
  function refreshStatus(): void {
    if (!sim) return;
    if (lostLatched) {
      setStatus('lost');
      return;
    }
    if (sim.status === 'won') {
      setStatus('won');
      return;
    }
    if (sim.status === 'stuck') {
      if (!hasObservableEscape(sim)) {
        lostLatched = true;
        setStatus('lost');
      } else {
        setStatus('stuck');
      }
      return;
    }
    setStatus('playing');
  }

  function bindSim(level: LevelData): SimApi {
    return new Sim(level, {
      onEvent: (emission) => {
        bridge.handle(emission);
        refreshStatus();
      },
    });
  }

  function loadLevel(id: number): void {
    const level = byId.get(id);
    if (!level) throw new Error(`app: no level with id ${id} in the levels catalog this app was created with`);
    currentLevel = level;
    renderer.loadLevel(level);
    bridge.loadLevel(level);
    lostLatched = false;
    sim = bindSim(level);
    inputController?.dispose();
    inputController = createInputController({ renderer, sim, bridge });
    refreshStatus();
  }

  function restart(): void {
    if (!sim || !currentLevel) return;
    lostLatched = false;
    sim.restart();
    bridge.clear(sim.snapshot());
    refreshStatus();
  }

  function nextLevel(): void {
    if (!currentLevel) return;
    const index = sortedIds.indexOf(currentLevel.id);
    const nextId = index >= 0 && index + 1 < sortedIds.length ? sortedIds[index + 1] : undefined;
    if (nextId !== undefined) loadLevel(nextId);
  }

  return {
    loadLevel,
    restart,
    nextLevel,
    get sim(): SimApi {
      if (!sim) throw new Error('app: no level loaded yet — call loadLevel(id) first');
      return sim;
    },
    get status(): AppStatus {
      refreshStatus();
      return status;
    },
    onStatusChange(cb: (s: AppStatus) => void): () => void {
      statusListeners.add(cb);
      return () => statusListeners.delete(cb);
    },
    setRemoveTargetMode(active: boolean): void {
      inputController?.setRemoveTargetMode(active);
    },
    get removeTargetMode(): boolean {
      return inputController?.removeTargetMode ?? false;
    },
  };
};

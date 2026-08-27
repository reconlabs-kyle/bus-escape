// Pointer input (plan §4 M3-T3). Picks a vehicle via RendererPort's
// pickVehicleAt (the renderer owns Pointer Events/Raycaster/touch-action —
// this module stays three/DOM-canvas-free, see renderer-port.ts's
// onPointerDown/pickVehicleAt doc comments) and either taps it or, while in
// remove-booster targeting mode, applies the remove booster to it.
//
// Input gating is RESOURCE-scoped (bridge.isBusy(vehicleId)), never global —
// a vehicle mid-exit-animation blocks further taps on ITSELF only; every
// other vehicle stays tappable, which is what lets a player fire off
// consecutive taps on different vehicles without waiting (plan: "isBusy
// (vehicleId) 단위 차단(전역 차단 금지)").

import type { SimApi } from '../core/sim-api';
import type { Bridge } from './bridge';
import type { RendererPort } from './renderer-port';

export interface InputController {
  /** Toggles remove-booster target-picking mode. While active, the next
   * valid pick (a vehicle in sim.getRemoveTargets()) applies the remove
   * booster and the mode auto-exits; any other pick is ignored (stays in
   * targeting mode) so the player can retry. */
  setRemoveTargetMode(active: boolean): void;
  readonly removeTargetMode: boolean;
  dispose(): void;
}

export interface CreateInputControllerOptions {
  renderer: RendererPort;
  sim: SimApi;
  bridge: Bridge;
}

export function createInputController(opts: CreateInputControllerOptions): InputController {
  const { renderer, sim, bridge } = opts;
  let removeTargetMode = false;

  const unsubscribe = renderer.onPointerDown((clientX, clientY) => {
    const vehicleId = renderer.pickVehicleAt(clientX, clientY);
    if (vehicleId === null) return;

    if (removeTargetMode) {
      if (!sim.getRemoveTargets().includes(vehicleId)) return; // invalid pick — stay in targeting mode
      if (bridge.isBusy(vehicleId)) return;
      const applied = sim.applyBooster('remove', vehicleId);
      if (applied) removeTargetMode = false; // one-shot: exit targeting mode only on success
      return;
    }

    if (bridge.isBusy(vehicleId)) return; // resource-scoped gate — never global
    sim.tap(vehicleId);
  });

  return {
    get removeTargetMode() {
      return removeTargetMode;
    },
    setRemoveTargetMode(active: boolean): void {
      removeTargetMode = active;
    },
    dispose(): void {
      unsubscribe();
    },
  };
}

// Renderer abstraction boundary + app entry contract. Frozen at W1-T1
// alongside the core contracts. game/app.ts (M3-T5) depends only on
// `RendererPort`, never on `three` directly (purity.test.ts asserts this,
// see plan §2.1 P1) — the concrete three.js-backed implementation
// (src/render/scene.ts + friends, Wave 2/3) is injected from outside.
//
// Method surface is derived directly from the SimEvent union (events.ts):
// every event the bridge (src/game/bridge.ts, Wave 3) receives from Sim
// needs exactly one RendererPort call to reflect it visually. Additive
// changes to this interface are expected as M2/M3 land; avoid breaking
// existing signatures once a lane starts depending on them.

import type { ColorId, LevelData } from '../core/types';
import type { SimApi } from '../core/sim-api';
import type { WorldPoint } from '../render/layout';

/**
 * Time-control mode for the render bridge (axis B, ADR-2).
 * - 'animated': real-time GSAP playback. main.ts injects this and ONLY
 *   this (contract) — it drives AC#2's touch-latency path.
 * - 'fastForward': gsap.updateRoot(t) manually advances real timelines
 *   without wall-clock waiting. G4 judging uses this mode exclusively.
 * - 'immediate': event end-states applied synchronously, isBusy() always
 *   false. Used for AC#1's 50-level headless batch replay.
 */
export type BridgeMode = 'animated' | 'fastForward' | 'immediate';

export interface RendererPort {
  mount(root: HTMLElement): void;
  unmount(): void;
  resize(width: number, height: number): void;

  /** Build/replace the scene for a level (vehicles, slots, lot geometry). */
  loadLevel(level: LevelData): void;
  /** Tear down the current level's scene objects. */
  clearLevel(): void;

  // --- Vehicle visuals -----------------------------------------------
  setVehicleTransform(vehicleId: number, pos: WorldPoint, rotationY: number): void;
  /** Open-top transition (roof hidden, seats exposed) on parking. */
  setVehicleParked(vehicleId: number, parked: boolean): void;
  setVehicleColor(vehicleId: number, color: ColorId): void;
  removeVehicle(vehicleId: number): void;
  bumpVehicle(vehicleId: number): void;

  // --- Passenger visuals -----------------------------------------------
  /**
   * Creates passenger `passengerId`'s avatar with `color` — must be called
   * once before the first setPassengerTransform for that id (the render
   * layer's people pool needs a color to pick/allocate an instance slot,
   * see render/people.ts's PeopleRenderer.spawn). Calling it again for an
   * already-spawned id is a no-op-safe re-spawn (idempotent from the
   * caller's perspective). game/bridge.ts calls this exactly once per
   * passenger, at 'passengerBoarded' (which carries `color` directly) or
   * during reconcile().
   */
  spawnPassenger(passengerId: number, color: ColorId): void;
  setPassengerTransform(passengerId: number, pos: WorldPoint, rotationY: number): void;
  removePassenger(passengerId: number): void;

  // --- Slot visuals -----------------------------------------------
  setSlotLocked(index: number, locked: boolean): void;

  // --- Queue / pipeline visualization -----------------------------------------------
  setQueueDisplay(queue: ColorId[]): void;

  // --- Effects -----------------------------------------------
  playEffect(
    kind: 'dust' | 'smokeTrail' | 'confetti' | 'stuckShake' | 'helicopterPickup',
    at?: WorldPoint,
  ): void;

  // --- Input (additive, M3-T3) -----------------------------------------------
  /**
   * Ray-picks the topmost vehicle under canvas-relative pointer coordinates
   * (CSS pixels), or null if none — the renderer owns the raw
   * THREE.Raycaster/Scene/Camera, so game/input.ts never needs a three
   * reference of its own.
   */
  pickVehicleAt(clientX: number, clientY: number): number | null;
  /**
   * Subscribes to raw pointer-down events on the mounted canvas, delivering
   * already-canvas-relative coordinates. Returns an unsubscribe function.
   * game/input.ts is the sole consumer — this keeps it three/DOM-canvas-free,
   * matching this file's contract of never handing out a raw HTMLElement.
   */
  onPointerDown(cb: (clientX: number, clientY: number) => void): () => void;
}

export interface CreateAppOptions {
  renderer: RendererPort;
  /** main.ts MUST always pass 'animated' here (contract) — other modes
   * exist for tests/gates only. */
  bridge: BridgeMode;
  levels: LevelData[];
}

/**
 * App-owned status (additive, M3-T5) — wraps SimStatus but can additionally
 * be 'lost', which Sim itself never sets (sim-api.ts's restart() doc note,
 * AC#4's "패배 확정 소유권"). `app.ts` transitions to 'lost' only when
 * `sim.status === 'stuck'` AND every escape path it can observe is
 * exhausted: all 3 `sim.canApplyBooster(kind)` are false AND
 * `sim.snapshot().unlockedSlots` is already at `rules.TOTAL_SLOTS` (no more
 * locked slots exist to unlock at all). See app.ts's `evaluateLost` doc
 * comment for why this — not a real coin-affordability check — is the
 * chosen proxy for the plan's "코인으로 부스터 구매·잠금 슬롯 해제 모두
 * 불가": `CreateAppOptions` carries no economy/coin channel (that lives in
 * ui/economy.ts + ui/save.ts, Wave 4, which read `app.sim` and call
 * `sim.applyBooster`/`sim.setUnlockedSlots` themselves), so app.ts can only
 * ever answer "is there ANY sim-observable action left that could possibly
 * help, even with unlimited coins" — which is exactly what this condition
 * captures. 'lost' is terminal; `restart()` is the only way back to
 * 'playing'.
 */
export type AppStatus = 'playing' | 'stuck' | 'won' | 'lost';

export interface AppApi {
  loadLevel(id: number): void;
  restart(): void;
  nextLevel(): void;
  /** Underlying Sim for the current level — UI (HUD, boosters, slots) reads
   * booster/slot availability from here rather than re-deriving rules. */
  readonly sim: SimApi;
  readonly status: AppStatus;
  /** Fires whenever `status` changes (including the loadLevel/restart reset
   * back to 'playing'). Returns an unsubscribe function. */
  onStatusChange(cb: (status: AppStatus) => void): () => void;
  /**
   * Delegates to the internally-owned InputController's remove-booster
   * target-picking mode (game/input.ts) — createApp owns input wiring
   * itself (it already has renderer/sim/bridge in scope; input.ts needs the
   * bridge instance for isBusy gating, which this interface never exposes
   * directly), so this is how the not-yet-built UI layer (M4-T3's booster
   * bar) will toggle remove-targeting without reaching into game internals.
   * A no-op before the first loadLevel(id) call.
   */
  setRemoveTargetMode(active: boolean): void;
  readonly removeTargetMode: boolean;
}

/** `createApp(opts)` shape — declared as a function type (not implemented
 * here) so this file stays a pure contract; src/game/app.ts (M3-T5)
 * provides the real implementation. */
export type CreateApp = (opts: CreateAppOptions) => AppApi;

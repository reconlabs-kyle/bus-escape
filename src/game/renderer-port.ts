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

import type { BoosterKind, ColorId, LevelData, SaveData } from '../core/types';
import type { SimApi } from '../core/sim-api';
import type { SimEmission } from '../core/events';
import type { WorldPoint } from '../render/layout';
import type { SaveStore } from '../ui/save';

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
  /**
   * Additive (Wave 4, M4 economy wiring). When provided, createApp owns the
   * full economy lifecycle end to end: it loads `store` once at
   * construction, persists every booster purchase/use, slot unlock, and
   * level-clear reward back through it, seeds each loaded Sim's
   * `unlockedSlots` from the player's permanently-purchased count (not the
   * level's bare `freeSlots` default), and folds the player's ACTUAL coin
   * balance + booster inventory into the AC#4 'lost' determination (see
   * `AppApi`'s booster/slot methods below and app.ts's
   * `hasAffordableEscape`). `main.ts` MUST supply this (backed by
   * `createSaveStore(localStorage)`) for the real game; it is optional here
   * only so headless tests that don't care about persistence (most of
   * `test/app.headless.test.ts`) can keep constructing an app without one.
   * When omitted, createApp falls back to the original sim-only
   * `hasObservableEscape` check (pre-Wave-4 behavior) — a booster that is
   * merely *structurally* possible counts as an escape whether or not a
   * (nonexistent) player could actually afford to use it, and `saveData`
   * reads as `defaultSaveData()` with every mutating method (below) a no-op
   * returning `false`.
   */
  economy?: { store: SaveStore };
}

/**
 * App-owned status (additive, M3-T5) — wraps SimStatus but can additionally
 * be 'lost', which Sim itself never sets (sim-api.ts's restart() doc note,
 * AC#4's "패배 확정 소유권"). `app.ts` transitions to 'lost' only when
 * `sim.status === 'stuck'` AND no escape path remains, per whichever of
 * app.ts's two escape checks is active:
 *
 * - No `CreateAppOptions.economy` adapter (headless tests, most of
 *   `test/app.headless.test.ts`): app.ts's `hasObservableEscape(sim)` — a
 *   pure sim-only proxy, true (not lost) iff any `sim.canApplyBooster(kind)`
 *   is true OR `sim.snapshot().unlockedSlots < rules.TOTAL_SLOTS` (any
 *   locked slot still exists at all). This ignores real affordability
 *   entirely — it answers "could ANYTHING here possibly help, assuming
 *   unlimited coins" — because without an economy adapter there is no coin
 *   balance to check.
 * - `CreateAppOptions.economy` provided (the real game, Wave 4): app.ts's
 *   `hasAffordableEscape(sim, saveData)` — the actual plan condition ("코인
 *   으로 부스터 구매·잠금 슬롯 해제 모두 불가"). True (not lost) iff some
 *   `canApplyBooster`-usable kind is either already owned (a charge in
 *   inventory) or affordable to buy, OR the *next* locked slot's unlock cost
 *   is affordable right now. Note this is STRICTER than the fallback: a
 *   locked slot merely existing is NOT enough here — it must be affordable,
 *   unlike `hasObservableEscape` where any remaining locked slot always
 *   counts as an escape. The two agree only when the player has unlimited
 *   effective resources.
 *
 * 'lost' is terminal; `restart()` is the only way back to 'playing'.
 */
export type AppStatus = 'playing' | 'stuck' | 'won' | 'lost';

export interface AppApi {
  loadLevel(id: number): void;
  restart(): void;
  nextLevel(): void;
  /**
   * Registers `level` into this app's known catalog (if not already
   * present) and loads it — additive (Wave 4, endless mode M5-T2
   * integration). `CreateAppOptions.levels` is fixed at construction, but
   * endless levels (src/levels/endless.ts, id > 50) are generated ONE AT A
   * TIME on demand, asynchronously (via `generateEndlessLevelAsync`, which
   * main.ts is expected to call and await before invoking this), so there
   * is no way to hand them to createApp up front. Once registered here, a
   * later `nextLevel()` call can find it in the normal sorted-id sequence
   * exactly like a curated level.
   */
  loadGeneratedLevel(level: LevelData): void;
  /** Underlying Sim for the current level — UI (HUD, boosters, slots) reads
   * booster/slot availability from here rather than re-deriving rules. */
  readonly sim: SimApi;
  readonly status: AppStatus;
  /**
   * Fires whenever `status` changes (including the loadLevel/restart reset
   * back to 'playing'). Returns an unsubscribe function.
   *
   * REENTRANCY CONTRACT (found in the Wave 4 verification round — the true
   * cause of an intermittent GSAP `RangeError` traced back to this, NOT to
   * game/bridge.ts or game/anim.ts, which are correct as written and must
   * not be changed to work around it): this callback — and `onSimEvent`'s,
   * and effectively `onSaveDataChange`'s/`onLevelChange`'s too, since all
   * four fire from the same call chain — executes SYNCHRONOUSLY, nested
   * inside `Sim`'s own `emit()` call stack (tap()/step()/settle()/
   * applyBooster()/setUnlockedSlots() -> onEvent -> refreshStatus() ->
   * these listeners, all still on the stack). A listener that synchronously
   * calls `restart()` or `loadLevel(id)` from within this callback
   * reenters that same in-progress Sim mutation — `bridge.clear()`
   * mid-emit kills timelines and bumps `epoch` while a caller further up
   * the stack is still iterating/emitting from the OLD instance, which is
   * what produced the RangeError. Defer any such call with a macrotask
   * (`setTimeout(() => app.restart(), 0)`), never call it directly from
   * inside a listener.
   */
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

  // --- Economy (additive, Wave 4 M4 economy wiring) -----------------------
  // All four members below are backed by `CreateAppOptions.economy` — see
  // its doc comment for the no-adapter fallback behavior (reads as
  // defaultSaveData(), every mutator is a false-returning no-op).

  /** Current economy snapshot (coins/boosters/unlockedSlots/level). Always
   * safe to read unconditionally — UI code never needs to null-check this
   * depending on whether an economy adapter happens to be wired up. */
  readonly saveData: SaveData;
  /** Fires whenever `saveData` changes (purchase, use, slot unlock, level
   * reward) — the economy analogue of `onStatusChange`. Same REENTRANCY
   * CONTRACT as `onStatusChange` applies (see its doc comment): this fires
   * synchronously from within the same Sim `emit()` stack. */
  onSaveDataChange(cb: (data: SaveData) => void): () => void;
  /** Buys one charge of `kind` (ui/economy.ts's `purchaseBooster`) and
   * persists. Returns `false`, with `saveData` byte-for-byte unchanged, on
   * an insufficient balance or a missing economy adapter. */
  purchaseBooster(kind: BoosterKind): boolean;
  /**
   * Spends one OWNED charge of `kind` and applies it to the running sim in
   * one atomic step (N5 extended across the economy boundary, see app.ts's
   * `tryUseBooster` doc comment): the charge is only actually deducted (and
   * persisted) if `sim.applyBooster(kind, arg)` itself returns `true`.
   * Returns `false` — with `saveData` unchanged — when there is no owned
   * charge, no economy adapter, or the sim-level application itself fails.
   * This is also the path `sim.applyBooster` on the `sim`/`AppApi.sim`
   * object routes through internally once an economy adapter is present
   * (so game/input.ts's existing remove-booster tap flow gets the same
   * accounting without any change to that file).
   */
  useBooster(kind: BoosterKind, arg?: number): boolean;
  /**
   * Unlocks the next locked slot: charges ui/economy.ts's
   * `nextSlotUnlockCost(saveData)`, then calls `sim.setUnlockedSlots` (which
   * re-evaluates stuck/win synchronously, R9). Returns `false` — with
   * `saveData` unchanged — when there is no next slot, an insufficient
   * balance, or no economy adapter.
   */
  unlockNextSlot(): boolean;

  // --- Sync signals for UI (additive, Wave 4 M4-T2/T3) ---------------------

  /**
   * Fires for every raw `SimEvent` emitted by whichever level is currently
   * loaded — synchronously, in the same tick the event occurs, independent
   * of whatever animation the render bridge queues for it. This is what
   * lets UI that must track exact simulation state (e.g. `ui/hud.ts`'s
   * remaining-passenger counter) update in lockstep with the sim rather
   * than with animation completion (plan M4-T2's completion condition: the
   * counter's DOM text must match `snapshot().remaining` immediately after
   * each `passengerBoarded`). NOT reset across `loadLevel()`/`restart()` —
   * the same listener keeps firing for whichever level is current.
   *
   * Same REENTRANCY CONTRACT as `onStatusChange` applies (see its doc
   * comment) — this is, in fact, THE listener most directly nested inside
   * Sim's own `emit()` call: never call `restart()`/`loadLevel()`
   * synchronously from here.
   */
  onSimEvent(cb: (emission: SimEmission) => void): () => void;
  /**
   * Fires once, with no payload, at the end of every `loadLevel()` and
   * `restart()` call — unconditionally, unlike `onStatusChange` (which only
   * fires on an actual status transition) and unlike `onSimEvent` (neither
   * call emits a `SimEvent` on its own: a fresh/reset `Sim` doesn't emit
   * anything until the first `tap()`/`step()`). UI that derives a display
   * from `sim.snapshot()` and must not go stale across a level change or a
   * restart (e.g. `ui/hud.ts`'s remaining-passenger counter, which would
   * otherwise still show the PREVIOUS level's count until the player's
   * first tap) should resync here.
   *
   * Fires from inside `loadLevel()`/`restart()`'s own body (after their
   * internal `refreshStatus()` call) — the same REENTRANCY CONTRACT as
   * `onStatusChange` applies: a listener that synchronously calls
   * `restart()`/`loadLevel()` again from here reenters the very call
   * still unwinding on the stack.
   */
  onLevelChange(cb: () => void): () => void;
}

/** `createApp(opts)` shape — declared as a function type (not implemented
 * here) so this file stays a pure contract; src/game/app.ts (M3-T5)
 * provides the real implementation. */
export type CreateApp = (opts: CreateAppOptions) => AppApi;

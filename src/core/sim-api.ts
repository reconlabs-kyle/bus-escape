// Sim public API contract. FROZEN AT W1-T1 — do not change this file's
// exported shapes after Wave 1 without re-opening all four lanes (core,
// render, game, UI all depend on it). The concrete `Sim` class that
// implements `SimApi` is built in src/core/sim.ts across M1-T3a/T3b/T6
// (Waves 2-3) — this file declares the contract only, it is not a stub of
// that implementation.

import type { BoosterKind, LevelData, SimState, SimStatus, TapResult, VerifyBudget } from './types';
import type { SimEmission } from './events';

export interface SimApi {
  readonly status: SimStatus;

  /** The only state access path — an immutable deep clone. `SimApi` never
   * exposes a raw mutable `state` property. */
  snapshot(): SimState;

  /**
   * Taps a lot vehicle to try to move it out (rules.ts P1's exit/park
   * mechanics). This method alone never boards anyone or advances the
   * queue — callers driving a bare `Sim` (offline tests, the solver) must
   * call `settle()` themselves to do that; `tap()` performs no implicit
   * settle().
   *
   * Divergence note: the `sim` instance `AppApi` actually exposes to UI
   * code (renderer-port.ts documents HUD/boosters/slots calling
   * `tap`/`applyBooster`/`setUnlockedSlots` directly on it, not through
   * `AppApi`) is NOT a bare `Sim` — it is game/app.ts's
   * `wrapSimWithEconomy` Proxy, which wraps this method (and
   * `applyBooster`/`setUnlockedSlots`) to call `settle()` automatically
   * after a successful call, before returning (D1: a tap/booster/unlock
   * can newly enable boarding, and app.ts's status refresh depends on that
   * boarding having already happened). That auto-settle is app-layer
   * behavior grafted on by the Proxy, not part of this frozen `SimApi`
   * contract — a bare `Sim` instance never does it on its own. Recorded
   * here because it is a real, load-bearing divergence between what this
   * interface promises and what UI code actually observes when it calls
   * `sim.tap(...)` through the exposed instance.
   */
  tap(vehicleId: number): TapResult;

  /** Advance one discrete simulation step (e.g. one queue-front boarding
   * decision). Returns whether anything changed. */
  step(): boolean;

  /** Run step() to fixed point for the current state (no further boarding
   * possible without a new tap/booster/unlock). */
  settle(): void;

  /**
   * Change the number of usable slots (4..7) and re-evaluate stuck/win
   * immediately (R9) — slot unlocking is a normal escape path from
   * `'stuck'`, not just a purchase-time convenience. Implementations MUST
   * re-run the stuck/win check synchronously before returning.
   */
  setUnlockedSlots(n: number): void;

  /**
   * UI reads this instead of re-implementing rules — never derive booster
   * availability from snapshot() in UI code (D2).
   *
   * Means "applying `kind` right now would have a real effect", not merely
   * "the precondition to attempt it exists". In particular, 'sort' being
   * applicable requires at least one queue entry (anywhere, not just the
   * front) to share a color with a currently-parked vehicle — a bare
   * non-empty-queue check would make 'sort' true throughout every `'stuck'`
   * episode (rule 7's own precondition already guarantees a non-empty
   * queue), which would make "all 3 canApplyBooster false" structurally
   * unreachable and defeat callers (e.g. game/app.ts) that gate a `'lost'`
   * transition on exactly that condition.
   */
  canApplyBooster(kind: BoosterKind): boolean;

  /** Valid remove-booster targets (vehicle ids), for input gating — the
   * remove booster may only target vehicles this returns. */
  getRemoveTargets(): number[];

  /**
   * Apply a booster. `arg` is the remove booster's target vehicleId
   * (ignored by sort/remix). `budget` overrides the default verify budget
   * (offline property tests pass a larger one; runtime callers should
   * accept the implementation default, which MUST already satisfy the R8
   * runtime ceiling: policies 'greedyFirst', maxSolves <= 12, maxMs <= 400).
   *
   * Contract (N5): if this returns `false`, booster count, coin balance,
   * and the entire SimState are left byte-for-byte unchanged — consumption
   * only happens on success. A caller may safely retry or give up without
   * any rollback bookkeeping of its own.
   */
  applyBooster(kind: BoosterKind, arg?: number, budget?: VerifyBudget): boolean;

  /**
   * Reset to the level's initial state. Resets `rngCursor` to 0 but
   * PRESERVES `unlockedSlots` (N6) — restoring the initial value would
   * silently discard coin-purchased permanent unlocks on every restart,
   * which is unacceptable. Deep-equal comparisons against the initial
   * snapshot must exclude `unlockedSlots`.
   *
   * Game-design consequence (accepted, see plan §4 W1-T1 note 2): because
   * seed is derived from level.id and rngCursor resets to 0, a remix
   * applied, then restarted, then remixed again yields the same reroll.
   * This is accepted as consistent deterministic-puzzle behavior; if it
   * proves to be a problem in play-testing, `tuning.remixSaltPerRestart`
   * is the sanctioned, narrowly-scoped escape hatch.
   */
  restart(): void;
}

export interface SimOptions {
  /** Defaults to hashLevelSeed(level.id) when omitted — see rng.ts
   * (Wave 2). This is the single source of truth for seed derivation;
   * nothing else may compute a seed independently. */
  seed?: number;
  unlockedSlots?: number;
  onEvent?: (e: SimEmission) => void;
}

/** `new Sim(level, opts)` shape — declared as a constructor type (not an
 * actual class) so this file stays a pure contract; src/core/sim.ts
 * (M1-T3a/T3b) provides the real `Sim` class satisfying both this and
 * `SimApi`. */
export interface SimConstructor {
  new (level: LevelData, opts?: SimOptions): SimApi;
}

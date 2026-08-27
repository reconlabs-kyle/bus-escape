// Game orchestrator (plan §4 M3-T5). createApp({renderer, bridge, levels})
// owns level loading/restart/advance and the 'lost' determination — Sim
// itself never sets 'lost' (sim-api.ts's contract), so this is the one and
// only place that decision gets made. Deliberately imports NO renderer
// implementation and no 'three' — every visual effect flows through the
// injected RendererPort via the bridge (P1, asserted by
// test/purity.test.ts's "app.ts never imports three" check, AC#1's headless
// precondition).

import type { BoosterKind, LevelData, SaveData, VerifyBudget } from '../core/types';
import type { SimApi } from '../core/sim-api';
import type { SimEmission } from '../core/events';
import { Sim } from '../core/sim';
import { TOTAL_SLOTS } from '../core/rules';
import { BOOSTER_COST } from '../core/tuning';
import { createBridge } from './bridge';
import { createInputController, type InputController } from './input';
import type { AppApi, AppStatus, CreateApp, CreateAppOptions } from './renderer-port';
import { defaultSaveData } from '../ui/save';
import {
  awardLevelReward,
  canAfford,
  consumeBooster,
  type EconomyState,
  nextSlotUnlockCost,
  purchaseBooster as economyPurchaseBooster,
  unlockSlot as economyUnlockSlot,
} from '../ui/economy';

const BOOSTER_KINDS: readonly BoosterKind[] = ['sort', 'remix', 'remove'];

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

/**
 * The economy-aware refinement of `hasObservableEscape`, used whenever a
 * `CreateAppOptions.economy` adapter is present. `hasObservableEscape`
 * treats "structurally possible" as sufficient for "not lost" — it has no
 * way to know whether the player could ever actually AFFORD to execute that
 * possibility. This function closes that gap, matching the plan's full lost
 * condition (§4 M4 Wave-4 amendment): a stuck position is escapable iff
 * EITHER (a) some booster kind is both structurally usable
 * (`sim.canApplyBooster(kind)`) AND the player already owns a charge of it
 * or can afford to buy one, OR (b) the player can afford to unlock the next
 * locked slot. Its negation is exactly "(no owned usable booster) ∧ (cannot
 * buy a booster that would become usable) ∧ (cannot unlock the next locked
 * slot)" — the condition under which app.ts declares 'lost'.
 *
 * Deliberately NOT `hasObservableEscape(sim) && <afford check>` — a locked
 * slot existing is not itself sufficient here (unlike the sim-only
 * function) unless it is actually affordable; the two functions agree only
 * when the player has unlimited effective resources.
 */
export function hasAffordableEscape(sim: SimApi, economy: SaveData): boolean {
  for (const kind of BOOSTER_KINDS) {
    if (!sim.canApplyBooster(kind)) continue;
    if (economy.boosters[kind] > 0) return true;
    if (canAfford(economy, BOOSTER_COST[kind])) return true;
  }
  const slotCost = nextSlotUnlockCost(economy);
  return slotCost !== null && canAfford(economy, slotCost);
}

/**
 * Wraps `realSim` so:
 * - `.applyBooster(...)` calls route through `apply` (app.ts's
 *   economy-aware `tryUseBooster`) instead of straight to `realSim`.
 * - `.tap(...)` and `.setUnlockedSlots(...)` each auto-`settle()` the real
 *   sim immediately afterward (Critical D1 fix — see below).
 * - every other member passes straight through to `realSim` — the same
 *   "transparent proxy, functions rebound to the real target" shape as
 *   game/bridge.ts's `guardedRenderer`.
 *
 * This is what lets game/input.ts's existing tap/remove-booster flow (which
 * calls `sim.tap(vehicleId)`/`sim.applyBooster('remove', vehicleId)`
 * directly, unaware of any economy or settle layer — that file is out of
 * this lane's ownership, see the commit message) gain the exact same
 * accounting AND boarding behavior as the new UI, without editing input.ts
 * at all: both end up calling methods on THIS object, since createApp hands
 * the very same wrapped reference to both `createInputController` and the
 * public `AppApi.sim` getter.
 *
 * D1 (Critical, found in the Wave 4 verification round): the real game path
 * — main.ts -> createInputController -> `sim.tap(id)` — never called
 * `step()`/`settle()` on its own. `SimApi.tap()`'s own contract only parks
 * a vehicle; boarding is a SEPARATE explicit action (sim-api.ts's `step`/
 * `settle` doc comments), which is correct for the core (P1: no hidden
 * timing) but means every real tap left the queue frozen — 0 passengers
 * ever boarded, the remaining counter never moved, and win/stuck could
 * never fire in actual play. Every test that exercised this path happened
 * to call `app.sim.settle()` manually right after `tap()`
 * (test/app.headless.test.ts and friends), which is exactly why this
 * shipped unnoticed through Wave 4 — see the regression test added
 * alongside this fix (app.headless.test.ts's "no manual settle()" describe
 * block) that would have caught it. `setUnlockedSlots(...)` gets the same
 * treatment defensively, even though today's rules (boarding is gated on
 * PARKED vehicle color, not slot count) mean it settle()s to a no-op in
 * practice — a future rule change silently relying on this call site would
 * otherwise reintroduce the same class of bug.
 *
 * `deferred` (Wave 4 round-3 verification — R9 regression exposed by
 * EA-3): wraps `target.tap`/`target.setUnlockedSlots` + `settle()` in
 * `createApp`'s `withStatusRefreshDeferred` (see its doc comment) — both
 * `Sim.tap()` and `Sim.setUnlockedSlots()` emit their SimEvent BEFORE
 * calling their own internal `evaluateAfterMutation()`/`reevaluateEscape()`
 * (sim.ts's own ordering, out of this lane's control), so without
 * suppressing `bindSim`'s onEvent-triggered `refreshStatus()` during that
 * window, a stuck->playing resolution reachable ONLY via that same call
 * (e.g. unlocking the very last locked slot) gets read one step too early —
 * while `sim.status` is still stale 'stuck' — and can permanently latch
 * `lostLatched`, which nothing afterward (not even the correct read
 * microseconds later) can undo.
 */
function wrapSimWithEconomy(
  realSim: SimApi,
  apply: (kind: BoosterKind, arg?: number, budget?: VerifyBudget) => boolean,
  deferred: <T>(fn: () => T) => T,
): SimApi {
  return new Proxy(realSim, {
    get(target, prop, receiver) {
      if (prop === 'applyBooster') return apply;
      if (prop === 'tap') {
        return (vehicleId: number) =>
          deferred(() => {
            const result = target.tap(vehicleId);
            target.settle();
            return result;
          });
      }
      if (prop === 'setUnlockedSlots') {
        return (n: number) =>
          deferred(() => {
            target.setUnlockedSlots(n);
            target.settle();
          });
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export const createApp: CreateApp = (opts: CreateAppOptions): AppApi => {
  const { renderer, bridge: bridgeMode, levels } = opts;
  const bridge = createBridge(renderer, bridgeMode);

  const byId = new Map<number, LevelData>(levels.map((level) => [level.id, level]));
  const sortedIds = [...byId.keys()].sort((a, b) => a - b);

  // Economy state (additive, Wave 4). `saveData` is the single in-memory
  // copy of record for this app instance — loaded once from opts.economy's
  // store (or defaulted when no adapter was supplied), mutated only via
  // setSaveData() below so every mutation persists and notifies listeners
  // in the same step. `rawSim` is the actual Sim instance every internal
  // economy operation calls into directly (to avoid recursing back through
  // the wrapped `sim`'s intercepted applyBooster — see tryUseBooster);
  // `sim` (below) is the wrapped view handed out to callers.
  let saveData: SaveData = opts.economy ? opts.economy.store.load() : defaultSaveData();
  const saveDataListeners = new Set<(d: SaveData) => void>();

  function persistSaveData(): void {
    opts.economy?.store.save(saveData);
  }

  function setSaveData(next: SaveData): void {
    saveData = next;
    persistSaveData();
    for (const listener of saveDataListeners) listener(saveData);
  }

  /** ui/economy.ts's pure functions operate on/return `EconomyState` (a
   * `Pick<SaveData, 'coins' | 'boosters' | 'unlockedSlots'>`) — this folds
   * such a result back onto the full `SaveData` (restoring the `v`/`level`
   * fields TypeScript's structural typing drops from the return type, even
   * though at runtime those functions' `{...state, ...}` spreads already
   * preserve them since every call site here passes `saveData` itself). */
  function mergeEconomy(patch: EconomyState): SaveData {
    return { ...saveData, ...patch };
  }

  function awardReward(difficulty: number): void {
    if (!opts.economy) return;
    setSaveData(mergeEconomy(awardLevelReward(saveData, difficulty)));
  }

  /**
   * The one implementation behind both `AppApi.useBooster` and the
   * `applyBooster` member of the wrapped `sim` handed out below — so a
   * booster applied via the UI's booster bar and one applied via a 3D-scene
   * remove-target tap (game/input.ts) are accounted identically.
   *
   * Without an economy adapter: a thin pass-through to `rawSim.applyBooster`
   * (pre-Wave-4 behavior, still what most of test/app.headless.test.ts
   * exercises) plus a refreshStatus() call, since callers no longer get
   * that for free from bindSim's onEvent hook in every case (e.g. a booster
   * application that changes nothing observable to Sim's own event stream
   * could in principle still be worth re-checking).
   *
   * With an economy adapter: requires an OWNED charge (`saveData.
   * boosters[kind] > 0`) up front — a charge is never auto-purchased here,
   * matching the plan's boosters-bar UX (M4-T3: a 0-count tap opens a
   * purchase-confirmation popup, a separate step from using one). The
   * charge is only actually committed (and persisted) once
   * `rawSim.applyBooster` itself returns `true` — on `false`, `saveData` is
   * left byte-for-byte unchanged, extending N5's "no waste on failure"
   * contract across the economy boundary exactly as sim-api.ts's
   * `applyBooster` doc comment already anticipates.
   *
   * M1 fix (Wave 4 round-2 verification — reproduced by a booster that
   * itself wins the level, e.g. a remove that drains the last queue
   * entries): the consume patch is computed AFTER `applyBooster`/`settle`
   * run, from whatever `saveData` is AT THAT POINT — never from a snapshot
   * captured before them. `applyBooster`/`settle` can synchronously emit a
   * `'win'` event (D1's auto-settle makes this routine, not rare), which
   * `bindSim`'s `onEvent` hook resolves into `awardReward()` ->
   * `setSaveData()`, updating `saveData.coins` mid-call. The previous
   * version captured `consumeBooster(saveData, kind)` as a `tentative`
   * BEFORE calling `applyBooster`, then unconditionally `setSaveData
   * (tentative)`'d it afterward — silently overwriting, and permanently
   * losing, any reward credited in between. Recomputing here instead folds
   * the booster-charge decrement onto whatever `saveData` is NOW, so a
   * same-call reward survives.
   */
  function tryUseBooster(kind: BoosterKind, arg?: number, budget?: VerifyBudget): boolean {
    if (!rawSim) return false;
    // withStatusRefreshDeferred (Wave 4 round-3 verification): Sim's
    // sort/remix/remove implementations all emit their SimEvent BEFORE
    // calling their own internal reevaluateEscape() — see
    // wrapSimWithEconomy's `deferred` doc comment for why reading status
    // mid-call, not just after settle(), needs suppressing.
    return withStatusRefreshDeferred(() => {
      if (!rawSim) return false;
      if (!opts.economy) {
        const applied = rawSim.applyBooster(kind, arg, budget);
        if (applied) rawSim.settle(); // D1: a booster can newly enable boarding — see wrapSimWithEconomy's doc comment
        return applied;
      }
      if (saveData.boosters[kind] <= 0) return false;
      const applied = rawSim.applyBooster(kind, arg, budget);
      if (!applied) return false;
      rawSim.settle();
      setSaveData(mergeEconomy(consumeBooster(saveData, kind)));
      return true;
    });
  }

  let currentLevel: LevelData | undefined;
  // The real Sim instance (see the economy block above for why this is
  // kept separate from the wrapped `sim` exposed to callers).
  let rawSim: SimApi | undefined;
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
  // Wave 4 round-3 verification (R9 regression exposed by EA-3) — see
  // wrapSimWithEconomy's `deferred` doc comment for the exact race this
  // closes. Suppresses bindSim's onEvent-triggered refreshStatus() calls
  // while a multi-step sim mutation (tap+settle, applyBooster+settle,
  // setUnlockedSlots+settle) is still in flight, then fires refreshStatus()
  // exactly once, after the whole thing (including any settle() cascade)
  // has genuinely finished — nesting-safe via the `wasAlreadyDeferring`
  // guard, though nothing in this file currently nests these calls.
  let suppressRefresh = false;
  function withStatusRefreshDeferred<T>(fn: () => T): T {
    const wasAlreadyDeferring = suppressRefresh;
    suppressRefresh = true;
    try {
      return fn();
    } finally {
      if (!wasAlreadyDeferring) {
        suppressRefresh = false;
        refreshStatus();
      }
    }
  }
  const statusListeners = new Set<(s: AppStatus) => void>();
  const simEventListeners = new Set<(e: SimEmission) => void>();
  const levelChangeListeners = new Set<() => void>();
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
      const escapable = opts.economy ? hasAffordableEscape(sim, saveData) : hasObservableEscape(sim);
      if (!escapable) {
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
      // Explicit rather than omitted: Sim's own default (opts.seed ??
      // hashLevelSeed(level.id)) only coincidentally matches a curated
      // level's actual generation seed (curated generation always seeds
      // with hashLevelSeed(id)). It does NOT match every endless-mode
      // level (src/levels/endless.ts) — a level that needed a seed retry
      // carries hashLevelSeed(id) + attempt, and a substituted-curated
      // fallback carries its SOURCE level's original seed entirely.
      // endless.ts's own module header documents this exact requirement
      // ("callers MUST construct new Sim(level, { seed: level.seed, ... })
      // explicitly for any endless-mode level"). `level.seed` is
      // `undefined` for LevelData that never set one, which safely falls
      // through to Sim's usual hashLevelSeed(level.id) default — this is
      // strictly more correct than omitting the option, never less.
      seed: level.seed,
      // Seeds the level's ACTIVE slot count from the player's
      // permanently-purchased unlockedSlots (economy) rather than the
      // level's bare freeSlots default — otherwise a slot unlock bought on
      // level N would silently reset back to 4 on level N+1's load.
      unlockedSlots: opts.economy ? saveData.unlockedSlots : undefined,
      onEvent: (emission) => {
        bridge.handle(emission);
        if (emission.event.type === 'win') awardReward(level.difficulty);
        for (const listener of simEventListeners) listener(emission);
        // Suppressed mid-mutation (see withStatusRefreshDeferred's doc
        // comment) — the caller (tap/applyBooster/setUnlockedSlots wrapper)
        // fires the one authoritative refreshStatus() once it's done.
        if (!suppressRefresh) refreshStatus();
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
    rawSim = bindSim(level);
    sim = wrapSimWithEconomy(rawSim, tryUseBooster, withStatusRefreshDeferred);
    inputController?.dispose();
    inputController = createInputController({ renderer, sim, bridge });
    if (opts.economy && saveData.level !== id) setSaveData({ ...saveData, level: id });
    refreshStatus();
    for (const listener of levelChangeListeners) listener();
  }

  function restart(): void {
    if (!rawSim || !currentLevel) return;
    lostLatched = false;
    rawSim.restart();
    bridge.clear(rawSim.snapshot());
    refreshStatus();
    for (const listener of levelChangeListeners) listener();
  }

  function nextLevel(): void {
    if (!currentLevel) return;
    const index = sortedIds.indexOf(currentLevel.id);
    const nextId = index >= 0 && index + 1 < sortedIds.length ? sortedIds[index + 1] : undefined;
    if (nextId !== undefined) loadLevel(nextId);
  }

  function loadGeneratedLevel(level: LevelData): void {
    if (!byId.has(level.id)) {
      byId.set(level.id, level);
      sortedIds.push(level.id);
      sortedIds.sort((a, b) => a - b);
    } else {
      byId.set(level.id, level); // re-registering an id — last write wins
    }
    loadLevel(level.id);
  }

  return {
    loadLevel,
    restart,
    nextLevel,
    loadGeneratedLevel,
    get sim(): SimApi {
      if (!sim) throw new Error('app: no level loaded yet — call loadLevel(id) first');
      return sim;
    },
    get status(): AppStatus {
      // Wave 4 round-4 verification (R9 latch race, final polish): a
      // consumer reading `app.status` from WITHIN a listener invoked
      // synchronously mid-mutation (e.g. an onSimEvent callback firing
      // during tap()/applyBooster()/setUnlockedSlots()'s settle() cascade)
      // used to bypass withStatusRefreshDeferred's suppression entirely —
      // this getter called refreshStatus() unconditionally, forcing the
      // exact premature/stale read the deferral exists to prevent, and
      // could still permanently latch `lostLatched`. Guarded the same way
      // bindSim's onEvent hook already is: skip the eager recompute while
      // suppressed and return whatever `status` last settled to (the
      // deferred call at the end of the in-flight operation will correct
      // it, and any read after that point recomputes normally).
      if (!suppressRefresh) refreshStatus();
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
    get saveData(): SaveData {
      return saveData;
    },
    onSaveDataChange(cb: (data: SaveData) => void): () => void {
      saveDataListeners.add(cb);
      return () => saveDataListeners.delete(cb);
    },
    purchaseBooster(kind: BoosterKind): boolean {
      if (!opts.economy) return false;
      const result = economyPurchaseBooster(saveData, kind);
      if (result === saveData) return false; // ui/economy.ts returns the same reference on rejection
      setSaveData(mergeEconomy(result));
      return true;
    },
    useBooster(kind: BoosterKind, arg?: number): boolean {
      return tryUseBooster(kind, arg);
    },
    unlockNextSlot(): boolean {
      if (!opts.economy || !rawSim) return false;
      const cost = nextSlotUnlockCost(saveData);
      if (cost === null || !canAfford(saveData, cost)) return false;
      // withStatusRefreshDeferred (Wave 4 round-3 verification, R9
      // regression): Sim.setUnlockedSlots() emits 'slotsUnlocked' BEFORE
      // calling its own internal reevaluateEscape() — see
      // wrapSimWithEconomy's `deferred` doc comment. Reading status via
      // that mid-call event (the ONLY way this specific unlock resolves
      // stuck, since no booster is involved) would see stale 'stuck' and
      // could permanently latch 'lost' one line before reevaluateEscape()
      // corrects it.
      return withStatusRefreshDeferred(() => {
        if (!rawSim) return false;
        const targetUnlockedSlots = saveData.unlockedSlots + 1;
        rawSim.setUnlockedSlots(targetUnlockedSlots);
        // D1 — see wrapSimWithEconomy's doc comment; under today's rules
        // unlocking alone can't newly board anyone, but a future rule
        // change relying on this call site shouldn't silently reintroduce
        // that bug.
        rawSim.settle();
        // M1 fix (Wave 4 round-2 verification, same root cause as
        // tryUseBooster's — see its doc comment): recompute the economy
        // patch against the LATEST `saveData`, captured only AFTER the sim
        // mutation above, never before it. `setUnlockedSlots`/`settle` can
        // synchronously credit a win reward via `awardReward()`
        // (unlocking a slot is a documented stuck-escape path, R9 — the
        // freshly-unlocked slot can immediately resolve the level), and
        // committing a patch built from a pre-mutation snapshot would
        // silently discard it, exactly like tryUseBooster's bug did.
        const result = economyUnlockSlot(saveData);
        // Defensive: unreachable in practice — coins only ever increase
        // between the affordability check above and here (the sole
        // possible side effect is awardReward's strictly-additive
        // credit), so this recompute cannot newly fail an affordability
        // check that already passed against a smaller-or-equal balance.
        if (result === saveData) return false;
        setSaveData(mergeEconomy(result));
        return true;
      });
    },
    onSimEvent(cb: (emission: SimEmission) => void): () => void {
      simEventListeners.add(cb);
      return () => simEventListeners.delete(cb);
    },
    onLevelChange(cb: () => void): () => void {
      levelChangeListeners.add(cb);
      return () => levelChangeListeners.delete(cb);
    },
  };
};

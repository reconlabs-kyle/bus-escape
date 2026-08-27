// Sim — the concrete class satisfying SimApi/SimConstructor (sim-api.ts,
// frozen at W1-T1). Implements rules 2-8 (plan §1.2): ray-cast tap/exit,
// FIFO-slot auto-parking, strict-FIFO boarding gated by parked-color match,
// board-time counter decrement with immediate full-vehicle departure, the
// rule-7 stuck condition, and all 3 boosters.
//
// Deadlock completeness argument (M1-T3a — the argument test/sim.invariant
// .test.ts exercises empirically against generated levels):
// Vehicles never move within the lot; they only ever leave it (tap = exit or
// no-op, never reposition). So the "who blocks whom" relation over the
// currently-remaining lot vehicles only ever loses edges as vehicles depart,
// never gains them — blockage is monotonically non-increasing. generator.ts
// builds every level by reverse insertion: vehicle k is placed only where
// its own exit ray is already clear of vehicles 1..k-1 (the only vehicles
// that exist at insertion time), which is exactly the condition needed for
// k to have a clear path when it is k's turn in the reverse-of-insertion
// escape order (by then everything inserted after k has already left, and
// only 1..k-1 remain — precisely what was clear at insertion). Hence, for
// any level built this way, as long as the lot is non-empty there is always
// at least one vehicle whose ray is currently clear: follow the reverse-
// insertion order and the next escaper in that order is always tappable.
// Rule 7's stuck condition is therefore never caused by "no lot vehicle can
// exit" on a generated level — it is caused only by slot congestion (every
// unlocked slot occupied by a color that doesn't match the queue front),
// which is the one dead end this construction cannot rule out by itself and
// is exactly what stuck/escape (boosters, slot unlocks) exists to resolve.

import type {
  BoosterKind,
  ColorId,
  CuratedLevelRecord,
  LevelData,
  PassengerState,
  PolicyId,
  SimState,
  SimStatus,
  SlotState,
  TapResult,
  VehicleRuntime,
  VerifyBudget,
} from './types';
import type { SimEmission, SimEvent } from './events';
import type { SimApi, SimOptions } from './sim-api';
import { hashLevelSeed, mulberry32, randInt, type RngLike } from './rng';
import {
  buildOccupancy,
  cellKey,
  cellsOf,
  frontCell,
  isPathClear,
  parseMask,
  rayCells,
  type MaskGrid,
  type Occupancy,
} from './grid';
import { CAPACITY, effectiveSlots, FREE_SLOTS, LENGTH, TOTAL_SLOTS } from './rules';
import { REMIX_MAX_REROLLS, remixTargets } from './tuning';
import { verifyAgainstSim } from './solver';

// See solver.ts's module header for why this cross-import is safe despite
// solver.ts importing Sim back: every use on both sides is confined to
// method/function bodies, never module-top-level evaluation.

interface QueueEntry {
  id: number;
  color: ColorId;
}

/** Default runtime verify budget for applyBooster when the caller doesn't
 * override it — satisfies the R8 runtime ceiling (ADR-4): greedy-first,
 * <=12 solve() attempts. `maxMs` is carried through for API completeness
 * and is validated empirically by callers/tests measuring real wall-clock
 * time; solver.ts/sim.ts never read it directly because src/core/** may
 * never call Date.now()/performance.now() (P1 purity ban) — see solver.ts's
 * verifyAgainstSim doc comment. */
const DEFAULT_RUNTIME_BUDGET: VerifyBudget = { policies: 'greedyFirst', maxSolves: 12, maxMs: 400 };

export class Sim implements SimApi {
  private readonly level: LevelData;
  private readonly seed: number;
  private rng: RngLike;
  private readonly gridSpec: MaskGrid;
  private unlockedSlotsCount: number;
  private readonly onEvent?: (e: SimEmission) => void;
  private nextSeq = 1;
  private readonly colorCount: number;

  private vehiclesList: VehicleRuntime[];
  private slotsList: SlotState[];
  private queueEntries: QueueEntry[];
  private passengersList: PassengerState[];
  private simStatus: SimStatus;
  private occupancy: Occupancy;

  constructor(level: LevelData, opts?: SimOptions) {
    this.level = level;
    this.seed = opts?.seed ?? hashLevelSeed(level.id);
    this.rng = mulberry32(this.seed);
    this.gridSpec = parseMask(level.grid);
    this.unlockedSlotsCount = effectiveSlots({ unlockedSlots: opts?.unlockedSlots }, level);
    this.onEvent = opts?.onEvent;
    this.colorCount = Math.max(0, ...level.vehicles.map((v) => v.color)) + 1;

    this.vehiclesList = level.vehicles.map((v) => ({
      ...v,
      anchor: [...v.anchor] as [number, number],
      zone: 'lot',
      slot: null,
      boarded: 0,
    }));
    this.slotsList = Array.from({ length: TOTAL_SLOTS }, (_, i) => ({ index: i, occupantVehicleId: null }));
    this.queueEntries = level.queue.map((color, i) => ({ id: i, color }));
    this.passengersList = [];
    this.simStatus = 'playing';
    this.occupancy = buildOccupancy(
      this.vehiclesList.map((v) => ({ id: v.id, anchor: v.anchor, dir: v.dir, length: LENGTH[v.kind] })),
    );
  }

  get status(): SimStatus {
    return this.simStatus;
  }

  snapshot(): SimState {
    return {
      vehicles: this.vehiclesList.map((v) => ({ ...v, anchor: [...v.anchor] as [number, number] })),
      slots: this.slotsList.map((s) => ({ ...s })),
      queue: this.queueEntries.map((e) => e.color),
      passengers: this.passengersList.map((p) => ({ ...p })),
      remaining: this.queueEntries.length,
      status: this.simStatus,
      unlockedSlots: this.unlockedSlotsCount,
      rngCursor: this.rng.cursor,
    };
  }

  tap(vehicleId: number): TapResult {
    if (this.simStatus !== 'playing') return 'rejected';
    const v = this.vehiclesList.find((x) => x.id === vehicleId && x.zone === 'lot');
    if (!v) return 'rejected';

    const cells = cellsOf(v.anchor, v.dir, LENGTH[v.kind]);
    const front = frontCell(v.anchor, v.dir, LENGTH[v.kind]);
    const path = rayCells(front, v.dir, this.gridSpec);
    if (!isPathClear(path, this.occupancy)) {
      this.emit({ type: 'vehicleBumped', vehicleId, reason: 'blocked' });
      return 'blocked';
    }

    const slotIdx = this.findFreeSlot();
    if (slotIdx === null) {
      this.emit({ type: 'vehicleBumped', vehicleId, reason: 'noSlot' });
      return 'noSlot';
    }

    for (const [c, r] of cells) this.occupancy.delete(cellKey(c, r));
    v.zone = 'slot';
    v.slot = slotIdx;
    v.boarded = 0;
    this.slotsList[slotIdx]!.occupantVehicleId = v.id;
    this.emit({ type: 'vehicleExited', vehicleId, slot: slotIdx });
    this.emit({ type: 'vehicleParked', vehicleId, slot: slotIdx });
    this.evaluateAfterMutation();
    return 'exited';
  }

  step(): boolean {
    if (this.simStatus !== 'playing') return false;
    const front = this.queueEntries[0];
    if (front === undefined) return false;
    const vehicle = this.vehiclesList.find((v) => v.zone === 'slot' && v.color === front.color);
    if (!vehicle) return false;

    this.queueEntries.shift();
    const seatIndex = vehicle.boarded;
    vehicle.boarded++;
    const passenger: PassengerState = {
      id: front.id,
      color: front.color,
      vehicleId: vehicle.id,
      slot: vehicle.slot!,
      seatIndex,
    };
    this.passengersList.push(passenger);
    this.emit({
      type: 'passengerBoarded',
      passengerId: front.id,
      vehicleId: vehicle.id,
      slot: vehicle.slot!,
      seatIndex,
      color: front.color,
      remaining: this.queueEntries.length,
    });

    if (vehicle.boarded === CAPACITY[vehicle.kind]) {
      const departedSlot = vehicle.slot!;
      this.slotsList[departedSlot]!.occupantVehicleId = null;
      vehicle.zone = 'departed';
      vehicle.slot = null;
      this.emit({ type: 'vehicleDeparted', vehicleId: vehicle.id, slot: departedSlot });
    }

    this.evaluateAfterMutation();
    return true;
  }

  settle(): void {
    // eslint-disable-next-line no-empty -- run step() to a fixed point
    while (this.step()) {}
  }

  setUnlockedSlots(n: number): void {
    if (!Number.isInteger(n) || n < FREE_SLOTS || n > TOTAL_SLOTS) {
      throw new Error(`sim: setUnlockedSlots(${n}) out of range [${FREE_SLOTS}, ${TOTAL_SLOTS}]`);
    }
    this.unlockedSlotsCount = n;
    this.emit({ type: 'slotsUnlocked', unlockedSlots: n });
    this.reevaluateEscape();
  }

  canApplyBooster(kind: BoosterKind): boolean {
    if (this.simStatus === 'won') return false;
    switch (kind) {
      case 'sort':
        // "Applicable" means "would have a real effect", not merely
        // "there is a queue" — stuck's own precondition (rule 7) already
        // guarantees a non-empty queue, so a bare queueEntries.length > 0
        // check would make sort's canApplyBooster true throughout every
        // stuck episode regardless of whether reordering could help,
        // making "all 3 canApplyBooster false" structurally unreachable
        // and app.ts's lost-condition precondition unsatisfiable (found by
        // Lane D). Sort can only make progress if some queue entry's color
        // matches a currently-parked vehicle — that's the same predicate
        // isDeadlocked() checks against the queue *front* specifically,
        // widened here to the whole queue (sort moves entries out of
        // order, so a match anywhere is reachable, not just at index 0).
        return this.hasSortableMatch();
      case 'remix':
        // Kept as "at least one parked vehicle" (not narrowed further):
        // a successful remix is verified to guarantee a win before it
        // commits (tryApplyRemix), so as long as there's something to
        // recolor it is always a genuine, real escape attempt — unlike
        // sort, there's no cheap-to-check "would this specific reroll
        // help" predicate short of actually attempting the reroll+verify,
        // which is exactly what applyBooster('remix') does.
        return remixTargets(this.snapshot()).length > 0;
      case 'remove':
        // Same "real effect" principle as sort (quality-review finding,
        // design-acknowledged limitation): remove trims capacity-worth of
        // matching-color entries from the *tail* of the queue and never
        // touches the front or any parked vehicle's color, so it can never
        // change whether rule 7's condition (front doesn't match any
        // parked color) holds — it structurally cannot resolve a stuck
        // episode. While genuinely stuck, remove therefore has no real
        // effect on the thing that matters (getting unstuck), so this
        // returns false regardless of getRemoveTargets(); outside of
        // 'stuck' it's still a legitimate proactive move (shrinking future
        // demand), gated only by "is there a lot vehicle to remove". This
        // also makes app.ts's hasAffordableEscape (3-boosters-inapplicable
        // check) naturally consistent — a still-stuck sim can no longer
        // report remove as an available-but-useless out.
        return this.simStatus !== 'stuck' && this.getRemoveTargets().length > 0;
    }
  }

  /** Does any queue entry (anywhere, not just the front) share a color
   * with a currently-parked vehicle? Shared by canApplyBooster('sort')
   * and tryApplySort — sorting can only make progress when this holds. */
  private hasSortableMatch(): boolean {
    const parkedColors = new Set(this.vehiclesList.filter((v) => v.zone === 'slot').map((v) => v.color));
    return this.queueEntries.some((e) => parkedColors.has(e.color));
  }

  getRemoveTargets(): number[] {
    return this.vehiclesList.filter((v) => v.zone === 'lot').map((v) => v.id);
  }

  applyBooster(kind: BoosterKind, arg?: number, budget?: VerifyBudget): boolean {
    const effectiveBudget = budget ?? DEFAULT_RUNTIME_BUDGET;
    switch (kind) {
      case 'sort':
        return this.tryApplySort(effectiveBudget);
      case 'remix':
        return this.tryApplyRemix(effectiveBudget);
      case 'remove':
        return this.tryApplyRemove(arg, effectiveBudget);
    }
  }

  restart(): void {
    this.rng.seek(0);
    this.vehiclesList = this.level.vehicles.map((v) => ({
      ...v,
      anchor: [...v.anchor] as [number, number],
      zone: 'lot',
      slot: null,
      boarded: 0,
    }));
    this.slotsList = Array.from({ length: TOTAL_SLOTS }, (_, i) => ({ index: i, occupantVehicleId: null }));
    this.queueEntries = this.level.queue.map((color, i) => ({ id: i, color }));
    this.passengersList = [];
    this.simStatus = 'playing';
    this.occupancy = buildOccupancy(
      this.vehiclesList.map((v) => ({ id: v.id, anchor: v.anchor, dir: v.dir, length: LENGTH[v.kind] })),
    );
    // unlockedSlotsCount is deliberately NOT reset (N6, sim-api.ts contract).
  }

  // -------------------------------------------------------------------
  // Internal helpers
  // -------------------------------------------------------------------

  private emit(event: SimEvent): void {
    const seq = this.nextSeq++;
    this.onEvent?.({ seq, event });
  }

  private findFreeSlot(): number | null {
    for (let i = 0; i < this.unlockedSlotsCount; i++) {
      if (this.slotsList[i]!.occupantVehicleId === null) return i;
    }
    return null;
  }

  private isDeadlocked(): boolean {
    const active = this.slotsList.slice(0, this.unlockedSlotsCount);
    if (active.length === 0 || !active.every((s) => s.occupantVehicleId !== null)) return false;
    const front = this.queueEntries[0];
    if (front === undefined) return false;
    return !this.vehiclesList.some((v) => v.zone === 'slot' && v.color === front.color);
  }

  /** Used after tap()/step() — win/stuck each fire at most once per episode
   * (won is terminal; stuck can only be re-entered via reevaluateEscape's
   * playing/stuck toggling after an escape attempt). */
  private evaluateAfterMutation(): void {
    if (this.simStatus === 'won') return;
    if (this.queueEntries.length === 0) {
      this.simStatus = 'won';
      this.emit({ type: 'win' });
      return;
    }
    if (this.simStatus === 'playing' && this.isDeadlocked()) {
      this.simStatus = 'stuck';
      this.emit({ type: 'stuck' });
    }
  }

  /** Used after setUnlockedSlots()/applyBooster() — the two escape paths
   * (R9) — which, unlike tap()/step(), must be able to move status back
   * from 'stuck' to 'playing'. */
  private reevaluateEscape(): void {
    if (this.simStatus === 'won') return;
    if (this.queueEntries.length === 0) {
      this.simStatus = 'won';
      this.emit({ type: 'win' });
      return;
    }
    if (this.isDeadlocked()) {
      if (this.simStatus !== 'stuck') {
        this.simStatus = 'stuck';
        this.emit({ type: 'stuck' });
      }
    } else {
      this.simStatus = 'playing';
    }
  }

  /** Builds an independent scratch Sim pre-loaded with the given candidate
   * vehicles/queue (same class, so private field access across instances is
   * allowed) — used to verify a hypothetical post-booster state without
   * mutating `this`. Status starts 'won' iff the candidate queue is already
   * empty, else 'playing' — never pre-seeded as 'stuck' even if the
   * candidate happens to satisfy rule 7's condition, since the scratch run
   * itself IS the "can we still make progress" check and must not
   * short-circuit before solveFromSim gets a chance to try (a candidate
   * that looks stuck by rule 7 but has no lot vehicles left able to tap is
   * still correctly caught by solveFromSim's own "no candidate tappable"
   * fallback either way).
   *
   * M2 fix (quality-review finding): this used to hardcode 'playing'
   * unconditionally, even for a candidate whose queue is ALREADY empty (the
   * exact shape produced by e.g. a remove() that finishes the level) — an
   * empty queue means step()'s very first line (`front === undefined`)
   * returns false immediately without ever reaching evaluateAfterMutation's
   * win check, so solveFromSim's settleWithSampling() pass was a silent
   * no-op and the outer loop then hit its "no lot vehicles left" branch and
   * reported the candidate unsolvable — misclassifying an already-won
   * candidate as a dead end, which meant a remove that would finish the
   * level was always rejected. */
  private buildCandidateSim(vehicles: readonly VehicleRuntime[], queueEntries: readonly QueueEntry[]): Sim {
    const scratch = new Sim(this.level, { unlockedSlots: this.unlockedSlotsCount, seed: this.seed });
    scratch.vehiclesList = vehicles.map((v) => ({ ...v, anchor: [...v.anchor] as [number, number] }));
    scratch.queueEntries = queueEntries.map((e) => ({ ...e }));
    scratch.simStatus = queueEntries.length === 0 ? 'won' : 'playing';
    scratch.slotsList = scratch.slotsList.map((s, i) => {
      const occupant = scratch.vehiclesList.find((v) => v.zone === 'slot' && v.slot === i);
      return { index: i, occupantVehicleId: occupant ? occupant.id : null };
    });
    scratch.occupancy = buildOccupancy(
      scratch.vehiclesList
        .filter((v) => v.zone === 'lot')
        .map((v) => ({ id: v.id, anchor: v.anchor, dir: v.dir, length: LENGTH[v.kind] })),
    );
    return scratch;
  }

  /** Independent PRNG positioned at the same cursor as `this.rng`, used to
   * draw trial values (remix reroll candidates) without consuming the real
   * cursor — only committed (via this.rng.seek) on success, so a failed
   * remix leaves rngCursor byte-for-byte unchanged (N5). */
  private makeScratchRng(): RngLike {
    const scratch = mulberry32(this.seed);
    scratch.seek(this.rng.cursor);
    return scratch;
  }

  /** `level.policies[0]` when `this.level` happens to carry verify
   * provenance (a CuratedLevelRecord — the curated-50/generated case), used
   * as verifyAgainstSim's first-attempt hint (R2, plan §4 M1-T6/T7): a
   * level that needed a non-greedy policy to verify originally is likely to
   * benefit from trying that same policy first when re-verifying a
   * booster-transformed candidate derived from it, rather than always
   * paying for a greedy attempt first. `LevelData` itself has no
   * `policies` field (it's CuratedLevelRecord-only), so this is a runtime
   * check, not just a type-level one — plain LevelData falls through to
   * verifyAgainstSim's own default ('greedy'). */
  private firstPolicyHint(): PolicyId | undefined {
    return (this.level as Partial<CuratedLevelRecord>).policies?.[0];
  }

  private tryApplySort(budget: VerifyBudget): boolean {
    if (this.simStatus === 'won') return false;
    // No matching entry anywhere in the queue => reordering is a no-op
    // (every possible permutation leaves the front unable to board) —
    // reject immediately rather than spending a verify() budget on an
    // unchanged state (mirrors canApplyBooster('sort')'s predicate, N5's
    // "no effect" spirit).
    if (!this.hasSortableMatch()) return false;
    const parkedColors = new Set(this.vehiclesList.filter((v) => v.zone === 'slot').map((v) => v.color));
    const matching = this.queueEntries.filter((e) => parkedColors.has(e.color));
    const nonMatching = this.queueEntries.filter((e) => !parkedColors.has(e.color));
    const candidateQueue = [...matching, ...nonMatching];

    const result = verifyAgainstSim(
      () => this.buildCandidateSim(this.vehiclesList, candidateQueue),
      this.level,
      budget,
      this.firstPolicyHint(),
    );
    if (!result.accepted) return false;

    this.queueEntries = candidateQueue;
    this.emit({ type: 'queueChanged', reason: 'sort', queue: this.queueEntries.map((e) => e.color) });
    this.reevaluateEscape();
    return true;
  }

  private tryApplyRemove(arg: number | undefined, budget: VerifyBudget): boolean {
    if (this.simStatus === 'won') return false;
    // Mirrors canApplyBooster('remove')'s "no real effect while stuck"
    // rule — reject immediately rather than spending a verify() budget
    // confirming what's already structurally guaranteed: remove never
    // touches the front of the queue or any parked vehicle's color, so it
    // cannot change whether rule 7's stuck condition holds.
    if (this.simStatus === 'stuck') return false;
    if (arg === undefined) return false;
    const target = this.vehiclesList.find((v) => v.id === arg && v.zone === 'lot');
    if (!target) return false;

    const cap = CAPACITY[target.kind];
    const candidateQueue = this.queueEntries.slice();
    let removed = 0;
    for (let i = candidateQueue.length - 1; i >= 0 && removed < cap; i--) {
      if (candidateQueue[i]!.color === target.color) {
        candidateQueue.splice(i, 1);
        removed++;
      }
    }
    // Conservation invariant (see rules.ts CAPACITY/LENGTH context): a lot
    // vehicle that has never boarded anyone can never have more than
    // capacity(color) already consumed by other same-color vehicles, so the
    // queue always holds >= cap matching entries here. Guarded defensively
    // anyway rather than assumed.
    if (removed < cap) return false;

    const candidateVehicles = this.vehiclesList.map((v) =>
      v.id === target.id ? { ...v, zone: 'removed' as const, slot: null } : v,
    );

    const result = verifyAgainstSim(
      () => this.buildCandidateSim(candidateVehicles, candidateQueue),
      this.level,
      budget,
      this.firstPolicyHint(),
    );
    if (!result.accepted) return false;

    for (const [c, r] of cellsOf(target.anchor, target.dir, LENGTH[target.kind])) this.occupancy.delete(cellKey(c, r));
    this.vehiclesList = candidateVehicles;
    this.queueEntries = candidateQueue;
    this.emit({ type: 'vehicleRemoved', vehicleId: target.id });
    this.emit({ type: 'queueChanged', reason: 'remove', queue: this.queueEntries.map((e) => e.color) });
    this.reevaluateEscape();
    return true;
  }

  private tryApplyRemix(budget: VerifyBudget): boolean {
    if (this.simStatus === 'won') return false;
    const targets = remixTargets(this.snapshot());
    if (targets.length === 0) return false;

    const scratchRng = this.makeScratchRng();
    const firstPolicy = this.firstPolicyHint();
    const frontColor = this.queueEntries[0]?.color;

    // C2 fix (quality-review finding — real-world remix success was 0/372
    // on the curated 50, and remained 0/372 even at a 270-solve offline
    // budget: not a budget/luck problem, a balance problem). Recoloring a
    // parked vehicle changes how much of the level's TOTAL remaining
    // capacity is available for its old color vs. its new one. Levels here
    // are tightly balanced (queue length == sum of ALL vehicle capacities,
    // no slack anywhere) — a naive "recolor everyone uniform-random"
    // reassignment (or even "front's color -> one random target, random
    // for the rest") almost always strands some other color's remaining
    // demand with too little supply, or over-supplies a color and
    // permanently parks a vehicle that can never fill (and never departs,
    // eating a slot forever) — both make full winnability impossible
    // regardless of solve budget, which is exactly the 0% this reproduced.
    //
    // A reassignment is *safe* for the color a target currently holds iff
    // the rest of the level's remaining capacity in that color (i.e. not
    // counting this target) still covers the remaining queue demand for
    // it — moving this target away can't strand anyone. Only targets
    // passing that check are candidates to receive the front's color;
    // every other target is left at its current color rather than also
    // randomized, since an untouched target can't newly break balance.
    const remainingCapacityByColor = new Map<ColorId, number>();
    const targetRemainingCapacity = new Map<number, number>();
    for (const v of this.vehiclesList) {
      if (v.zone !== 'lot' && v.zone !== 'slot') continue;
      const remainingCap = CAPACITY[v.kind] - v.boarded;
      remainingCapacityByColor.set(v.color, (remainingCapacityByColor.get(v.color) ?? 0) + remainingCap);
      if (targets.includes(v.id)) targetRemainingCapacity.set(v.id, remainingCap);
    }
    const demandByColor = new Map<ColorId, number>();
    for (const e of this.queueEntries) demandByColor.set(e.color, (demandByColor.get(e.color) ?? 0) + 1);

    const safeTargets = targets.filter((id) => {
      const v = this.vehiclesList.find((x) => x.id === id)!;
      const ownCap = targetRemainingCapacity.get(id) ?? 0;
      const restCapacity = (remainingCapacityByColor.get(v.color) ?? 0) - ownCap;
      const demand = demandByColor.get(v.color) ?? 0;
      return restCapacity >= demand;
    });
    // If nothing is strictly safe (every target's color is exactly
    // cornered, as in the example above), fall back to trying all targets
    // anyway — verify() is still the final, authoritative gate (P2); this
    // is only a heuristic for which attempts are worth spending budget on.
    const candidatePool = safeTargets.length > 0 ? safeTargets : targets;

    let solvesUsed = 0;
    for (let attempt = 0; attempt < REMIX_MAX_REROLLS && solvesUsed < budget.maxSolves; attempt++) {
      const recolor = new Map<number, ColorId>();
      if (frontColor !== undefined && candidatePool.length > 0) {
        // Cycle deterministically through the candidate pool for the first
        // full pass (attempt < candidatePool.length): a random pick from a
        // small (often size-1) pool would otherwise waste whole attempts
        // re-trying the exact same single-target reassignment. Once every
        // candidate has had its solo turn, later attempts additionally
        // perturb one more *safe* target (never a cornered one) to a fresh
        // random color, exploring 2-change combinations before giving up.
        const luckyTarget = candidatePool[attempt % candidatePool.length]!;
        recolor.set(luckyTarget, frontColor);
        if (attempt >= candidatePool.length && safeTargets.length > 1) {
          const extra = safeTargets[randInt(scratchRng, 0, safeTargets.length)]!;
          if (extra !== luckyTarget) recolor.set(extra, randInt(scratchRng, 0, this.colorCount) as ColorId);
        }
      } else {
        // No queue left (shouldn't normally coincide with 'stuck', but
        // stay well-defined) or genuinely nothing to reassign -- still
        // draw one value so scratchRng's cursor stays deterministic across
        // attempts regardless of which branch ran.
        randInt(scratchRng, 0, this.colorCount);
      }
      const candidateVehicles = this.vehiclesList.map((v) =>
        recolor.has(v.id) ? { ...v, color: recolor.get(v.id)! } : v,
      );
      // Route through verifyAgainstSim (respecting budget.policies and the
      // level.policies[0] hint, D3 fix) instead of a raw single greedy
      // solveFromSim call — a raw greedy-only check ignored budget.policies
      // entirely, so even an offline caller passing { policies: 'all' }
      // never got 8-policy escalation on a given recoloring and would
      // over-reject recolorings that were only provably winnable via a
      // non-greedy policy. The remaining budget shrinks across the WHOLE
      // reroll loop (not reset per attempt), so this stays within
      // budget.maxSolves overall exactly as before.
      const remainingBudget: VerifyBudget = {
        policies: budget.policies,
        maxSolves: budget.maxSolves - solvesUsed,
        maxMs: budget.maxMs,
      };
      const result = verifyAgainstSim(
        () => this.buildCandidateSim(candidateVehicles, this.queueEntries),
        this.level,
        remainingBudget,
        firstPolicy,
      );
      solvesUsed += result.attempts;
      if (result.accepted) {
        this.rng.seek(scratchRng.cursor);
        this.vehiclesList = candidateVehicles;
        for (const [id, color] of recolor) this.emit({ type: 'vehicleRecolored', vehicleId: id, color });
        this.emit({ type: 'queueChanged', reason: 'remix', queue: this.queueEntries.map((e) => e.color) });
        this.reevaluateEscape();
        return true;
      }
    }
    // All rerolls (or the shared budget) exhausted — this.rng untouched, so
    // rngCursor stays exactly where it was (N5).
    return false;
  }
}

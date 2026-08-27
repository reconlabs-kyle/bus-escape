// Shared type contract for the core simulation domain. Frozen at W1-T1 (see
// .omc/plans/ralplan-bus-escape-web-game.md §4 W1-T1) — every lane (core
// sim, render, game bridge, UI, level pipeline) depends on this file, so
// changes after Wave 1 ripple everywhere. Extend, don't break.
//
// This file declares data shapes only — no logic, no three/gsap/DOM
// references (src/core/** is renderer-independent, see rules.ts P1).

// ---------------------------------------------------------------------------
// Primitives (spec T1/T3)
// ---------------------------------------------------------------------------

/** Fixed exit direction a vehicle's arrow points. */
export type Dir = 'N' | 'S' | 'E' | 'W';

/** Palette index, 0..7 (8 colors max — see rules.MAX_COLORS). */
export type ColorId = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

/** Logical vehicle kind. Capacity/length per kind live in rules.ts. */
export type VehicleKind = 'car' | 'shortBus' | 'longBus';

// ---------------------------------------------------------------------------
// Level input (spec T3) — pure simulation input, no generator/solver metadata
// ---------------------------------------------------------------------------

export interface VehicleDef {
  id: number;
  kind: VehicleKind;
  color: ColorId;
  dir: Dir;
  /** Grid coordinates of the rear-most occupied cell. */
  anchor: [number, number];
  /** Cosmetic-only micro rotation (render layer); never affects rules. */
  tiltDeg?: number;
}

export interface LevelData {
  id: number;
  seed?: number;
  grid: {
    w: number;
    h: number;
    /** Row-major bitstring mask; absent = full rectangular grid. */
    mask?: string;
  };
  vehicles: VehicleDef[];
  /** Spawn order, front = index 0. length === Σ VehicleDef capacity. */
  queue: ColorId[];
  freeSlots: number;
  /** 1..10, generator/report-derived. */
  difficulty: number;
}

/**
 * `levels.json` entry shape (curated 50 + endless output). Extends the pure
 * `LevelData` simulation input with generator/solver provenance metadata —
 * kept out of `LevelData` itself so `new Sim(level, ...)` never depends on
 * fields only the offline pipeline produces (ADR-3, C1′; AC#1 field list).
 */
export interface CuratedLevelRecord extends LevelData {
  verified: boolean;
  /** How many of the 9 verify policies solved this level (1..9). */
  solvedByCount: number;
  /** G2 primary metric — mean win rate of the greedy-mismatch random bot. */
  randomWinRate: number;
  /** Winning tap sequence (vehicle ids, in tap order) — the policy that
   * produced this is `policies[0]`. Replayed by test/app.headless.test.ts
   * and reused as the runtime booster-reverify first attempt (R2). */
  taps: number[];
  /** Verify policies that solved this level, `policies[0]` first. */
  policies: PolicyId[];
}

// ---------------------------------------------------------------------------
// Save data (spec T3)
// ---------------------------------------------------------------------------

export interface SaveData {
  v: 1;
  level: number;
  coins: number;
  boosters: { sort: number; remix: number; remove: number };
  unlockedSlots: number;
}

// ---------------------------------------------------------------------------
// Runtime simulation state (W1-T1 frozen contract)
// ---------------------------------------------------------------------------

/** Core never sets 'lost' — deciding that is game/app.ts's job (see
 * sim-api.ts contract note 2 and AC#4). */
export type SimStatus = 'playing' | 'stuck' | 'won';

export type TapResult =
  /** Vehicle exited and parked. */
  | 'exited'
  /** Ray path blocked by another vehicle — bump, state unchanged. */
  | 'blocked'
  /** Vehicle could exit but no free slot is available — bump + slot highlight. */
  | 'noSlot'
  /** Invalid tap (unknown/already-gone vehicleId, or sim not 'playing'). */
  | 'rejected';

export type BoosterKind = 'sort' | 'remix' | 'remove';

/** The 9-policy verify set collapses to 6 ids; the 4 "random" instances are
 * distinguished by `policySeed` in solver.solve(), not by a separate id. */
export type PolicyId =
  | 'greedy'
  | 'capacityFirst'
  | 'queueColorFirst'
  | 'depthFirst'
  | 'farthestFirst'
  | 'random';

/** Verification budget — offline paths use `'all'`, runtime (booster
 * reverify, endless generation) uses `'greedyFirst'` with a low ceiling
 * (§2.3 axis D, R8). */
export interface VerifyBudget {
  policies: 'all' | 'greedyFirst';
  maxSolves: number;
  maxMs: number;
}

/** Where a vehicle currently is. `slot` is meaningful iff `zone === 'slot'`,
 * null otherwise — flattened (not a discriminated union) so imperative sim
 * code and deep-equal snapshot comparisons stay simple. */
export type VehicleZone = 'lot' | 'slot' | 'departed' | 'removed';

export interface VehicleRuntime extends VehicleDef {
  zone: VehicleZone;
  /** Slot index iff zone === 'slot', else null. */
  slot: number | null;
  /** Passengers currently seated, 0..rules.CAPACITY[kind]. */
  boarded: number;
}

export interface SlotState {
  /** 0..rules.TOTAL_SLOTS-1. Positions are fixed regardless of lock state;
   * lock state itself is derived from SimState.unlockedSlots, not stored
   * per-slot (single source of truth). */
  index: number;
  occupantVehicleId: number | null;
}

/** Only passengers that have left the abstract color queue (i.e. boarding
 * has been decided — walking to / seated in a vehicle) get an entry here.
 * Passengers still waiting are represented purely as colors in
 * `SimState.queue`; the core has no time/animation concept (P1), so there
 * is no separate "walking" duration to model — that is a render/bridge
 * concern layered on top of the `passengerBoarded` event. */
export interface PassengerState {
  id: number;
  color: ColorId;
  vehicleId: number;
  slot: number;
  seatIndex: number;
}

/**
 * Deterministic snapshot target — deep-clone-safe, no functions, no `seq`
 * (that is a delivery-envelope concern, see events.ts SimEmission).
 */
export interface SimState {
  vehicles: VehicleRuntime[];
  slots: SlotState[];
  /** Colors not yet boarded, FIFO order, front = index 0. */
  queue: ColorId[];
  passengers: PassengerState[];
  remaining: number;
  status: SimStatus;
  /** 4..7. Preserved across restart() (N6) — see sim-api.ts contract note 2. */
  unlockedSlots: number;
  /** PRNG consumption cursor (P4) — part of the deterministic snapshot so
   * replay/restart semantics are well-defined. */
  rngCursor: number;
}

// Single source of truth for every staging/animation-duration constant (plan
// §4 M3-T2, spec T5 line 163). src/game/bridge.ts, src/game/anim.ts, and
// src/render/effects.ts (helicopter timeline) all read from here — a pacing
// pass should only ever touch this file, never a literal duration buried in
// a GSAP call site.
//
// Deliberately renderer-independent (no three/gsap import) so it can be unit
// tested and reasoned about as plain numbers; test/render.budget.test.ts
// checks the helicopter effect's timeline duration against
// TIMINGS.helicopterPickup.

/** Tap-on-a-blocked-vehicle bump: forward nudge then return, spec T5 line
 * 163 ("0.15s 전진 6%+복귀"). `forwardRatio` is the fraction of the vehicle's
 * own length the nudge travels forward before springing back. */
export const TIMINGS = {
  tapBumpDuration: 0.15,
  tapBumpForwardRatio: 0.06,

  /** Exit drive (spline path out of the lot), length-proportional — spec T5
   * line 163 ("0.8~1.2s"). Use `exitDriveDuration(lengthCells)` rather than
   * these bounds directly. */
  exitDriveMin: 0.8,
  exitDriveMax: 1.2,

  /** Diagonal parking snap + dust puff on arrival at a slot. */
  parkSnap: 0.2,

  /** Per-passenger boarding: walk from the queue plaza to the vehicle +
   * jump-seat landing. Also reused by bridge.ts as the FIFO queue-exit
   * stagger (spec: "탑승 1명당 0.25s 도보+점프 착석" / plan §4 M3-T2: "큐
   * 이탈 시작 시각만 1명당 0.25s 스태거") — same figure, two call sites. */
  boardWalkPerPassenger: 0.25,
  queueExitStagger: 0.25,

  /** Full vehicle departs once its capacity is reached: smoke trail +
   * acceleration out of its slot. */
  fullDeparture: 0.9,

  /** Remove booster (helicopter) pickup sequence: descend -> pickup ->
   * ascend, spec line 163 / T5 line 161 ("1.2s"). */
  helicopterPickup: 1.2,

  /** Stuck-state shake feedback on the lot. */
  stuckShake: 0.4,

  /** Win confetti burst. */
  winConfetti: 1.2,
} as const;

const CAR_OR_SHORT_BUS_LENGTH = 2;
const LONG_BUS_LENGTH = 3;

/**
 * Exit-drive duration for a vehicle occupying `lengthCells` grid cells
 * (rules.LENGTH[kind] — 2 for car/shortBus, 3 for longBus), linearly
 * interpolated between TIMINGS.exitDriveMin (length 2) and .exitDriveMax
 * (length 3). Clamped so out-of-range lengths degrade gracefully rather than
 * extrapolating.
 */
export function exitDriveDuration(lengthCells: number): number {
  const clamped = Math.min(LONG_BUS_LENGTH, Math.max(CAR_OR_SHORT_BUS_LENGTH, lengthCells));
  const t = (clamped - CAR_OR_SHORT_BUS_LENGTH) / (LONG_BUS_LENGTH - CAR_OR_SHORT_BUS_LENGTH);
  return TIMINGS.exitDriveMin + t * (TIMINGS.exitDriveMax - TIMINGS.exitDriveMin);
}

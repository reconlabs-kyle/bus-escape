// Per-event GSAP timeline factories (plan §4 M3-T2). Pure "what does this
// event look like as a sequence of RendererPort calls over time" — building
// blocks bridge.ts appends onto its per-resource timelines. Deliberately
// ignorant of resource keys/epoch/mode bookkeeping (bridge.ts's job); every
// function here just appends tweens/calls onto a gsap.core.Timeline the
// caller already owns, reading every duration from timings.ts (the single
// pacing source — plan §4 M3-T2 header) so a pacing pass never needs to
// touch this file's call sites.

import type gsap from 'gsap';
import type { RendererPort } from './renderer-port';
import { getPointAt, getTangentAt, type RoutePlan } from './routing';
import { exitDriveDuration, TIMINGS } from './timings';
import type { WorldPoint } from '../render/layout';

/** Drives `vehicleId` along `route` from t=0 to t=1, sampling position +
 * heading every frame via setVehicleTransform. Duration is length-
 * proportional (timings.exitDriveDuration). Ends exactly at the route's
 * final point/heading (the slot's diagonal-approach pose) — appendParkSnap
 * relies on this so it never needs to reposition the vehicle itself. */
export function appendExitDrive(
  tl: gsap.core.Timeline,
  renderer: RendererPort,
  vehicleId: number,
  route: RoutePlan,
  lengthCells: number,
): void {
  const proxy = { t: 0 };
  tl.to(proxy, {
    t: 1,
    duration: exitDriveDuration(lengthCells),
    ease: 'power1.inOut',
    onUpdate: () => {
      renderer.setVehicleTransform(vehicleId, getPointAt(route, proxy.t), getTangentAt(route, proxy.t));
    },
  });
}

/** Settle beat after an exit-drive: the vehicle is already at its final
 * parked pose (appendExitDrive's last frame), so this just holds for
 * timings.parkSnap and fires the open-top transition + dust puff at the
 * start of that hold. */
export function appendParkSnap(tl: gsap.core.Timeline, renderer: RendererPort, vehicleId: number, slotPos: WorldPoint): void {
  tl.to(
    {},
    {
      duration: TIMINGS.parkSnap,
      onStart: () => {
        renderer.setVehicleParked(vehicleId, true);
        renderer.playEffect('dust', slotPos);
      },
    },
  );
}

/**
 * Blocked/no-slot tap feedback (spec T5 line 163: forward-nudge-and-return).
 * Owns the FULL position tween itself (setVehicleTransform, triangle-wave
 * forward-then-back) rather than delegating to renderer.bumpVehicle's own
 * timeline — bumpVehicle is still fired once at the start as a cosmetic hook
 * for the renderer to layer extra flourish onto, but the actual motion runs
 * on the CALLER's timeline so it's tracked/epoch-guarded/killable by bridge
 * like every other animation (a renderer-owned untracked timeline here would
 * keep animating a vehicle after bridge.clear(), see plan §5 R5 staleness).
 */
export function appendBump(
  tl: gsap.core.Timeline,
  renderer: RendererPort,
  vehicleId: number,
  restPos: WorldPoint,
  headingRad: number,
  forwardDistance: number,
): void {
  const dx = Math.sin(headingRad) * forwardDistance;
  const dz = Math.cos(headingRad) * forwardDistance;
  const proxy = { t: 0 };
  tl.to(proxy, {
    t: 1,
    duration: TIMINGS.tapBumpDuration,
    ease: 'power1.inOut',
    onStart: () => renderer.bumpVehicle(vehicleId),
    onUpdate: () => {
      // Triangle wave: forward across the first half, back across the
      // second — peaks at t=0.5 (full forwardRatio offset), returns to 0.
      const k = proxy.t <= 0.5 ? proxy.t * 2 : (1 - proxy.t) * 2;
      renderer.setVehicleTransform(vehicleId, { x: restPos.x + dx * k, y: restPos.y, z: restPos.z + dz * k }, headingRad);
    },
    onComplete: () => renderer.setVehicleTransform(vehicleId, restPos, headingRad),
  });
}

/** Full-vehicle departure: smoke trail at the slot, then removeVehicle once
 * the departure beat completes. */
export function appendDeparture(tl: gsap.core.Timeline, renderer: RendererPort, vehicleId: number, fromPos: WorldPoint): void {
  tl.to(
    {},
    {
      duration: TIMINGS.fullDeparture,
      onStart: () => renderer.playEffect('smokeTrail', fromPos),
      onComplete: () => renderer.removeVehicle(vehicleId),
    },
  );
}

/** Remove-booster (helicopter) pickup: the descend/pickup/ascend visual
 * itself lives in renderer.playEffect('helicopterPickup', ...) (effects.ts's
 * buildHelicopterTimeline runs independently inside the renderer); this
 * fires it and removes the vehicle at the pickup phase's midpoint (the
 * effect's own 40/20/40% split puts "pickup" there — see effects.ts). */
export function appendHelicopterRemoval(tl: gsap.core.Timeline, renderer: RendererPort, vehicleId: number, atPos: WorldPoint): void {
  tl.to(
    {},
    {
      duration: TIMINGS.helicopterPickup * 0.5,
      onStart: () => renderer.playEffect('helicopterPickup', atPos),
    },
  );
  tl.call(() => renderer.removeVehicle(vehicleId));
  tl.to({}, { duration: TIMINGS.helicopterPickup * 0.5 });
}

/**
 * One passenger's queue-plaza-to-seat walk, placed on the CALLER's timeline
 * at an explicit absolute `startOffset` (not sequential `+=0`) — this is
 * what lets bridge.ts stagger only the queue-exit START time
 * (timings.queueExitStagger) while every walk itself still runs in parallel
 * with its neighbors (plan §4 M3-T2: "도보~착석은 병렬").
 */
export function appendPassengerWalk(
  tl: gsap.core.Timeline,
  renderer: RendererPort,
  passengerId: number,
  fromPos: WorldPoint,
  toPos: WorldPoint,
  startOffset: number,
): void {
  const proxy = { t: 0 };
  tl.to(
    proxy,
    {
      t: 1,
      duration: TIMINGS.boardWalkPerPassenger,
      ease: 'power1.out',
      onUpdate: () => {
        renderer.setPassengerTransform(
          passengerId,
          {
            x: fromPos.x + (toPos.x - fromPos.x) * proxy.t,
            y: 0,
            z: fromPos.z + (toPos.z - fromPos.z) * proxy.t,
          },
          0,
        );
      },
    },
    startOffset,
  );
}

// Event bridge (plan §4 M3-T2, axis B, ADR-2). Sim emits events only; this
// routes each one onto a per-resource GSAP timeline (vehicle:{id}/slot:{i}/
// queue/global — different keys play in parallel, same key serializes),
// exposes isBusy(vehicleId)/isSlotBusy(i) for resource-scoped input gating
// (continuous taps across different vehicles stay allowed), and separates
// the time axis into 3 modes so the same event-handling logic works for
// real playback, gate-time fast-forward, and headless batch replay.
//
// Resource-lock lifecycle: every animated sequence locks its resource key(s)
// exactly once, at the moment its GSAP timeline is CREATED (not on every
// append) and unlocks exactly once, in that timeline's onComplete — the
// vehicleExited->vehicleParked pair is the one case that appends across two
// separate handle() calls (sim emits them back-to-back synchronously from
// tap(), see sim.ts), tracked via `pendingVehicleTimeline` so the second
// call extends rather than re-locks the same timeline.
//
// Staleness (§5 R5(b), ADR-2 follow-ups): `clear()` kills every tracked
// timeline AND increments `epoch`. Every timeline's renderer calls are also
// routed through an epoch-captured proxy (`guardedRenderer`) so even a
// callback that somehow fires after kill() (GSAP doesn't normally fire
// onComplete on a killed tween, but this is defense in depth, per the plan's
// explicit epoch-not-seq design) is a silent no-op rather than a stale
// visual update. `reconcile()` is the R5(c) fallback only — the normal path
// is entirely event-driven (queueChanged/vehicleRecolored/vehicleRemoved/
// slotsUnlocked), never re-deriving from snapshot().

import gsap from 'gsap';
import type { ColorId, LevelData, SimState, VehicleDef, VehicleRuntime } from '../core/types';
import type { SimEmission, SimEvent } from '../core/events';
import { LENGTH, TOTAL_SLOTS } from '../core/rules';
import { VISIBLE_QUEUE } from '../core/tuning';
import type { BridgeMode, RendererPort } from './renderer-port';
import { buildExitRoute, dirHeading, vehicleCenterWorld, type RoutePlan } from './routing';
import { TIMINGS } from './timings';
import { appendBump, appendDeparture, appendExitDrive, appendHelicopterRemoval, appendParkSnap, appendPassengerWalk } from './anim';
import { buildSeatLayout } from '../render/vehicles';
import { slotWorld, spawnerWorld, type GridSpec, type WorldPoint } from '../render/layout';

export interface Bridge {
  readonly epoch: number;
  /** Captures level context (grid, vehicle static defs, initial queue) and
   * resets all per-level bookkeeping (kills tracks, bumps epoch) — call once
   * per level load, before the first `handle()`. */
  loadLevel(level: LevelData): void;
  handle(emission: SimEmission): void;
  isBusy(vehicleId: number): boolean;
  isSlotBusy(index: number): boolean;
  isAnyBusy(): boolean;
  /** Kills every tracked timeline and bumps `epoch` (R5(b): stale-timeline
   * defense on restart/loadLevel). When `reconcileSnapshot` is given, also
   * forces every renderer visual to match it synchronously afterward. */
  clear(reconcileSnapshot?: SimState): void;
  /** R5(c) fallback: forces every vehicle/slot/passenger/queue visual to
   * match `snapshot` synchronously, bypassing animation entirely. Not called
   * on the normal event-driven path (bridge.test.ts asserts this). */
  reconcile(snapshot: SimState): void;
  /** 'fastForward' mode only: manually advances the shared GSAP clock by
   * `seconds` (in small internal steps) via gsap.updateRoot — the real
   * timeline graph runs, just without waiting on the wall clock. No-op in
   * 'animated'/'immediate' modes. */
  advance(seconds: number): void;
  /** Fires once, after every currently-active resource track has drained,
   * following a 'win' or 'stuck' event (plan: "win/stuck의 UI 승격은 전 트랙
   * 소진 후"). Returns an unsubscribe function. */
  onSettled(cb: (kind: 'win' | 'stuck') => void): () => void;
}

interface SeatOffset {
  x: number;
  z: number;
}

function seatWorldOffset(kind: VehicleDef['kind'], seatIndex: number): SeatOffset {
  const layout = buildSeatLayout(kind);
  if (layout.length === 0) return { x: 0, z: 0 };
  const bench = layout[seatIndex % layout.length]!;
  return { x: bench.x, z: bench.z };
}

const FASTFORWARD_STEP_SECONDS = 1 / 60;

export function createBridge(renderer: RendererPort, mode: BridgeMode): Bridge {
  let epochValue = 0;
  let grid: GridSpec | undefined;
  let currentLevel: LevelData | undefined;
  let vehicleDefs = new Map<number, VehicleDef>();
  let queueMirror: ColorId[] = [];
  let queueExitCounter = 0;

  const busy = new Map<string, number>();
  const activeTimelines = new Set<gsap.core.Timeline>();
  const pendingVehicleTimeline = new Map<number, gsap.core.Timeline>();
  let queueTimeline: gsap.core.Timeline | undefined;
  let pendingSettleFns: Array<() => void> = [];
  const settledListeners = new Set<(kind: 'win' | 'stuck') => void>();
  // Baseline off gsap.globalTimeline.time() (the shared, process-wide global
  // timeline's own current rendered position), NOT gsap.ticker.time — the
  // ticker's clock freezes wherever it was when sleep() was called and never
  // advances again, while updateRoot() DOES move globalTimeline's position
  // forward. A new gsap.timeline() always anchors to globalTimeline's
  // CURRENT position when created; seeding virtualTime from a stale/frozen
  // ticker value (e.g. 0, for every bridge instance in a shared test
  // process) would make freshly created timelines start far in the future
  // relative to this bridge's own advance() calls, never appearing to
  // progress until virtualTime coincidentally caught back up.
  let virtualTime = mode === 'fastForward' ? gsap.globalTimeline.time() : 0;

  if (mode === 'fastForward' || mode === 'immediate') {
    gsap.ticker.sleep();
  } else {
    gsap.ticker.wake();
  }

  function lock(key: string): void {
    busy.set(key, (busy.get(key) ?? 0) + 1);
  }

  function unlock(key: string): void {
    const count = (busy.get(key) ?? 0) - 1;
    if (count <= 0) busy.delete(key);
    else busy.set(key, count);
    if (busy.size === 0 && pendingSettleFns.length > 0) {
      const fns = pendingSettleFns;
      pendingSettleFns = [];
      for (const fn of fns) fn();
    }
  }

  function trackTimeline(tl: gsap.core.Timeline): void {
    activeTimelines.add(tl);
  }

  /** Renderer proxy that no-ops every call once `epoch` has moved past
   * `capturedEpoch` — see module header's staleness note. */
  function guardedRenderer(capturedEpoch: number): RendererPort {
    return new Proxy(renderer, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          if (capturedEpoch !== epochValue) return undefined;
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
  }

  function requireGrid(): GridSpec {
    if (!grid) throw new Error('bridge: loadLevel(level) must be called before handling events');
    return grid;
  }

  function notifySettled(kind: 'win' | 'stuck'): void {
    const fire = (): void => {
      renderer.playEffect(kind === 'win' ? 'confetti' : 'stuckShake');
      for (const listener of settledListeners) listener(kind);
    };
    if (busy.size === 0) fire();
    else pendingSettleFns.push(fire);
  }

  // -------------------------------------------------------------------
  // Immediate-mode handling — direct end-state application, no GSAP at all
  // (isBusy() always false; used by AC#1's 50-level headless batch replay,
  // where per-event GSAP object overhead would matter at scale).
  // -------------------------------------------------------------------

  function handleImmediate(event: SimEvent): void {
    const g = requireGrid();
    switch (event.type) {
      case 'vehicleExited': {
        const def = vehicleDefs.get(event.vehicleId);
        const slotPos = slotWorld(event.slot, g);
        renderer.setVehicleTransform(event.vehicleId, slotPos, def ? dirHeading(def.dir) : 0);
        break;
      }
      case 'vehicleParked':
        renderer.setVehicleParked(event.vehicleId, true);
        renderer.playEffect('dust', slotWorld(event.slot, g));
        break;
      case 'vehicleBumped':
        renderer.bumpVehicle(event.vehicleId);
        break;
      case 'vehicleDeparted':
        renderer.removeVehicle(event.vehicleId);
        break;
      case 'vehicleRemoved':
        renderer.removeVehicle(event.vehicleId);
        break;
      case 'vehicleRecolored':
        renderer.setVehicleColor(event.vehicleId, event.color);
        break;
      case 'queueChanged':
        queueMirror = event.queue.slice();
        renderer.setQueueDisplay(queueMirror.slice(0, VISIBLE_QUEUE));
        break;
      case 'slotsUnlocked':
        for (let i = 0; i < TOTAL_SLOTS; i++) renderer.setSlotLocked(i, i >= event.unlockedSlots);
        break;
      case 'passengerBoarded': {
        queueMirror.shift();
        renderer.setQueueDisplay(queueMirror.slice(0, VISIBLE_QUEUE));
        renderer.spawnPassenger(event.passengerId, event.color);
        const def = vehicleDefs.get(event.vehicleId);
        const slotPos = slotWorld(event.slot, g);
        const seat = def ? seatWorldOffset(def.kind, event.seatIndex) : { x: 0, z: 0 };
        renderer.setPassengerTransform(event.passengerId, { x: slotPos.x + seat.x, y: 0, z: slotPos.z + seat.z }, 0);
        break;
      }
      case 'stuck':
        renderer.playEffect('stuckShake');
        for (const listener of settledListeners) listener('stuck');
        break;
      case 'win':
        renderer.playEffect('confetti');
        for (const listener of settledListeners) listener('win');
        break;
    }
  }

  // -------------------------------------------------------------------
  // Animated/fastForward-mode handling — real GSAP timelines.
  // -------------------------------------------------------------------

  function handleAnimated(event: SimEvent): void {
    const g = requireGrid();
    switch (event.type) {
      case 'vehicleExited': {
        const def = vehicleDefs.get(event.vehicleId);
        if (!def) return;
        const route: RoutePlan = buildExitRoute({
          anchor: def.anchor,
          dir: def.dir,
          lengthCells: LENGTH[def.kind],
          slotIndex: event.slot,
          grid: g,
        });
        const vehicleKey = `vehicle:${event.vehicleId}`;
        const slotKey = `slot:${event.slot}`;
        lock(vehicleKey);
        lock(slotKey);
        const capturedEpoch = epochValue;
        const tl = gsap.timeline({
          onComplete: () => {
            if (capturedEpoch !== epochValue) return;
            unlock(vehicleKey);
            unlock(slotKey);
          },
        });
        trackTimeline(tl);
        appendExitDrive(tl, guardedRenderer(capturedEpoch), event.vehicleId, route, LENGTH[def.kind]);
        pendingVehicleTimeline.set(event.vehicleId, tl);
        break;
      }
      case 'vehicleParked': {
        const slotPos = slotWorld(event.slot, g);
        const tl = pendingVehicleTimeline.get(event.vehicleId);
        pendingVehicleTimeline.delete(event.vehicleId);
        if (!tl) return; // defensive — normal path always sees vehicleExited first
        appendParkSnap(tl, guardedRenderer(epochValue), event.vehicleId, slotPos);
        break;
      }
      case 'vehicleBumped': {
        const vehicleKey = `vehicle:${event.vehicleId}`;
        lock(vehicleKey);
        const capturedEpoch = epochValue;
        const tl = gsap.timeline({
          onComplete: () => {
            if (capturedEpoch !== epochValue) return;
            unlock(vehicleKey);
          },
        });
        trackTimeline(tl);
        appendBump(tl, guardedRenderer(capturedEpoch), event.vehicleId);
        break;
      }
      case 'vehicleDeparted': {
        const slotPos = slotWorld(event.slot, g);
        const vehicleKey = `vehicle:${event.vehicleId}`;
        const slotKey = `slot:${event.slot}`;
        lock(vehicleKey);
        lock(slotKey);
        const capturedEpoch = epochValue;
        const tl = gsap.timeline({
          onComplete: () => {
            if (capturedEpoch !== epochValue) return;
            unlock(vehicleKey);
            unlock(slotKey);
          },
        });
        trackTimeline(tl);
        appendDeparture(tl, guardedRenderer(capturedEpoch), event.vehicleId, slotPos);
        break;
      }
      case 'vehicleRemoved': {
        const def = vehicleDefs.get(event.vehicleId);
        const pos: WorldPoint = def ? vehicleCenterWorld(def.anchor, def.dir, LENGTH[def.kind], g) : { x: 0, y: 0, z: 0 };
        const vehicleKey = `vehicle:${event.vehicleId}`;
        lock(vehicleKey);
        lock('global');
        const capturedEpoch = epochValue;
        const tl = gsap.timeline({
          onComplete: () => {
            if (capturedEpoch !== epochValue) return;
            unlock(vehicleKey);
            unlock('global');
          },
        });
        trackTimeline(tl);
        appendHelicopterRemoval(tl, guardedRenderer(capturedEpoch), event.vehicleId, pos);
        break;
      }
      case 'vehicleRecolored': {
        const vehicleKey = `vehicle:${event.vehicleId}`;
        lock(vehicleKey);
        const capturedEpoch = epochValue;
        const rp = guardedRenderer(capturedEpoch);
        const tl = gsap.timeline({
          onComplete: () => {
            if (capturedEpoch !== epochValue) return;
            unlock(vehicleKey);
          },
        });
        trackTimeline(tl);
        tl.to({}, { duration: TIMINGS.parkSnap, onStart: () => rp.setVehicleColor(event.vehicleId, event.color) });
        break;
      }
      case 'queueChanged':
        queueMirror = event.queue.slice();
        renderer.setQueueDisplay(queueMirror.slice(0, VISIBLE_QUEUE));
        break;
      case 'slotsUnlocked':
        for (let i = 0; i < TOTAL_SLOTS; i++) renderer.setSlotLocked(i, i >= event.unlockedSlots);
        break;
      case 'passengerBoarded': {
        queueMirror.shift();
        renderer.setQueueDisplay(queueMirror.slice(0, VISIBLE_QUEUE));
        renderer.spawnPassenger(event.passengerId, event.color);

        const def = vehicleDefs.get(event.vehicleId);
        const slotPos = slotWorld(event.slot, g);
        const seat = def ? seatWorldOffset(def.kind, event.seatIndex) : { x: 0, z: 0 };
        const seatPos: WorldPoint = { x: slotPos.x + seat.x, y: 0, z: slotPos.z + seat.z };
        const fromPos = spawnerWorld(g);
        const startOffset = queueExitCounter * TIMINGS.queueExitStagger;
        queueExitCounter++;

        const capturedEpoch = epochValue;
        let tl = queueTimeline;
        if (!tl) {
          lock('queue');
          tl = gsap.timeline({
            onComplete: () => {
              if (capturedEpoch !== epochValue) return;
              unlock('queue');
              queueTimeline = undefined;
              queueExitCounter = 0;
            },
          });
          trackTimeline(tl);
          queueTimeline = tl;
        }
        appendPassengerWalk(tl, guardedRenderer(capturedEpoch), event.passengerId, fromPos, seatPos, startOffset);
        break;
      }
      case 'stuck':
        notifySettled('stuck');
        break;
      case 'win':
        notifySettled('win');
        break;
    }
  }

  function doReconcile(snapshot: SimState): void {
    if (!grid) return;
    const g = grid;
    const byId = new Map<number, VehicleRuntime>(snapshot.vehicles.map((v) => [v.id, v]));
    for (const v of snapshot.vehicles) {
      if (v.zone === 'lot') {
        renderer.setVehicleTransform(v.id, vehicleCenterWorld(v.anchor, v.dir, LENGTH[v.kind], g), dirHeading(v.dir));
        renderer.setVehicleParked(v.id, false);
      } else if (v.zone === 'slot' && v.slot !== null) {
        renderer.setVehicleTransform(v.id, slotWorld(v.slot, g), dirHeading(v.dir));
        renderer.setVehicleParked(v.id, true);
      } else {
        renderer.removeVehicle(v.id);
        continue;
      }
      renderer.setVehicleColor(v.id, v.color);
    }
    for (let i = 0; i < TOTAL_SLOTS; i++) renderer.setSlotLocked(i, i >= snapshot.unlockedSlots);
    for (const p of snapshot.passengers) {
      const vehicle = byId.get(p.vehicleId);
      const slotPos = slotWorld(p.slot, g);
      const seat = vehicle ? seatWorldOffset(vehicle.kind, p.seatIndex) : { x: 0, z: 0 };
      renderer.spawnPassenger(p.id, p.color);
      renderer.setPassengerTransform(p.id, { x: slotPos.x + seat.x, y: 0, z: slotPos.z + seat.z }, 0);
    }
    queueMirror = snapshot.queue.slice();
    renderer.setQueueDisplay(queueMirror.slice(0, VISIBLE_QUEUE));
  }

  function doClear(reconcileSnapshot?: SimState): void {
    for (const tl of activeTimelines) tl.kill();
    activeTimelines.clear();
    pendingVehicleTimeline.clear();
    queueTimeline = undefined;
    busy.clear();
    pendingSettleFns = [];
    queueExitCounter = 0;
    queueMirror = currentLevel?.queue.slice() ?? [];
    epochValue++;
    if (reconcileSnapshot) doReconcile(reconcileSnapshot);
  }

  return {
    get epoch() {
      return epochValue;
    },
    loadLevel(level: LevelData): void {
      currentLevel = level;
      grid = level.grid;
      vehicleDefs = new Map(level.vehicles.map((v) => [v.id, v]));
      doClear();
    },
    handle(emission: SimEmission): void {
      if (mode === 'immediate') handleImmediate(emission.event);
      else handleAnimated(emission.event);
    },
    isBusy(vehicleId: number): boolean {
      if (mode === 'immediate') return false;
      return busy.has(`vehicle:${vehicleId}`);
    },
    isSlotBusy(index: number): boolean {
      if (mode === 'immediate') return false;
      return busy.has(`slot:${index}`);
    },
    isAnyBusy(): boolean {
      if (mode === 'immediate') return false;
      return busy.size > 0;
    },
    clear(reconcileSnapshot?: SimState): void {
      doClear(reconcileSnapshot);
    },
    reconcile(snapshot: SimState): void {
      doReconcile(snapshot);
    },
    advance(seconds: number): void {
      if (mode !== 'fastForward') return;
      let remaining = seconds;
      while (remaining > 1e-9) {
        const step = Math.min(FASTFORWARD_STEP_SECONDS, remaining);
        virtualTime += step;
        gsap.updateRoot(virtualTime);
        remaining -= step;
      }
    },
    onSettled(cb: (kind: 'win' | 'stuck') => void): () => void {
      settledListeners.add(cb);
      return () => settledListeners.delete(cb);
    },
  };
}

// M3-T2 completion check (plan §4 M3-T2, G4): every SimEvent produces a
// timeline on the right resource key, different-resource events play in
// parallel (fastForward mode runs the real GSAP timeline graph without
// waiting on the wall clock), clear() leaves 0 stale tweens after an epoch
// bump, and reconcile() is never invoked on the normal event-driven path.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Sim } from '../src/core/sim';
import { generateLevel } from '../src/core/generator';
import { TIMINGS } from '../src/game/timings';
import { createBridge, type Bridge } from '../src/game/bridge';
import { createNullRenderer, type NullRenderer } from '../src/game/null-renderer';
import { smallGeneratorParams } from './fixtures';
import { slotWorld } from '../src/render/layout';

function makeLevel(seed: number) {
  const result = generateLevel(smallGeneratorParams({ id: seed, seed }));
  if (!result) throw new Error(`bridge.test: failed to generate level seed=${seed}`);
  return result;
}

describe('M3-T2 bridge (자동 검사)', () => {
  let renderer: NullRenderer;
  let bridge: Bridge;

  beforeEach(() => {
    renderer = createNullRenderer();
    bridge = createBridge(renderer, 'fastForward');
  });

  afterEach(() => {
    // Prevent one test's dangling GSAP timelines from leaking into the next
    // (GSAP's ticker/global timeline is a process-wide singleton).
    bridge.clear();
  });

  it('a tapped vehicle ends up transformed to its slot and marked parked', () => {
    const { level, taps } = makeLevel(101);
    bridge.loadLevel(level);
    const sim = new Sim(level, { onEvent: (e) => bridge.handle(e) });

    const firstTap = taps[0]!;
    const result = sim.tap(firstTap);
    expect(result).toBe('exited');

    const slotIndex = sim.snapshot().vehicles.find((v) => v.id === firstTap)!.slot!;
    bridge.advance(TIMINGS.exitDriveMax + TIMINGS.parkSnap + 0.1);

    const transforms = renderer.calls.filter(
      (c) => c.method === 'setVehicleTransform' && c.vehicleId === firstTap,
    ) as Array<{ method: 'setVehicleTransform'; vehicleId: number; pos: { x: number; y: number; z: number } }>;
    expect(transforms.length).toBeGreaterThan(0);
    const last = transforms[transforms.length - 1]!;
    const slotPos = slotWorld(slotIndex, level.grid);
    expect(last.pos.x).toBeCloseTo(slotPos.x, 3);
    expect(last.pos.z).toBeCloseTo(slotPos.z, 3);

    const parkedCalls = renderer.calls.filter((c) => c.method === 'setVehicleParked' && c.vehicleId === firstTap);
    expect(parkedCalls.length).toBeGreaterThan(0);
  });

  it('isBusy(vehicleId) is true immediately after tap and false once the exit+park sequence finishes', () => {
    const { level, taps } = makeLevel(102);
    bridge.loadLevel(level);
    const sim = new Sim(level, { onEvent: (e) => bridge.handle(e) });

    const firstTap = taps[0]!;
    sim.tap(firstTap);
    expect(bridge.isBusy(firstTap)).toBe(true);

    bridge.advance(TIMINGS.exitDriveMax + TIMINGS.parkSnap + 0.1);
    expect(bridge.isBusy(firstTap)).toBe(false);
  });

  it('worst-case single-tap resource blockage (exit + park) stays <= 1.5s, per timings.ts', () => {
    // Analytical cross-check the G4 gate reports on (see timings.ts): a
    // longBus's exit drive (exitDriveMax, length-proportional ceiling) plus
    // the park-snap settle beat is the longest a single vehicle:{id} key
    // stays locked from one tap.
    const worstCase = TIMINGS.exitDriveMax + TIMINGS.parkSnap;
    expect(worstCase).toBeLessThanOrEqual(1.5);

    const { level, taps } = makeLevel(103);
    bridge.loadLevel(level);
    const sim = new Sim(level, { onEvent: (e) => bridge.handle(e) });
    const firstTap = taps[0]!;
    sim.tap(firstTap);

    bridge.advance(worstCase - 0.01);
    // Still inside the analytically-derived worst-case window — busy is
    // allowed to be true or already false here depending on this level's
    // actual vehicle length; the cross-check below is the load-bearing one.
    bridge.advance(0.02);
    expect(bridge.isBusy(firstTap)).toBe(false);
  });

  it('different resource keys (two different vehicles) animate in parallel, not serialized', () => {
    const { level, taps } = makeLevel(104);
    bridge.loadLevel(level);
    const sim = new Sim(level, { onEvent: (e) => bridge.handle(e) });

    // Find two taps targeting different vehicles that are both immediately
    // tappable from the initial state (no settle() in between).
    const [first, second] = taps;
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    if (first === undefined || second === undefined) return;

    const r1 = sim.tap(first);
    if (r1 !== 'exited') return; // defensive — depends on generated level shape
    // second vehicle might not be immediately tappable (blocked until first
    // clears) — only assert parallelism when it genuinely is.
    const r2 = sim.tap(second);
    if (r2 !== 'exited') return;

    expect(bridge.isBusy(first)).toBe(true);
    expect(bridge.isBusy(second)).toBe(true);

    // A tiny time slice — if these were serialized onto one shared timeline,
    // the second vehicle's timeline would not have started yet.
    bridge.advance(0.05);
    const secondTransforms = renderer.calls.filter((c) => c.method === 'setVehicleTransform' && c.vehicleId === second);
    expect(secondTransforms.length).toBeGreaterThan(0);
  });

  it('clear() kills active timelines, bumps epoch, and leaves 0 stale tweens after clearing', () => {
    const { level, taps } = makeLevel(105);
    bridge.loadLevel(level);
    const epochAfterLoad = bridge.epoch;
    const sim = new Sim(level, { onEvent: (e) => bridge.handle(e) });

    const firstTap = taps[0]!;
    sim.tap(firstTap);
    expect(bridge.isBusy(firstTap)).toBe(true);

    const callCountBeforeClear = renderer.calls.length;
    bridge.clear();
    expect(bridge.epoch).toBe(epochAfterLoad + 1);
    expect(bridge.isBusy(firstTap)).toBe(false);
    // clear() without a reconcile snapshot makes exactly one renderer call —
    // setQueueDisplay, so the queue plaza doesn't sit blank until the next
    // queue-mutating event (Phase 4 review M4 fix). No OTHER renderer call
    // should appear, and specifically no stale vehicle-transform calls from
    // the just-killed timeline should leak through.
    const callsAfterClear = renderer.calls.slice(callCountBeforeClear);
    expect(callsAfterClear).toHaveLength(1);
    expect(callsAfterClear[0]?.method).toBe('setQueueDisplay');
    const callCountAfterClear = renderer.calls.length;

    // Advance well past the killed timeline's would-be completion — no
    // further calls should leak through the epoch guard.
    bridge.advance(TIMINGS.exitDriveMax + TIMINGS.parkSnap + 1);
    expect(renderer.calls.length).toBe(callCountAfterClear);
  });

  it('loadLevel() also bumps epoch and resets bookkeeping', () => {
    const { level: levelA } = makeLevel(106);
    const { level: levelB } = makeLevel(107);
    bridge.loadLevel(levelA);
    const epochA = bridge.epoch;
    bridge.loadLevel(levelB);
    expect(bridge.epoch).toBe(epochA + 1);
  });

  it('reconcile() is never invoked on the normal event-driven path through a full win — and the spy genuinely observes internal calls (not vacuously passing)', () => {
    const { level, taps } = makeLevel(108);
    bridge.loadLevel(level);
    const reconcileSpy = vi.spyOn(bridge, 'reconcile');

    // Self-verification first: doClear()'s internal reconcile fallback path
    // (clear(snapshot)) routes through this SAME `bridge.reconcile` object
    // reference rather than calling a private closure function directly —
    // this proves the spy CAN observe an internal call, so the "not called"
    // assertion below is a real, falsifiable claim rather than one that
    // trivially passes because nothing could ever trip the spy either way.
    const sim = new Sim(level, { onEvent: (e) => bridge.handle(e) });
    bridge.clear(sim.snapshot());
    expect(reconcileSpy).toHaveBeenCalledTimes(1);
    reconcileSpy.mockClear();

    for (const vehicleId of taps) {
      sim.tap(vehicleId);
      sim.settle();
    }
    expect(sim.status).toBe('won');

    bridge.advance(30); // drain every track well past any realistic duration
    expect(reconcileSpy).not.toHaveBeenCalled();
  });

  it("onSettled('win') fires only after every track has drained (isAnyBusy() is false inside the callback)", () => {
    const { level, taps } = makeLevel(109);
    bridge.loadLevel(level);
    const sim = new Sim(level, { onEvent: (e) => bridge.handle(e) });

    let fired = false;
    let busyWhenFired: boolean | undefined;
    const unsubscribe = bridge.onSettled((kind) => {
      if (kind !== 'win') return;
      fired = true;
      busyWhenFired = bridge.isAnyBusy();
    });

    for (const vehicleId of taps) {
      sim.tap(vehicleId);
      sim.settle();
    }
    expect(sim.status).toBe('won');

    expect(fired).toBe(false); // not yet — tracks are still animating
    bridge.advance(60);
    expect(fired).toBe(true);
    expect(busyWhenFired).toBe(false);
    unsubscribe();
  });

  it("immediate mode applies every event synchronously and isBusy/isAnyBusy always report false", () => {
    const immediateRenderer = createNullRenderer();
    const immediateBridge = createBridge(immediateRenderer, 'immediate');
    const { level, taps } = makeLevel(110);
    immediateBridge.loadLevel(level);
    const sim = new Sim(level, { onEvent: (e) => immediateBridge.handle(e) });

    for (const vehicleId of taps) {
      sim.tap(vehicleId);
      expect(immediateBridge.isBusy(vehicleId)).toBe(false);
      sim.settle();
      expect(immediateBridge.isAnyBusy()).toBe(false);
    }
    expect(sim.status).toBe('won');

    const parkedCalls = immediateRenderer.calls.filter((c) => c.method === 'setVehicleParked' && c.parked === true);
    expect(parkedCalls.length).toBe(taps.length);
  });

  it('C1 regression: queue-exit stagger stays bounded even when far more passengers board than can visually drain between taps', () => {
    // A larger generated level (many vehicles/passengers) tapped completely
    // back-to-back with ZERO advance() calls in between — the worst case
    // that produced the pre-fix bug: a real curated level with 206 total
    // passengers piled its ENTIRE boarding queue onto one persistent
    // timeline, scheduling positions up to 51.5s deep (206 x
    // TIMINGS.queueExitStagger) for content that should visually resolve in
    // a few seconds, so onSettled('win') never fired within any reasonable
    // wait.
    const generated = generateLevel(smallGeneratorParams({ id: 111, seed: 111, w: 10, h: 10, vehicleCount: 20, colors: 4 }));
    if (!generated) throw new Error('bridge.test: failed to generate a large level for the C1 regression check');
    const { level, taps } = generated;
    bridge.loadLevel(level);
    const sim = new Sim(level, { onEvent: (e) => bridge.handle(e) });

    expect(level.queue.length).toBeGreaterThan(20); // sanity — needs a real backlog to be meaningful

    let fired = false;
    bridge.onSettled((kind) => {
      if (kind === 'win') fired = true;
    });

    for (const vehicleId of taps) {
      sim.tap(vehicleId);
      sim.settle();
    }
    expect(sim.status).toBe('won');
    expect(fired).toBe(false); // tracks still animating

    // Bounded regardless of total passenger count (the per-resource
    // vehicle:{id}/slot:{i} chains cap out around exitDriveMax + parkSnap +
    // fullDeparture ~= 2.3s, and the queue backlog is capped by
    // QUEUE_MAX_LOOKAHEAD_SECONDS + one walk duration ~= 1.25s, both
    // independent of how many passengers there are) — a generous fixed
    // margin, not a value that scales with level.queue.length.
    bridge.advance(6);
    expect(fired).toBe(true);
  });

  it('C3 regression: a fully-departed vehicle removes its riders\' avatars (no ghost passengers left behind)', () => {
    const { level, taps } = makeLevel(112);
    bridge.loadLevel(level);
    const sim = new Sim(level, { onEvent: (e) => bridge.handle(e) });

    for (const vehicleId of taps) {
      sim.tap(vehicleId);
      sim.settle();
    }
    expect(sim.status).toBe('won');
    bridge.advance(10); // drain every track, including any vehicle departures

    const finalSnapshot = sim.snapshot();
    const departedVehicleIds = new Set(finalSnapshot.vehicles.filter((v) => v.zone === 'departed').map((v) => v.id));
    expect(departedVehicleIds.size).toBeGreaterThan(0); // sanity — needs at least one full departure to be meaningful

    const passengersOfDeparted = finalSnapshot.passengers.filter((p) => departedVehicleIds.has(p.vehicleId)).map((p) => p.id);
    expect(passengersOfDeparted.length).toBeGreaterThan(0);
    const removedIds = new Set(
      renderer.calls
        .filter((c) => c.method === 'removePassenger')
        .map((c) => (c as { method: 'removePassenger'; passengerId: number }).passengerId),
    );
    for (const pid of passengersOfDeparted) {
      expect(removedIds.has(pid)).toBe(true);
    }
  });
});

// M3-T3 completion check (plan §4 M3-T3): pointer picks route to sim.tap(),
// resource-scoped isBusy(vehicleId) gating (never global — a different
// vehicle stays tappable while one is mid-animation), and remove-booster
// target-picking mode only accepts sim.getRemoveTargets() members.

import { describe, expect, it } from 'vitest';
import { Sim } from '../src/core/sim';
import { generateLevel } from '../src/core/generator';
import { createBridge } from '../src/game/bridge';
import { createNullRenderer } from '../src/game/null-renderer';
import { createInputController } from '../src/game/input';
import { smallGeneratorParams } from './fixtures';

function setup(seed: number) {
  const generated = generateLevel(smallGeneratorParams({ id: seed, seed }));
  if (!generated) throw new Error(`input.test: failed to generate level seed=${seed}`);
  const { level, taps } = generated;
  const renderer = createNullRenderer();
  const bridge = createBridge(renderer, 'fastForward');
  bridge.loadLevel(level);
  const sim = new Sim(level, { onEvent: (e) => bridge.handle(e) });
  const input = createInputController({ renderer, sim, bridge });
  return { level, taps, renderer, bridge, sim, input };
}

describe('M3-T3 input (자동 검사)', () => {
  it('a pick that resolves to no vehicle is a no-op', () => {
    const { renderer, sim } = setup(201);
    renderer.setPickResult(null);
    const before = sim.snapshot();
    renderer.firePointerDown(10, 10);
    expect(sim.snapshot()).toEqual(before);
  });

  it('picking a lot vehicle taps it (sim.tap effect visible via status/zone change)', () => {
    const { taps, renderer, sim } = setup(202);
    const target = taps[0]!;
    renderer.setPickResult(target);
    renderer.firePointerDown(50, 50);
    const vehicle = sim.snapshot().vehicles.find((v) => v.id === target)!;
    expect(vehicle.zone).not.toBe('lot');
  });

  it('isBusy(vehicleId) blocks a second tap on the SAME vehicle while its animation is in flight, but a different vehicle stays tappable', () => {
    const { taps, renderer, bridge, sim } = setup(203);
    const first = taps[0]!;
    renderer.setPickResult(first);
    renderer.firePointerDown(1, 1);
    expect(bridge.isBusy(first)).toBe(true);

    const zoneAfterFirstTap = sim.snapshot().vehicles.find((v) => v.id === first)!.zone;
    // Re-pick the SAME vehicle while it's still busy — must not re-tap it
    // (it isn't even in 'lot' zone anymore, so sim.tap would reject anyway,
    // but the point is input.ts's own gate gets exercised here).
    renderer.firePointerDown(1, 1);
    expect(sim.snapshot().vehicles.find((v) => v.id === first)!.zone).toBe(zoneAfterFirstTap);

    // A DIFFERENT lot vehicle (if one is still tappable) must remain
    // reachable — resource-scoped gating, not global (plan: "전역 차단
    // 금지").
    const stillInLot = sim.snapshot().vehicles.find((v) => v.zone === 'lot');
    if (stillInLot && sim.status === 'playing') {
      expect(bridge.isBusy(stillInLot.id)).toBe(false); // untapped yet — sanity check the assertion below is non-trivial
      renderer.setPickResult(stillInLot.id);
      renderer.firePointerDown(2, 2);
      // Every possible sim.tap() outcome for a lot-zone vehicle while
      // 'playing' (exited/blocked/noSlot) synchronously locks its
      // `vehicle:{id}` resource inside bridge.handle()'s handleAnimated —
      // before any GSAP tick renders anything — so this is a deterministic,
      // timing-independent proof the tap was actually attempted rather than
      // silently swallowed by a global lock (not "renderer produced a call
      // eventually", which depends on bridge.advance() having run).
      expect(bridge.isBusy(stillInLot.id)).toBe(true);
    }
  });

  it('remove-target mode ignores a non-target pick and stays active, then applies on a valid target', () => {
    const { taps, renderer, sim, input } = setup(204);

    // getRemoveTargets() only returns 'lot'-zone vehicles (sim.ts), and at
    // the fresh initial state EVERY vehicle is still in 'lot' — so without
    // this tap, `nonTarget` below would always be undefined and that half
    // of the test would never run. Tapping one vehicle first (ordinary tap
    // mode, not remove-target mode) parks it, guaranteeing a real non-target
    // to pick against.
    const parkedVehicleId = taps[0]!;
    renderer.setPickResult(parkedVehicleId);
    renderer.firePointerDown(0, 0);
    expect(sim.snapshot().vehicles.find((v) => v.id === parkedVehicleId)!.zone).not.toBe('lot');

    input.setRemoveTargetMode(true);
    expect(input.removeTargetMode).toBe(true);

    const targets = sim.getRemoveTargets();
    expect(targets.length).toBeGreaterThan(0);
    expect(targets).not.toContain(parkedVehicleId); // the just-parked vehicle is no longer a valid target
    const validTarget = targets[0]!;

    // The parked (non-target) vehicle must be ignored, leaving targeting
    // mode active and its zone unchanged.
    const parkedZoneBefore = sim.snapshot().vehicles.find((v) => v.id === parkedVehicleId)!.zone;
    renderer.setPickResult(parkedVehicleId);
    renderer.firePointerDown(3, 3);
    expect(input.removeTargetMode).toBe(true);
    expect(sim.snapshot().vehicles.find((v) => v.id === parkedVehicleId)!.zone).toBe(parkedZoneBefore);

    renderer.setPickResult(validTarget);
    renderer.firePointerDown(4, 4);
    expect(input.removeTargetMode).toBe(false);
    expect(sim.snapshot().vehicles.find((v) => v.id === validTarget)!.zone).toBe('removed');
  });

  it('dispose() unsubscribes — further picks are inert', () => {
    const { taps, renderer, sim, input } = setup(205);
    input.dispose();
    renderer.setPickResult(taps[0]!);
    const before = sim.snapshot();
    renderer.firePointerDown(5, 5);
    expect(sim.snapshot()).toEqual(before);
  });
});

import { describe, expect, it } from 'vitest';
import { Sim } from '../src/core/sim';
import type { LevelData } from '../src/core/types';
import type { SimEmission } from '../src/core/events';

// Two shortBuses (capacity 6 each), same color, both immediately tappable —
// the spec's "6+6=12" scenario (spec line 77): queue = 12 entries of color
// 0. Strict FIFO + board-time decrement means the queue drains into vehicle
// 1 first (filling it to capacity and departing) before vehicle 2 gets any
// passengers, since step() always finds the first matching *parked*
// vehicle in id order.
function twoBusLevel(): LevelData {
  return {
    id: 902,
    grid: { w: 2, h: 2 },
    vehicles: [
      { id: 1, kind: 'shortBus', color: 0, dir: 'N', anchor: [0, 1] },
      { id: 2, kind: 'shortBus', color: 0, dir: 'N', anchor: [1, 1] },
    ],
    queue: Array.from({ length: 12 }, () => 0 as const),
    freeSlots: 4,
    difficulty: 1,
  };
}

describe('sim.queue: strict FIFO + board-time decrement (6+6=12)', () => {
  it('fills vehicle 1 to capacity before vehicle 2 boards anyone, decrementing remaining as it goes', () => {
    const events: SimEmission[] = [];
    const sim = new Sim(twoBusLevel(), { unlockedSlots: 4, onEvent: (e) => events.push(e) });
    expect(sim.tap(1)).toBe('exited');
    expect(sim.tap(2)).toBe('exited');
    expect(sim.snapshot().remaining).toBe(12);

    // Step through the first 6 boardings one at a time.
    for (let i = 0; i < 6; i++) {
      const before = sim.snapshot().remaining;
      expect(sim.step()).toBe(true);
      expect(sim.snapshot().remaining).toBe(before - 1);
    }
    const midSnap = sim.snapshot();
    const v1 = midSnap.vehicles.find((v) => v.id === 1)!;
    const v2 = midSnap.vehicles.find((v) => v.id === 2)!;
    expect(v1.zone).toBe('departed'); // full at 6, departed immediately
    expect(v1.boarded).toBe(6);
    expect(v2.zone).toBe('slot'); // still parked, untouched so far
    expect(v2.boarded).toBe(0);
    expect(midSnap.remaining).toBe(6);
    // Vehicle 1's slot freed on departure.
    expect(midSnap.slots.find((s) => s.occupantVehicleId === 1)).toBeUndefined();

    sim.settle();
    const finalSnap = sim.snapshot();
    expect(finalSnap.remaining).toBe(0);
    expect(finalSnap.status).toBe('won');
    const v2Final = finalSnap.vehicles.find((v) => v.id === 2)!;
    expect(v2Final.zone).toBe('departed');
    expect(v2Final.boarded).toBe(6);
  });

  it('seq is strictly monotonically increasing and is not part of the snapshot', () => {
    const events: SimEmission[] = [];
    const sim = new Sim(twoBusLevel(), { unlockedSlots: 4, onEvent: (e) => events.push(e) });
    sim.tap(1);
    sim.tap(2);
    sim.settle();
    expect(events.length).toBeGreaterThan(0);
    for (let i = 1; i < events.length; i++) {
      expect(events[i]!.seq).toBeGreaterThan(events[i - 1]!.seq);
    }
    const snapshotKeys = Object.keys(sim.snapshot());
    expect(snapshotKeys).not.toContain('seq');
  });

  it('win fires exactly once', () => {
    const events: SimEmission[] = [];
    const sim = new Sim(twoBusLevel(), { unlockedSlots: 4, onEvent: (e) => events.push(e) });
    sim.tap(1);
    sim.tap(2);
    sim.settle();
    const winEvents = events.filter((e) => e.event.type === 'win');
    expect(winEvents).toHaveLength(1);
  });

  it('step() returns false and changes nothing once the queue front has no parked match', () => {
    const sim = new Sim(twoBusLevel(), { unlockedSlots: 4 });
    // Nothing parked yet — queue front (color 0) has no match.
    const before = sim.snapshot();
    expect(sim.step()).toBe(false);
    expect(sim.snapshot()).toEqual(before);
  });
});

// Reverse-insertion deadlock-completeness invariant (sim.ts module header,
// M1-T5 test list): for a level built by generator.ts, at every reachable
// state, if the lot is non-empty then at least one lot vehicle has a
// currently clear exit ray — independent of slot availability, which is a
// separate concern (rule 7 stuck is about slot congestion, not ray
// blocking). Sampled across 50 generated levels x up to 20 reachable states
// each, driven by a seeded random walk (unlockedSlots=7 to avoid slot
// congestion from artificially limiting how far the walk can progress and
// thereby capping how many distinct states get sampled).

import { describe, expect, it } from 'vitest';
import { Sim } from '../src/core/sim';
import { buildOccupancy, frontCell, isPathClear, parseMask, rayCells, type MaskGrid } from '../src/core/grid';
import { LENGTH } from '../src/core/rules';
import { mulberry32, randInt } from '../src/core/rng';
import { generateLevel } from '../src/core/generator';
import { smallGeneratorParams } from './fixtures';
import type { SimState } from '../src/core/types';

function hasTappableLotVehicle(state: SimState, gridSpec: MaskGrid): boolean {
  const lot = state.vehicles.filter((v) => v.zone === 'lot');
  if (lot.length === 0) return true; // vacuous — nothing to check
  const occupancy = buildOccupancy(lot.map((v) => ({ id: v.id, anchor: v.anchor, dir: v.dir, length: LENGTH[v.kind] })));
  return lot.some((v) => {
    const front = frontCell(v.anchor, v.dir, LENGTH[v.kind]);
    const path = rayCells(front, v.dir, gridSpec);
    return isPathClear(path, occupancy);
  });
}

describe('sim.invariant: lot non-empty implies a tappable vehicle exists', () => {
  for (let seed = 1; seed <= 50; seed++) {
    it(`holds across sampled reachable states for generated level (seed ${seed})`, () => {
      const generated = generateLevel(
        smallGeneratorParams({ id: seed, seed, vehicleCount: 10, w: 8, h: 8, densityMax: 0.5 }),
      );
      expect(generated).not.toBeNull();
      const level = generated!.level;
      const gridSpec = parseMask(level.grid);
      const sim = new Sim(level, { unlockedSlots: 7 });
      const driverRng = mulberry32(seed * 7919 + 1);

      let samples = 0;
      for (let iter = 0; samples < 20 && iter < 500; iter++) {
        const snap = sim.snapshot();
        const lot = snap.vehicles.filter((v) => v.zone === 'lot');
        if (lot.length === 0) break;

        samples++;
        expect(hasTappableLotVehicle(snap, gridSpec)).toBe(true);

        const occupancy = buildOccupancy(
          lot.map((v) => ({ id: v.id, anchor: v.anchor, dir: v.dir, length: LENGTH[v.kind] })),
        );
        const tappable = lot.filter((v) => {
          const front = frontCell(v.anchor, v.dir, LENGTH[v.kind]);
          return isPathClear(rayCells(front, v.dir, gridSpec), occupancy);
        });
        // tappable is non-empty by the just-asserted invariant.
        const pick = tappable[randInt(driverRng, 0, tappable.length)]!;
        const result = sim.tap(pick.id);
        if (result === 'exited') sim.settle();
      }

      expect(samples).toBeGreaterThan(0);
    });
  }
});

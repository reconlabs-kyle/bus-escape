// rules.ts's VERIFY_SLOTS monotonicity argument, empirically checked: a
// level's stored winning tap sequence (verified at unlockedSlots=4) must
// still fully win when replayed at 5, 6, or 7 unlocked slots. This is the
// rigorous form of the claim — replaying the *same* recorded tap sequence
// (rather than re-running a solver policy, whose tie-breaking could pick a
// different vehicle order at a different slot count) isolates exactly what
// rules.ts's `effectiveSlots`/VERIFY_SLOTS doc comment argues: boarding
// eligibility depends only on the SET of currently-parked colors, never on
// which slot index a vehicle occupies, so more slots can only enlarge
// reachable states.

import { describe, expect, it } from 'vitest';
import { Sim } from '../src/core/sim';
import { generateLevel } from '../src/core/generator';
import { smallGeneratorParams } from './fixtures';

describe('slots.monotonic: solvable at 4 remains solvable at 5, 6, 7', () => {
  for (let seed = 1; seed <= 100; seed++) {
    it(`generated level (seed ${seed}) replays its 4-slot witness taps successfully at 5/6/7 slots`, () => {
      const generated = generateLevel(smallGeneratorParams({ id: seed, seed }));
      expect(generated).not.toBeNull();
      const { level, taps } = generated!;

      for (const slots of [5, 6, 7]) {
        const sim = new Sim(level, { unlockedSlots: slots });
        for (const vehicleId of taps) {
          expect(sim.tap(vehicleId)).toBe('exited');
          sim.settle();
        }
        expect(sim.status).toBe('won');
      }
    });
  }
});

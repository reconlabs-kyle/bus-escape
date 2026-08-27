// Shared test fixtures — not a *.test.ts file itself (vitest's include glob
// is `test/**/*.test.ts`), just importable helpers for the suites below.

import type { LevelData } from '../src/core/types';
import { generateLevel, type GeneratorParams } from '../src/core/generator';

/** Small-but-nontrivial generator params, tuned to succeed reliably (wide
 * cell-budget margin) so tests aren't flaky — real difficulty-band tuning
 * lives in src/core/difficulty.ts and is exercised separately. */
export function smallGeneratorParams(overrides: Partial<GeneratorParams> = {}): GeneratorParams {
  return {
    id: 1,
    seed: 1,
    w: 6,
    h: 6,
    colors: 3,
    vehicleCount: 6,
    kindMix: { car: 0.5, shortBus: 0.3, longBus: 0.2 },
    densityMax: 0.6,
    targetFreeRatio: 0.4,
    shuffleStrength: 'weak',
    freeSlots: 4,
    ...overrides,
  };
}

/** Generates a small solvable level for a given seed/id, throwing if
 * generation fails (tests using this want a real, guaranteed-solvable level
 * to exercise sim/solver/booster mechanics against, not a generation-outcome
 * assertion — that belongs in generator.test.ts). */
export function smallLevel(seed: number, id = seed): LevelData {
  const result = generateLevel(smallGeneratorParams({ id, seed }));
  if (!result) {
    throw new Error(`fixtures: smallLevel(seed=${seed}) failed to generate — adjust smallGeneratorParams`);
  }
  return result.level;
}

import { describe, expect, it } from 'vitest';

// Bare scaffolding smoke test — proves the toolchain (tsc + vitest) works
// end to end before any real game code exists. Superseded in coverage by
// the real core test suite once M1 lands.
describe('scaffolding smoke test', () => {
  it('runs vitest under the configured toolchain', () => {
    expect(1 + 1).toBe(2);
  });
});

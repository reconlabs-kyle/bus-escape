// Seeded PRNG (P4: "모든 무작위는 시드 PRNG를 경유하고, 그 커서는 스냅샷의
// 일부다" — plan §2.1). Every random decision anywhere in src/core/** must
// route through an RngLike created here; nothing else may call Math.random
// (purity.test.ts bans it, see rules.ts/P1).
//
// mulberry32 is a small, fast, well-distributed 32-bit PRNG. We wrap its raw
// state in an object that also tracks a call-count `cursor` (not the raw
// internal state integer) because Sim.snapshot().rngCursor must be a stable,
// externally meaningful "how many values have been consumed" figure that
// restart()/replay logic can reset to 0 and reason about independent of the
// PRNG's internal bit-mixing details.

export interface RngLike {
  /** Number of values consumed so far from this generator's initial seed. */
  readonly cursor: number;
  /** Next value in [0, 1). */
  next(): number;
  /** Reset to the initial seed and fast-forward by replaying `n` draws, so
   * `cursor` becomes exactly `n`. O(n) — acceptable at our scale (generation
   * and solving stay in the thousands-of-draws range, not millions). */
  seek(n: number): void;
}

/**
 * mulberry32 — Tommy Ettinger's public-domain 32-bit generator. Deterministic
 * given `seed`; the returned object is the sole way callers should draw
 * randomness in src/core/**.
 */
export function mulberry32(seed: number): RngLike {
  const initialSeed = seed >>> 0;
  let state = initialSeed;
  let callCount = 0;

  function draw(): number {
    callCount++;
    state = (state + 0x6d2b79f5) | 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  return {
    get cursor(): number {
      return callCount;
    },
    next(): number {
      return draw();
    },
    seek(n: number): void {
      if (!Number.isInteger(n) || n < 0) {
        throw new Error(`rng: seek target must be a non-negative integer, got ${n}`);
      }
      state = initialSeed;
      callCount = 0;
      for (let i = 0; i < n; i++) draw();
    },
  };
}

/** Random integer in [minInclusive, maxExclusive). */
export function randInt(rng: RngLike, minInclusive: number, maxExclusive: number): number {
  if (maxExclusive <= minInclusive) {
    throw new Error(`rng: randInt requires maxExclusive > minInclusive, got [${minInclusive}, ${maxExclusive})`);
  }
  const span = maxExclusive - minInclusive;
  return minInclusive + Math.floor(rng.next() * span);
}

/** Fisher-Yates shuffle — returns a new array, does not mutate `arr`. */
export function shuffle<T>(rng: RngLike, arr: readonly T[]): T[] {
  const result = arr.slice();
  for (let i = result.length - 1; i > 0; i--) {
    const j = randInt(rng, 0, i + 1);
    const tmp = result[i]!;
    result[i] = result[j]!;
    result[j] = tmp;
  }
  return result;
}

/** Uniformly pick one element from a non-empty array. */
export function pick<T>(rng: RngLike, arr: readonly T[]): T {
  if (arr.length === 0) {
    throw new Error('rng: pick called on an empty array');
  }
  return arr[randInt(rng, 0, arr.length)]!;
}

/**
 * Deterministic level-id -> seed hash (splitmix32-style integer mixer).
 * Sole source for `Sim`'s default seed: `opts.seed ?? hashLevelSeed(level.id)`
 * (sim-api.ts contract note 1). Not cryptographic — just needs to spread
 * small sequential level ids across the 32-bit space so consecutive levels
 * don't share correlated PRNG streams.
 */
export function hashLevelSeed(id: number): number {
  let x = (id ^ 0x9e3779b9) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0;
  x = (x ^ (x >>> 16)) >>> 0;
  return x;
}

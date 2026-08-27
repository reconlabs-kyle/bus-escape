import { describe, expect, it } from 'vitest';
import { hashLevelSeed, mulberry32, pick, randInt, shuffle } from '../src/core/rng';

describe('rng: mulberry32', () => {
  it('produces an identical 1000-value sequence for the same seed', () => {
    const a = mulberry32(12345);
    const b = mulberry32(12345);
    const seqA = Array.from({ length: 1000 }, () => a.next());
    const seqB = Array.from({ length: 1000 }, () => b.next());
    expect(seqA).toEqual(seqB);
  });

  it('produces a different sequence for a different seed', () => {
    const a = mulberry32(1);
    const b = mulberry32(2);
    const seqA = Array.from({ length: 50 }, () => a.next());
    const seqB = Array.from({ length: 50 }, () => b.next());
    expect(seqA).not.toEqual(seqB);
  });

  it('every draw lands in [0, 1)', () => {
    const rng = mulberry32(7);
    for (let i = 0; i < 500; i++) {
      const v = rng.next();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('cursor tracks the number of draws', () => {
    const rng = mulberry32(42);
    expect(rng.cursor).toBe(0);
    rng.next();
    rng.next();
    rng.next();
    expect(rng.cursor).toBe(3);
  });

  it('seek round-trips: seeking to a prior cursor replays the same future values', () => {
    const rng = mulberry32(99);
    const first10 = Array.from({ length: 10 }, () => rng.next());
    const cursorAt10 = rng.cursor;
    const next5 = Array.from({ length: 5 }, () => rng.next());

    rng.seek(cursorAt10);
    expect(rng.cursor).toBe(cursorAt10);
    const replayed5 = Array.from({ length: 5 }, () => rng.next());
    expect(replayed5).toEqual(next5);

    rng.seek(0);
    expect(rng.cursor).toBe(0);
    const replayedFirst10 = Array.from({ length: 10 }, () => rng.next());
    expect(replayedFirst10).toEqual(first10);
  });

  it('seek rejects negative or non-integer targets', () => {
    const rng = mulberry32(1);
    expect(() => rng.seek(-1)).toThrow();
    expect(() => rng.seek(1.5)).toThrow();
  });
});

describe('rng: randInt/shuffle/pick', () => {
  it('randInt stays within [min, max)', () => {
    const rng = mulberry32(5);
    for (let i = 0; i < 500; i++) {
      const v = randInt(rng, 3, 9);
      expect(v).toBeGreaterThanOrEqual(3);
      expect(v).toBeLessThan(9);
      expect(Number.isInteger(v)).toBe(true);
    }
  });

  it('randInt throws when the range is empty', () => {
    const rng = mulberry32(1);
    expect(() => randInt(rng, 5, 5)).toThrow();
  });

  it('shuffle preserves the multiset and does not mutate the input', () => {
    const rng = mulberry32(3);
    const input = [1, 2, 3, 4, 5, 6, 7, 8];
    const result = shuffle(rng, input);
    expect(input).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect([...result].sort()).toEqual([...input].sort());
  });

  it('shuffle is deterministic for a given seed/cursor', () => {
    const a = mulberry32(11);
    const b = mulberry32(11);
    const input = [1, 2, 3, 4, 5];
    expect(shuffle(a, input)).toEqual(shuffle(b, input));
  });

  it('pick returns a member of the array and throws on empty input', () => {
    const rng = mulberry32(2);
    const arr = ['a', 'b', 'c'];
    for (let i = 0; i < 20; i++) {
      expect(arr).toContain(pick(rng, arr));
    }
    expect(() => pick(rng, [])).toThrow();
  });
});

describe('rng: hashLevelSeed', () => {
  it('is deterministic for a given id', () => {
    expect(hashLevelSeed(42)).toBe(hashLevelSeed(42));
  });

  it('spreads sequential ids across distinct seeds', () => {
    const seeds = new Set(Array.from({ length: 50 }, (_, i) => hashLevelSeed(i + 1)));
    expect(seeds.size).toBe(50);
  });

  it('always returns a non-negative 32-bit integer', () => {
    for (const id of [0, 1, 50, 150, 999999]) {
      const h = hashLevelSeed(id);
      expect(Number.isInteger(h)).toBe(true);
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThan(2 ** 32);
    }
  });
});

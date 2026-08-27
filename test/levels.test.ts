// Skeleton loader/type-guard tests (plan §4 M5-T0). The real 50-level
// curated catalog (src/levels/levels.json) doesn't exist yet — it's
// generated and committed by M5-T1 after the G2 difficulty gate (plan §2.3
// axis C). The two `describe.runIf` blocks below are gated on the file's
// actual on-disk presence, never `test.skip` — whichever branch matches
// reality runs, and this file needs no edits once M5-T1 lands the data.

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { isCuratedLevelRecord, isLevelData, parseLevelCatalog } from '../src/levels/schema';
import { levelCatalog } from '../src/levels/index';
import { __resetCacheForTests, getLevel, hasLevel, levelCount } from '../src/levels/node-loader';
import type { ColorId, CuratedLevelRecord, LevelData, VehicleDef } from '../src/core/types';
import { CAPACITY, MAX_COLORS, MAX_GRID, MAX_VEHICLES } from '../src/core/rules';
import { verify } from '../src/core/solver';
import { Sim } from '../src/core/sim';
import { BAND_TABLE } from '../src/core/difficulty';

const LEVELS_JSON_PATH = fileURLToPath(new URL('../src/levels/levels.json', import.meta.url));
const LEVELS_JSON_EXISTS = existsSync(LEVELS_JSON_PATH);

// eslint-disable-next-line no-console -- deliberate: names which conditional
// branch below is about to run/skip and why, per the "동적 스킵 사유 로깅"
// requirement (test.skip is banned; the reason must still be visible).
console.info(
  `[levels.test] src/levels/levels.json ${LEVELS_JSON_EXISTS ? 'found' : 'not found'} ` +
    `(pre-M5-T1 is expected here) — exercising the ` +
    `${LEVELS_JSON_EXISTS ? "'present'" : "'absent'"} branch, skipping the other via describe.runIf.`,
);

function makeVehicle(overrides: Partial<VehicleDef> = {}): VehicleDef {
  return { id: 1, kind: 'car', color: 0, dir: 'N', anchor: [0, 0], ...overrides };
}

function makeLevelData(overrides: Partial<LevelData> = {}): LevelData {
  return {
    id: 1,
    grid: { w: 6, h: 6 },
    vehicles: [makeVehicle()],
    queue: [0, 0, 0, 0],
    freeSlots: 4,
    difficulty: 3,
    ...overrides,
  };
}

function makeCuratedRecord(overrides: Partial<CuratedLevelRecord> = {}): CuratedLevelRecord {
  return {
    ...makeLevelData(),
    verified: true,
    solvedByCount: 1,
    randomWinRate: 0.42,
    taps: [1],
    policies: ['greedy'],
    ...overrides,
  };
}

describe('isLevelData', () => {
  it('accepts a well-formed LevelData', () => {
    expect(isLevelData(makeLevelData())).toBe(true);
  });

  it('accepts an optional seed/mask/tiltDeg being present', () => {
    expect(
      isLevelData(
        makeLevelData({
          seed: 42,
          grid: { w: 6, h: 6, mask: '1'.repeat(36) },
          vehicles: [makeVehicle({ tiltDeg: 4.5 })],
        }),
      ),
    ).toBe(true);
  });

  it('rejects null/non-object input', () => {
    expect(isLevelData(null)).toBe(false);
    expect(isLevelData('not a level')).toBe(false);
    expect(isLevelData(42)).toBe(false);
  });

  it('rejects a missing required field', () => {
    const { difficulty: _difficulty, ...rest } = makeLevelData();
    expect(isLevelData(rest)).toBe(false);
  });

  it('rejects an out-of-range color id', () => {
    expect(isLevelData(makeLevelData({ vehicles: [makeVehicle({ color: 8 as never })] }))).toBe(false);
  });

  it('rejects an unknown vehicle kind', () => {
    expect(isLevelData(makeLevelData({ vehicles: [makeVehicle({ kind: 'truck' as never })] }))).toBe(false);
  });

  it('rejects an unknown direction', () => {
    expect(isLevelData(makeLevelData({ vehicles: [makeVehicle({ dir: 'NE' as never })] }))).toBe(false);
  });

  // D5 (plan Phase 4 verification): rules.ts's data-model ceilings
  // (MAX_GRID, MAX_VEHICLES, MAX_COLORS) are now enforced here, not just
  // declared.
  it('accepts a grid exactly at MAX_GRID, rejects one that exceeds it on either axis', () => {
    expect(isLevelData(makeLevelData({ grid: { w: MAX_GRID.w, h: MAX_GRID.h } }))).toBe(true);
    expect(isLevelData(makeLevelData({ grid: { w: MAX_GRID.w + 1, h: MAX_GRID.h } }))).toBe(false);
    expect(isLevelData(makeLevelData({ grid: { w: MAX_GRID.w, h: MAX_GRID.h + 1 } }))).toBe(false);
  });

  it('accepts exactly MAX_VEHICLES vehicles, rejects one more', () => {
    const upTo = (n: number): VehicleDef[] =>
      Array.from({ length: n }, (_, i) => makeVehicle({ id: i + 1, color: (i % MAX_COLORS) as ColorId }));
    expect(isLevelData(makeLevelData({ vehicles: upTo(MAX_VEHICLES), queue: [] }))).toBe(true);
    expect(isLevelData(makeLevelData({ vehicles: upTo(MAX_VEHICLES + 1), queue: [] }))).toBe(false);
  });

  it('accepts exactly MAX_COLORS distinct colors in play', () => {
    // A >MAX_COLORS-distinct-colors rejection test is not constructible
    // through this type guard: isColorId itself only accepts values in
    // [0, MAX_COLORS - 1] (MAX_COLORS possible values total), so no vehicle
    // array that has already passed the per-vehicle isColorId check can
    // contain more than MAX_COLORS distinct values in the first place — see
    // isLevelData's own comment on this. This boundary-acceptance case is
    // the meaningful assertion available here.
    const oneOfEachColor = Array.from({ length: MAX_COLORS }, (_, i) => makeVehicle({ id: i + 1, color: i as ColorId }));
    expect(isLevelData(makeLevelData({ vehicles: oneOfEachColor, queue: [] }))).toBe(true);
  });

  it('rejects a malformed anchor tuple', () => {
    expect(isLevelData(makeLevelData({ vehicles: [makeVehicle({ anchor: [0, 0, 0] as never })] }))).toBe(false);
  });
});

describe('isCuratedLevelRecord', () => {
  it('accepts a well-formed CuratedLevelRecord', () => {
    expect(isCuratedLevelRecord(makeCuratedRecord())).toBe(true);
  });

  it('rejects a record missing the provenance fields (plain LevelData is not enough)', () => {
    expect(isCuratedLevelRecord(makeLevelData())).toBe(false);
  });

  it('rejects an empty policies array', () => {
    expect(isCuratedLevelRecord(makeCuratedRecord({ policies: [] }))).toBe(false);
  });

  it('rejects an unknown policy id', () => {
    expect(isCuratedLevelRecord(makeCuratedRecord({ policies: ['warpSpeed' as never] }))).toBe(false);
  });

  it('rejects a non-numeric taps entry', () => {
    expect(isCuratedLevelRecord(makeCuratedRecord({ taps: ['1' as never] }))).toBe(false);
  });
});

describe('parseLevelCatalog', () => {
  it('returns the array unchanged when every record is valid', () => {
    const records = [makeCuratedRecord({ id: 1 }), makeCuratedRecord({ id: 2 })];
    expect(parseLevelCatalog(records)).toEqual(records);
  });

  it('throws naming the first invalid index', () => {
    const records = [makeCuratedRecord({ id: 1 }), { id: 2 }];
    expect(() => parseLevelCatalog(records)).toThrow(/catalog\[1\]/);
  });

  it('throws when given a non-array', () => {
    expect(() => parseLevelCatalog({ not: 'an array' })).toThrow(/must be a JSON array/);
  });
});

describe('level loader (src/levels/index.ts)', () => {
  beforeEach(() => {
    __resetCacheForTests();
  });

  describe.runIf(!LEVELS_JSON_EXISTS)('when levels.json is absent (pre-M5-T1)', () => {
    it('getLevel throws a clear, descriptive error naming the missing file', () => {
      expect(() => getLevel(1)).toThrow(/levels\.json does not exist yet/);
    });

    it('hasLevel fails loudly too, rather than silently reporting false', () => {
      expect(() => hasLevel(1)).toThrow(/levels\.json does not exist yet/);
    });

    it('levelCount fails loudly too, rather than silently reporting 0', () => {
      expect(() => levelCount()).toThrow(/levels\.json does not exist yet/);
    });
  });

  describe.runIf(LEVELS_JSON_EXISTS)('when levels.json is present (post-M5-T1)', () => {
    it('levelCount, hasLevel, and getLevel agree on the on-disk catalog', () => {
      const count = levelCount();
      expect(count).toBeGreaterThan(0);
      expect(hasLevel(1)).toBe(true);
      const level = getLevel(1);
      expect(level.id).toBe(1);
      expect(isCuratedLevelRecord(level)).toBe(true);
    });
  });
});

// ---------------------------------------------------------------------------
// AC#1 (plan §3): curated-50 catalog checks. Gated on levels.json's actual
// on-disk presence via describe.runIf, same convention as the loader tests
// above — pre-M5-T1 this whole block is a no-op skip, not a failure.
// ---------------------------------------------------------------------------

describe.runIf(LEVELS_JSON_EXISTS)('curated 50-level catalog (AC#1, M5-T1)', () => {
  const levels: CuratedLevelRecord[] = Array.from({ length: 50 }, (_, i) => getLevel(i + 1));

  it('has exactly ids 1..50, each verified with the required provenance fields', () => {
    expect(levels.map((l) => l.id)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    for (const level of levels) {
      expect(level.verified).toBe(true);
      expect(level.solvedByCount).toBeGreaterThanOrEqual(1);
      expect(level.solvedByCount).toBeLessThanOrEqual(9);
      expect(level.randomWinRate).toBeGreaterThanOrEqual(0);
      expect(level.randomWinRate).toBeLessThanOrEqual(1);
      expect(level.difficulty).toBeGreaterThanOrEqual(1);
      expect(level.difficulty).toBeLessThanOrEqual(10);
      expect(level.taps.length).toBeGreaterThan(0);
      expect(level.policies.length).toBeGreaterThanOrEqual(1);
    }
  });

  it('queue.length === sum of vehicle capacities for every level (spec rule 5)', () => {
    for (const level of levels) {
      const totalCapacity = level.vehicles.reduce((sum, v) => sum + CAPACITY[v.kind], 0);
      expect(level.queue.length).toBe(totalCapacity);
    }
  });

  it('every level re-verifies (fresh multi-policy solver.verify()) — 50/50 accepted', () => {
    let accepted = 0;
    for (const level of levels) {
      const result = verify(level, { policies: 'all', maxSolves: 9, maxMs: Number.POSITIVE_INFINITY });
      if (result.accepted) accepted++;
      else console.error(`[levels.test] re-verify FAILED for level ${level.id}`);
    }
    expect(accepted).toBe(50);
  });

  it('every level\'s recorded taps sequence replays to a win against a fresh new Sim(level, { unlockedSlots: 4 })', () => {
    let won = 0;
    for (const level of levels) {
      const sim = new Sim(level, { unlockedSlots: 4 });
      for (const vehicleId of level.taps) {
        const result = sim.tap(vehicleId);
        expect(result).toBe('exited');
        sim.settle();
      }
      if (sim.status === 'won') won++;
      else console.error(`[levels.test] taps replay left level ${level.id} in status '${sim.status}'`);
    }
    expect(won).toBe(50);
  });

  it('every level id falls in its declared band\'s levelRange, and vehicle/color counts stay within that band\'s ranges', () => {
    for (const level of levels) {
      const band = BAND_TABLE.find((b) => level.id >= b.levelRange[0] && level.id <= b.levelRange[1]);
      expect(band, `no band covers level id ${level.id}`).toBeDefined();
      const colors = new Set(level.vehicles.map((v) => v.color)).size;
      expect(level.vehicles.length).toBeGreaterThanOrEqual(band!.vehicleRange[0] - 2 * 3); // relaxation ladder headroom (generator.ts: up to 3 steps of -2 vehicles)
      expect(level.vehicles.length).toBeLessThanOrEqual(band!.vehicleRange[1]);
      expect(colors).toBeGreaterThanOrEqual(1);
      expect(colors).toBeLessThanOrEqual(band!.colorRange[1]);
    }
  });

  it('difficulty is non-decreasing band-to-band (each band\'s min difficulty >= the previous band\'s max)', () => {
    let previousBandMax = 0;
    for (const band of BAND_TABLE) {
      const inBand = levels.filter((l) => l.id >= band.levelRange[0] && l.id <= band.levelRange[1]);
      expect(inBand.length).toBe(band.levelRange[1] - band.levelRange[0] + 1);
      const difficulties = inBand.map((l) => l.difficulty);
      const bandMin = Math.min(...difficulties);
      const bandMax = Math.max(...difficulties);
      expect(bandMin).toBeGreaterThanOrEqual(previousBandMax);
      previousBandMax = bandMax;
    }
  });

  it('the browser-safe static-import loader (levelCatalog) agrees with the node-path loader on every id', () => {
    expect(levelCatalog.levelCount()).toBe(levelCount());
    for (let id = 1; id <= 50; id++) {
      expect(levelCatalog.hasLevel(id)).toBe(true);
      expect(levelCatalog.getLevel(id)).toEqual(getLevel(id));
    }
    expect(levelCatalog.hasLevel(0)).toBe(false);
    expect(() => levelCatalog.getLevel(0)).toThrow(/no curated level with id 0/);
  });
});

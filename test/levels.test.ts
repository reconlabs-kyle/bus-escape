// Skeleton loader/type-guard tests (plan §4 M5-T0). The real 50-level
// curated catalog (src/levels/levels.json) doesn't exist yet — it's
// generated and committed by M5-T1 after the G2 difficulty gate (plan §2.3
// axis C). The two `describe.runIf` blocks below are gated on the file's
// actual on-disk presence, never `test.skip` — whichever branch matches
// reality runs, and this file needs no edits once M5-T1 lands the data.

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { isCuratedLevelRecord, isLevelData } from '../src/levels/schema';
import { __resetCacheForTests, getLevel, hasLevel, levelCount, parseLevelCatalog } from '../src/levels/index';
import type { CuratedLevelRecord, LevelData, VehicleDef } from '../src/core/types';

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

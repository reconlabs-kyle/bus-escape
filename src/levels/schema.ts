// Runtime type guards for level data read from disk/JSON. Needed because
// `LevelData`/`CuratedLevelRecord` (core/types.ts) are compile-time-only
// contracts — anything coming from levels.json (or a hand-authored fixture)
// is `unknown` at the boundary until validated here. Kept structurally in
// lockstep with core/types.ts by hand (no schema-generation library, per
// plan §1.3 "런타임 의존성 정확히 2개").

import type { ColorId, CuratedLevelRecord, Dir, LevelData, PolicyId, VehicleDef, VehicleKind } from '../core/types';

const VEHICLE_KINDS: readonly VehicleKind[] = ['car', 'shortBus', 'longBus'];
const DIRS: readonly Dir[] = ['N', 'S', 'E', 'W'];
const POLICY_IDS: readonly PolicyId[] = [
  'greedy',
  'capacityFirst',
  'queueColorFirst',
  'depthFirst',
  'farthestFirst',
  'random',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isColorId(value: unknown): value is ColorId {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 7;
}

function isVehicleDef(value: unknown): value is VehicleDef {
  if (!isRecord(value)) return false;
  if (typeof value.id !== 'number') return false;
  if (typeof value.kind !== 'string' || !VEHICLE_KINDS.includes(value.kind as VehicleKind)) return false;
  if (!isColorId(value.color)) return false;
  if (typeof value.dir !== 'string' || !DIRS.includes(value.dir as Dir)) return false;
  if (
    !Array.isArray(value.anchor) ||
    value.anchor.length !== 2 ||
    !value.anchor.every((n) => typeof n === 'number')
  ) {
    return false;
  }
  if (value.tiltDeg !== undefined && typeof value.tiltDeg !== 'number') return false;
  return true;
}

/** Validates the pure simulation-input shape (no generator/solver
 * provenance fields — see core/types.ts's LevelData/CuratedLevelRecord
 * split). */
export function isLevelData(value: unknown): value is LevelData {
  if (!isRecord(value)) return false;
  if (typeof value.id !== 'number') return false;
  if (value.seed !== undefined && typeof value.seed !== 'number') return false;
  if (!isRecord(value.grid)) return false;
  if (typeof value.grid.w !== 'number' || typeof value.grid.h !== 'number') return false;
  if (value.grid.mask !== undefined && typeof value.grid.mask !== 'string') return false;
  if (!Array.isArray(value.vehicles) || !value.vehicles.every(isVehicleDef)) return false;
  if (!Array.isArray(value.queue) || !value.queue.every(isColorId)) return false;
  if (typeof value.freeSlots !== 'number') return false;
  if (typeof value.difficulty !== 'number') return false;
  return true;
}

/** Validates the full `levels.json` entry shape: `LevelData` plus the
 * generator/solver provenance fields (`verified`, `solvedByCount`, `taps`,
 * `policies`, ...) documented on `CuratedLevelRecord`. */
export function isCuratedLevelRecord(value: unknown): value is CuratedLevelRecord {
  if (!isLevelData(value)) return false;
  const record = value as unknown as Record<string, unknown>;
  if (typeof record.verified !== 'boolean') return false;
  if (typeof record.solvedByCount !== 'number') return false;
  if (typeof record.randomWinRate !== 'number') return false;
  if (!Array.isArray(record.taps) || !record.taps.every((n) => typeof n === 'number')) return false;
  if (
    !Array.isArray(record.policies) ||
    record.policies.length === 0 ||
    !record.policies.every((p) => typeof p === 'string' && POLICY_IDS.includes(p as PolicyId))
  ) {
    return false;
  }
  return true;
}

/**
 * Validates a raw parsed value as a `CuratedLevelRecord[]`, throwing a
 * descriptive error naming the first offending index rather than silently
 * dropping bad entries. Lives here (not in a loader module) because it has
 * no filesystem/bundler dependency of its own — both `src/levels/index.ts`
 * (browser-safe, static JSON import) and `src/levels/node-loader.ts`
 * (node:fs, lazy) validate through this same function, so neither has to
 * depend on the other just to share it.
 */
export function parseLevelCatalog(data: unknown): CuratedLevelRecord[] {
  if (!Array.isArray(data)) {
    throw new Error('levels: catalog must be a JSON array of CuratedLevelRecord entries');
  }
  data.forEach((record, index) => {
    if (!isCuratedLevelRecord(record)) {
      throw new Error(`levels: catalog[${index}] failed CuratedLevelRecord validation`);
    }
  });
  return data as CuratedLevelRecord[];
}

// Shared grid-sizing helper for the offline pipeline scripts (pilot.ts,
// report.ts). difficulty.ts's BAND_TABLE only records mask MODE ('mask' vs
// 'full'), not concrete w/h — the actual irregular mask shapes for the
// curated 50 are M5-T1's deliverable. This picks square-ish dimensions
// sized with ~15% headroom over the band's own DENSITY_MAX cell budget at
// its vehicle-count upper bound, clamped to MAX_GRID, so pilot/report use
// one consistent, non-duplicated sizing rule.

import type { BandParams } from '../src/core/difficulty';
import { DENSITY_MAX } from '../src/core/difficulty';
import { LENGTH, MAX_GRID } from '../src/core/rules';

export function avgVehicleLength(kindMix: BandParams['kindMix']): number {
  return kindMix.car * LENGTH.car + kindMix.shortBus * LENGTH.shortBus + kindMix.longBus * LENGTH.longBus;
}

export function gridDimsForBand(band: BandParams): { w: number; h: number } {
  const avgLength = avgVehicleLength(band.kindMix);
  const neededCells = (band.vehicleRange[1] * avgLength) / DENSITY_MAX;
  const targetCells = neededCells * 1.15;
  const side = Math.max(4, Math.ceil(Math.sqrt(targetCells)));
  const w = Math.min(MAX_GRID.w, side);
  const h = Math.min(MAX_GRID.h, Math.max(4, Math.ceil(targetCells / w)));
  return { w, h };
}

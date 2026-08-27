import { describe, expect, it } from 'vitest';
import { generateLevel } from '../src/core/generator';
import { buildOccupancy, inMask, parseMask } from '../src/core/grid';
import { CAPACITY, LENGTH } from '../src/core/rules';
import { smallGeneratorParams } from './fixtures';

describe('generator.generateLevel: determinism', () => {
  it('the same seed/params produce a deep-equal level', () => {
    const a = generateLevel(smallGeneratorParams({ id: 1, seed: 555 }));
    const b = generateLevel(smallGeneratorParams({ id: 1, seed: 555 }));
    expect(a).not.toBeNull();
    expect(a).toEqual(b);
  });

  it('different seeds produce different vehicle layouts', () => {
    const a = generateLevel(smallGeneratorParams({ id: 1, seed: 1 }));
    const b = generateLevel(smallGeneratorParams({ id: 2, seed: 2 }));
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(a!.level.vehicles).not.toEqual(b!.level.vehicles);
  });
});

describe('generator.generateLevel: 100 levels, all accepted and structurally valid', () => {
  const results = Array.from({ length: 100 }, (_, i) =>
    generateLevel(smallGeneratorParams({ id: i + 1, seed: i + 1 })),
  );

  it('every attempt is accepted (non-null)', () => {
    const failures = results.filter((r) => r === null).length;
    expect(failures).toBe(0);
  });

  it('queue.length === sum of vehicle capacities for every level', () => {
    for (const r of results) {
      const totalCapacity = r!.level.vehicles.reduce((sum, v) => sum + CAPACITY[v.kind], 0);
      expect(r!.level.queue.length).toBe(totalCapacity);
    }
  });

  it('no vehicle cell falls outside the mask, and no two vehicles overlap', () => {
    for (const r of results) {
      const gridSpec = parseMask(r!.level.grid);
      const entries = r!.level.vehicles.map((v) => ({ id: v.id, anchor: v.anchor, dir: v.dir, length: LENGTH[v.kind] }));
      // buildOccupancy itself throws on overlap — reaching this line without
      // throwing already proves no overlap; we additionally check mask
      // containment for every cell.
      const occ = buildOccupancy(entries);
      expect(occ.size).toBeGreaterThan(0);
      for (const v of r!.level.vehicles) {
        for (const [c, row] of cellsOfVehicle(v)) {
          expect(inMask(gridSpec, c, row)).toBe(true);
        }
      }
    }
  });

  it('every level respects its cell budget (density) with the required slack', () => {
    for (const r of results) {
      const gridSpec = parseMask(r!.level.grid);
      let usable = 0;
      for (let i = 0; i < gridSpec.cells.length; i++) usable += gridSpec.cells[i]!;
      const used = r!.level.vehicles.reduce((sum, v) => sum + LENGTH[v.kind], 0);
      const params = smallGeneratorParams();
      expect(used).toBeLessThanOrEqual(usable * params.densityMax + 1e-9);
    }
  });
});

// Local re-derivation of cellsOf to avoid importing test internals oddly —
// mirrors grid.ts's cellsOf exactly (dir vector + anchor + length).
function cellsOfVehicle(v: { anchor: [number, number]; dir: 'N' | 'S' | 'E' | 'W'; kind: 'car' | 'shortBus' | 'longBus' }) {
  const vec: Record<string, [number, number]> = { N: [0, -1], S: [0, 1], E: [1, 0], W: [-1, 0] };
  const [dc, dr] = vec[v.dir]!;
  const [ac, ar] = v.anchor;
  const length = LENGTH[v.kind];
  return Array.from({ length }, (_, i) => [ac + dc * i, ar + dr * i] as [number, number]);
}

describe('generator.generateLevel: relaxation ladder gives up cleanly on impossible params', () => {
  it('returns null rather than looping forever when the cell budget cannot fit even one vehicle', () => {
    const result = generateLevel(
      smallGeneratorParams({ id: 1, seed: 1, w: 1, h: 1, vehicleCount: 5, densityMax: 0.01 }),
    );
    expect(result).toBeNull();
  });
});

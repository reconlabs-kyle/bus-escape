import { describe, expect, it } from 'vitest';
import {
  buildOccupancy,
  cellsOf,
  frontCell,
  inMask,
  isPathClear,
  parseMask,
  rayCells,
  serializeMask,
  usableCells,
} from '../src/core/grid';
import type { Dir } from '../src/core/types';

describe('grid: parseMask / serializeMask', () => {
  it('round-trips an explicit mask string', () => {
    const mask = '101101110'; // 3x3
    const grid = parseMask({ w: 3, h: 3, mask });
    expect(serializeMask(grid)).toBe(mask);
  });

  it('treats an absent mask as a fully-usable rectangle', () => {
    const grid = parseMask({ w: 4, h: 2 });
    expect(usableCells(grid)).toBe(8);
    expect(serializeMask(grid)).toBe('1'.repeat(8));
    expect(inMask(grid, 0, 0)).toBe(true);
    expect(inMask(grid, 3, 1)).toBe(true);
  });

  it('rejects a mask of the wrong length', () => {
    expect(() => parseMask({ w: 2, h: 2, mask: '111' })).toThrow();
  });

  it('rejects invalid mask characters', () => {
    expect(() => parseMask({ w: 1, h: 1, mask: 'x' })).toThrow();
  });

  it('inMask reports false outside the grid bounds and where masked out', () => {
    const grid = parseMask({ w: 2, h: 2, mask: '1001' });
    expect(inMask(grid, 0, 0)).toBe(true);
    expect(inMask(grid, 1, 0)).toBe(false);
    expect(inMask(grid, 0, 1)).toBe(false);
    expect(inMask(grid, 1, 1)).toBe(true);
    expect(inMask(grid, -1, 0)).toBe(false);
    expect(inMask(grid, 2, 0)).toBe(false);
  });

  it('usableCells counts only masked-in cells', () => {
    const grid = parseMask({ w: 3, h: 1, mask: '101' });
    expect(usableCells(grid)).toBe(2);
  });
});

describe('grid: cellsOf — 4 directions x 3 kinds', () => {
  const lengths = { car: 2, shortBus: 2, longBus: 3 } as const;
  const dirs: Dir[] = ['N', 'S', 'E', 'W'];
  const anchor: [number, number] = [5, 5];

  for (const dir of dirs) {
    for (const [kind, length] of Object.entries(lengths)) {
      it(`${kind} facing ${dir}: ${length} cells extending correctly from anchor`, () => {
        const cells = cellsOf(anchor, dir, length);
        expect(cells).toHaveLength(length);
        expect(cells[0]).toEqual(anchor);
        const expectedDelta: [number, number] =
          dir === 'N' ? [0, -1] : dir === 'S' ? [0, 1] : dir === 'E' ? [1, 0] : [-1, 0];
        for (let i = 0; i < length; i++) {
          expect(cells[i]).toEqual([anchor[0] + expectedDelta[0] * i, anchor[1] + expectedDelta[1] * i]);
        }
      });
    }
  }

  it('frontCell returns the last cell of cellsOf', () => {
    expect(frontCell(anchor, 'E', 3)).toEqual(cellsOf(anchor, 'E', 3).at(-1));
  });

  it('rejects non-positive length', () => {
    expect(() => cellsOf(anchor, 'N', 0)).toThrow();
  });
});

describe('grid: rayCells — boundary cases', () => {
  it('front cell already on the mask edge: empty ray (trivially clear)', () => {
    const grid = parseMask({ w: 3, h: 3 });
    const cells = rayCells([1, 0], 'N', grid); // row 0 is the top edge
    expect(cells).toEqual([]);
  });

  it('front cell one away from the edge: ray has exactly one cell', () => {
    const grid = parseMask({ w: 3, h: 3 });
    const cells = rayCells([1, 1], 'N', grid);
    expect(cells).toEqual([[1, 0]]);
  });

  it('front cell deep inside the grid: ray spans the remaining distance to the edge', () => {
    const grid = parseMask({ w: 5, h: 5 });
    const cells = rayCells([4, 4], 'E', grid);
    expect(cells).toEqual([]); // already at the east edge (w=5, col 4 is last)
    const cells2 = rayCells([0, 4], 'E', grid);
    expect(cells2).toEqual([
      [1, 4],
      [2, 4],
      [3, 4],
      [4, 4],
    ]);
  });

  it('ray stops at a mask hole even before the physical grid edge', () => {
    // 3x1 row, middle cell masked out: '101'
    const grid = parseMask({ w: 3, h: 1, mask: '101' });
    const cells = rayCells([0, 0], 'E', grid);
    expect(cells).toEqual([]); // cell (1,0) is masked out, so the ray can't even start
  });
});

describe('grid: buildOccupancy / isPathClear', () => {
  it('marks every cell of every vehicle as occupied', () => {
    const occ = buildOccupancy([
      { id: 1, anchor: [0, 0], dir: 'E', length: 2 },
      { id: 2, anchor: [0, 2], dir: 'S', length: 3 },
    ]);
    expect(occ.get('0,0')).toBe(1);
    expect(occ.get('1,0')).toBe(1);
    expect(occ.get('0,2')).toBe(2);
    expect(occ.get('0,3')).toBe(2);
    expect(occ.get('0,4')).toBe(2);
  });

  it('throws on overlapping placements', () => {
    expect(() =>
      buildOccupancy([
        { id: 1, anchor: [0, 0], dir: 'E', length: 2 },
        { id: 2, anchor: [1, 0], dir: 'E', length: 2 },
      ]),
    ).toThrow();
  });

  it('isPathClear is true for an empty occupancy and false when a ray cell is occupied', () => {
    const occ = buildOccupancy([{ id: 1, anchor: [2, 0], dir: 'S', length: 2 }]);
    expect(isPathClear([[0, 0], [0, 1]], new Map())).toBe(true);
    expect(isPathClear([[2, 0]], occ)).toBe(false);
    expect(isPathClear([[5, 5]], occ)).toBe(true);
  });
});

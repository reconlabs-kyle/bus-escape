// Pure grid/occupancy geometry — no dependency on rules.ts or any other core
// module beyond types.ts, so it stays a leaf module every other lane (sim,
// solver, generator) can build on without cycles. Vehicle "length" is always
// passed in explicitly by callers (who resolve it from rules.LENGTH[kind])
// rather than looked up here, keeping this file kind-agnostic.

import type { Dir } from './types';

export interface GridSpecInput {
  w: number;
  h: number;
  /** Row-major bitstring mask; absent = full rectangular grid. */
  mask?: string;
}

/** Parsed, validated grid — `cells[row*w+col] === 1` means the cell is part
 * of the lot (usable), `0` means outside the mask. */
export interface MaskGrid {
  readonly w: number;
  readonly h: number;
  readonly cells: Uint8Array;
}

/** Unit vector each fixed exit direction moves along, in (col, row) grid
 * space. N/S move along rows, E/W along columns — matches
 * render/layout.ts's XZ ground-plane convention (row ~ Z, col ~ X). */
export const DIR_VECTOR: Record<Dir, readonly [number, number]> = {
  N: [0, -1],
  S: [0, 1],
  E: [1, 0],
  W: [-1, 0],
};

function cellKey(col: number, row: number): string {
  return `${col},${row}`;
}

export function parseMask(grid: GridSpecInput): MaskGrid {
  const { w, h, mask } = grid;
  if (!Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0) {
    throw new Error(`grid: invalid dimensions w=${w} h=${h}`);
  }
  const size = w * h;
  const cells = new Uint8Array(size);
  if (mask === undefined) {
    cells.fill(1);
  } else {
    if (mask.length !== size) {
      throw new Error(`grid: mask length ${mask.length} !== w*h (${size})`);
    }
    for (let i = 0; i < size; i++) {
      const ch = mask[i];
      if (ch !== '0' && ch !== '1') {
        throw new Error(`grid: invalid mask character ${JSON.stringify(ch)} at index ${i}`);
      }
      cells[i] = ch === '1' ? 1 : 0;
    }
  }
  return { w, h, cells };
}

/** Serialize a MaskGrid back to the row-major bitstring form parseMask
 * accepts — the "mask round-trip" the plan's grid tests exercise. */
export function serializeMask(grid: MaskGrid): string {
  let out = '';
  for (let i = 0; i < grid.cells.length; i++) out += grid.cells[i] === 1 ? '1' : '0';
  return out;
}

export function inMask(grid: MaskGrid, col: number, row: number): boolean {
  if (col < 0 || col >= grid.w || row < 0 || row >= grid.h) return false;
  return grid.cells[row * grid.w + col] === 1;
}

export function usableCells(grid: MaskGrid): number {
  let n = 0;
  for (let i = 0; i < grid.cells.length; i++) n += grid.cells[i]!;
  return n;
}

/** Cells a vehicle occupies, starting at `anchor` (the rear-most occupied
 * cell, per VehicleDef's doc comment) and extending `length` cells toward
 * `dir` (the vehicle's fixed exit direction) — so the last entry is the
 * vehicle's front-most cell, the one whose forward neighbor starts the exit
 * ray. */
export function cellsOf(anchor: readonly [number, number], dir: Dir, length: number): Array<[number, number]> {
  if (!Number.isInteger(length) || length <= 0) {
    throw new Error(`grid: invalid vehicle length ${length}`);
  }
  const [dc, dr] = DIR_VECTOR[dir];
  const [ac, ar] = anchor;
  const cells: Array<[number, number]> = [];
  for (let i = 0; i < length; i++) cells.push([ac + dc * i, ar + dr * i]);
  return cells;
}

/** The vehicle's front-most occupied cell — the last entry of cellsOf(), and
 * the cell whose forward neighbor starts the exit ray checked by tap(). */
export function frontCell(anchor: readonly [number, number], dir: Dir, length: number): [number, number] {
  const cells = cellsOf(anchor, dir, length);
  return cells[cells.length - 1]!;
}

export interface OccupancyEntry {
  id: number;
  anchor: readonly [number, number];
  dir: Dir;
  length: number;
}

/** cellKey -> occupying vehicle id. Throws on overlap — callers (sim,
 * generator) are responsible for never producing overlapping placements;
 * this is a last-resort invariant check, not a conflict resolver. */
export type Occupancy = Map<string, number>;

export function buildOccupancy(vehicles: readonly OccupancyEntry[]): Occupancy {
  const occ: Occupancy = new Map();
  for (const v of vehicles) {
    for (const [c, r] of cellsOf(v.anchor, v.dir, v.length)) {
      const key = cellKey(c, r);
      const existing = occ.get(key);
      if (existing !== undefined) {
        throw new Error(`grid: overlapping occupancy at cell (${c},${r}) — vehicles ${existing} and ${v.id}`);
      }
      occ.set(key, v.id);
    }
  }
  return occ;
}

/** Cells from (exclusive of) `front` out to the mask boundary, marching in
 * `dir`. Empty array means `front` already sits on the mask's edge in that
 * direction — nothing to check, the path is trivially clear. */
export function rayCells(front: readonly [number, number], dir: Dir, grid: MaskGrid): Array<[number, number]> {
  const [dc, dr] = DIR_VECTOR[dir];
  const cells: Array<[number, number]> = [];
  let c = front[0] + dc;
  let r = front[1] + dr;
  while (inMask(grid, c, r)) {
    cells.push([c, r]);
    c += dc;
    r += dr;
  }
  return cells;
}

export function isPathClear(cells: readonly (readonly [number, number])[], occupancy: Occupancy): boolean {
  for (const [c, r] of cells) {
    if (occupancy.has(cellKey(c, r))) return false;
  }
  return true;
}

export { cellKey };

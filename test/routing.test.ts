// M3-T1 completion check (plan §4 M3-T1): for every (vehicle cell, exit
// direction, slot) combination, the built exit route must (a) never
// self-intersect and (b) never re-enter the lot's interior once it has left
// it (the one legitimate "inside the lot" stretch is driving through the
// vehicle's own already-confirmed-clear ray, from its center to the lot
// boundary — rule 2, spec T1).

import { describe, expect, it } from 'vitest';
import type { Dir } from '../src/core/types';
import { TOTAL_SLOTS } from '../src/core/rules';
import { buildExitRoute, getPointAt, getTangentAt, isStrictlyInsideLot } from '../src/game/routing';
import type { GridSpec, WorldPoint } from '../src/render/layout';

const DIRS: readonly Dir[] = ['N', 'S', 'E', 'W'];
const SAMPLE_COUNT = 40;

function sampleRoute(route: ReturnType<typeof buildExitRoute>, count: number): WorldPoint[] {
  const points: WorldPoint[] = [];
  for (let i = 0; i <= count; i++) points.push(getPointAt(route, i / count));
  return points;
}

/** 2D (XZ) segment-segment intersection test (orientation-based), ignoring Y
 * (every routing waypoint has y=0). Endpoint-touching (shared vertex between
 * adjacent segments) is not counted as an intersection. */
function segmentsIntersect(a1: WorldPoint, a2: WorldPoint, b1: WorldPoint, b2: WorldPoint): boolean {
  const EPS = 1e-9;
  const cross = (ox: number, oz: number, ax: number, az: number, bx: number, bz: number): number =>
    (ax - ox) * (bz - oz) - (az - oz) * (bx - ox);

  const d1 = cross(b1.x, b1.z, b2.x, b2.z, a1.x, a1.z);
  const d2 = cross(b1.x, b1.z, b2.x, b2.z, a2.x, a2.z);
  const d3 = cross(a1.x, a1.z, a2.x, a2.z, b1.x, b1.z);
  const d4 = cross(a1.x, a1.z, a2.x, a2.z, b2.x, b2.z);

  if (Math.abs(d1) < EPS || Math.abs(d2) < EPS || Math.abs(d3) < EPS || Math.abs(d4) < EPS) {
    // Degenerate/touching case — treat as non-crossing (adjacent polyline
    // segments always share an endpoint and must not count).
    return false;
  }
  return d1 * d2 < 0 && d3 * d4 < 0;
}

function hasSelfIntersection(points: WorldPoint[]): boolean {
  const n = points.length - 1; // number of segments
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (Math.abs(i - j) <= 1) continue; // adjacent segments share a vertex
      if (segmentsIntersect(points[i]!, points[i + 1]!, points[j]!, points[j + 1]!)) return true;
    }
  }
  return false;
}

/** Once the sampled polyline leaves the lot's strict interior, it must never
 * re-enter — a single contiguous "inside" prefix followed by "outside" for
 * the rest of the route. */
function hasIllegalLotReentry(points: WorldPoint[], grid: GridSpec): boolean {
  let seenOutside = false;
  for (const p of points) {
    const inside = isStrictlyInsideLot(p, grid);
    if (!inside) seenOutside = true;
    else if (seenOutside) return true; // went outside, then came back inside
  }
  return false;
}

describe('M3-T1 routing (자동 검사)', () => {
  const grids: GridSpec[] = [
    { w: 6, h: 6 },
    { w: 12, h: 10 },
  ];

  for (const grid of grids) {
    describe(`grid ${grid.w}x${grid.h}`, () => {
      it('every (cell, dir, slot) combination: 0 self-intersections, 0 illegal lot re-entries', () => {
        let checked = 0;
        for (let row = 0; row < grid.h; row++) {
          for (let col = 0; col < grid.w; col++) {
            for (const dir of DIRS) {
              for (let slotIndex = 0; slotIndex < TOTAL_SLOTS; slotIndex++) {
                const route = buildExitRoute({ anchor: [col, row], dir, lengthCells: 1, slotIndex, grid });
                const points = sampleRoute(route, SAMPLE_COUNT);

                expect(
                  hasSelfIntersection(points),
                  `self-intersection at cell (${col},${row}) dir=${dir} slot=${slotIndex} grid=${grid.w}x${grid.h}`,
                ).toBe(false);
                expect(
                  hasIllegalLotReentry(points, grid),
                  `illegal lot re-entry at cell (${col},${row}) dir=${dir} slot=${slotIndex} grid=${grid.w}x${grid.h}`,
                ).toBe(false);
                checked++;
              }
            }
          }
        }
        expect(checked).toBe(grid.w * grid.h * DIRS.length * TOTAL_SLOTS);
      });
    });
  }

  it('handles multi-cell vehicles (shortBus/longBus length) the same way', () => {
    const grid: GridSpec = { w: 12, h: 10 };
    for (const lengthCells of [2, 3]) {
      for (const dir of DIRS) {
        for (let slotIndex = 0; slotIndex < TOTAL_SLOTS; slotIndex++) {
          const route = buildExitRoute({ anchor: [5, 5], dir, lengthCells, slotIndex, grid });
          const points = sampleRoute(route, SAMPLE_COUNT);
          expect(hasSelfIntersection(points)).toBe(false);
          expect(hasIllegalLotReentry(points, grid)).toBe(false);
        }
      }
    }
  });

  it('getPointAt(0)/(1) land on the route endpoints', () => {
    const grid: GridSpec = { w: 12, h: 10 };
    const route = buildExitRoute({ anchor: [3, 4], dir: 'E', lengthCells: 2, slotIndex: 2, grid });
    const start = getPointAt(route, 0);
    const end = getPointAt(route, 1);
    const firstWaypoint = route.waypoints[0]!;
    const lastWaypoint = route.waypoints[route.waypoints.length - 1]!;
    expect(start.x).toBeCloseTo(firstWaypoint.x, 5);
    expect(start.z).toBeCloseTo(firstWaypoint.z, 5);
    expect(end.x).toBeCloseTo(lastWaypoint.x, 5);
    expect(end.z).toBeCloseTo(lastWaypoint.z, 5);
  });

  it('getTangentAt(0) matches the exit direction heading for an axis-aligned start', () => {
    const grid: GridSpec = { w: 12, h: 10 };
    // A 'N' exit heads toward world (dx=0, dz=-1) — atan2(0, -1) = PI.
    const route = buildExitRoute({ anchor: [6, 5], dir: 'N', lengthCells: 1, slotIndex: 0, grid });
    const heading = getTangentAt(route, 0);
    expect(Math.sin(heading)).toBeCloseTo(0, 1);
    expect(Math.cos(heading)).toBeCloseTo(-1, 1);
  });

  it('route length is positive and finite for every direction', () => {
    const grid: GridSpec = { w: 12, h: 10 };
    for (const dir of DIRS) {
      const route = buildExitRoute({ anchor: [6, 5], dir, lengthCells: 1, slotIndex: 3, grid });
      expect(route.length).toBeGreaterThan(0);
      expect(Number.isFinite(route.length)).toBe(true);
    }
  });
});

// Exit-drive routing (plan §4 M3-T1). Builds the world-space path a vehicle
// follows from its resting position in the lot, out past the lot boundary,
// around the lot's own outside perimeter (never cutting back through lot
// cells other than the ones its own confirmed-clear exit ray already
// crossed), through the road zone, and into a diagonal parking snap at its
// destination slot — as a single CatmullRomCurve3 so the bridge (M3-T2) can
// sample smooth position/heading via getPointAt/getTangentAt while animating
// setVehicleTransform calls.
//
// Coordinate convention: every waypoint here is in the SAME world space
// render/layout.ts's zone-stacked helpers use (lotGridToWorld for in-lot
// points, slotWorld for the destination, EA-2). The lot's own bounding
// rectangle (grid.w x grid.h, not the irregular mask — layout.ts itself has
// no mask concept, and routing follows that same simplification) is treated
// as "the lot" for perimeter-hugging purposes.

import * as THREE from 'three';
import type { Dir } from '../core/types';
import { cellsOf, frontCell as coreFrontCell } from '../core/grid';
import {
  CELL_SIZE,
  lotGridToWorld,
  slotWorld,
  zoneStartZ,
  zoneWorldDepth,
  type GridSpec,
  type WorldPoint,
} from '../render/layout';

/** How far outside the lot's bounding rectangle the perimeter-hug waypoints
 * sit — enough to visibly clear the lot's edge, capped so it never overruns
 * a very shallow road zone on a small grid. */
function perimeterMargin(grid: GridSpec): number {
  return Math.max(0.25, Math.min(0.6, zoneWorldDepth('road', grid) * 0.6));
}

interface LotBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

function lotBounds(grid: GridSpec): LotBounds {
  const halfWidth = (grid.w * CELL_SIZE) / 2;
  const minZ = zoneStartZ('lot', grid);
  const maxZ = minZ + zoneWorldDepth('lot', grid);
  return { minX: -halfWidth, maxX: halfWidth, minZ, maxZ };
}

/** True iff `p` sits strictly inside the lot's bounding rectangle (edges
 * excluded — routing waypoints deliberately sit exactly ON the boundary at
 * the moment of exit, which must not itself count as "back inside"). */
export function isStrictlyInsideLot(p: Pick<WorldPoint, 'x' | 'z'>, grid: GridSpec): boolean {
  const b = lotBounds(grid);
  return p.x > b.minX && p.x < b.maxX && p.z > b.minZ && p.z < b.maxZ;
}

const DIR_WORLD: Record<Dir, readonly [number, number]> = {
  // (dx, dz) — matches core/grid.ts's DIR_VECTOR under the same XZ ground
  // plane convention (row ~ Z, col ~ X) that render/layout.ts documents.
  N: [0, -1],
  S: [0, 1],
  E: [1, 0],
  W: [-1, 0],
};

/** Static heading (radians) for a vehicle currently facing `dir`, before any
 * route tangent is involved — same atan2(x,z) convention as getTangentAt
 * (vehicles.ts's rotationY). Used by bridge.ts's reconcile() fallback to pose
 * lot-zone vehicles without building a route. */
export function dirHeading(dir: Dir): number {
  const [dx, dz] = DIR_WORLD[dir];
  return Math.atan2(dx, dz);
}

/** World position of a vehicle's geometric center (average of its occupied
 * cells) in the lot zone — exported for bridge.ts's static-pose (reconcile)
 * and remove-booster (helicopter target) cases, which need a vehicle's
 * current position without a full exit route. */
export function vehicleCenterWorld(anchor: readonly [number, number], dir: Dir, lengthCells: number, grid: GridSpec): WorldPoint {
  const cells = cellsOf(anchor, dir, lengthCells);
  let sumCol = 0;
  let sumRow = 0;
  for (const [c, r] of cells) {
    sumCol += c;
    sumRow += r;
  }
  return lotGridToWorld(sumCol / cells.length, sumRow / cells.length, grid);
}

/** The lot-rectangle-boundary point a vehicle crosses when exiting in `dir`
 * from its front cell — NOT half a cell past the front cell, but the true
 * bounding-rectangle edge, since rule 2 (spec T1) guarantees every cell
 * between the front cell and the mask boundary was already confirmed empty
 * before this route is ever built (sim.ts's tap()). */
function lotExitPoint(frontCellPos: WorldPoint, dir: Dir, grid: GridSpec): WorldPoint {
  const b = lotBounds(grid);
  switch (dir) {
    case 'N':
      return { x: frontCellPos.x, y: 0, z: b.minZ };
    case 'S':
      return { x: frontCellPos.x, y: 0, z: b.maxZ };
    case 'E':
      return { x: b.maxX, y: 0, z: frontCellPos.z };
    case 'W':
      return { x: b.minX, y: 0, z: frontCellPos.z };
  }
}

/**
 * Perimeter-hug waypoints from the lot-boundary exit point `p1` around the
 * OUTSIDE of the lot's expanded bounding rectangle to a point on the
 * road-facing (min-Z) edge — 0 corners for an already-road-facing 'N' exit,
 * 1 corner for 'E'/'W' (nearest top corner), 2 corners for 'S' (nearest
 * bottom corner, then the top corner on the same side).
 */
function perimeterHug(p1: WorldPoint, dir: Dir, grid: GridSpec): WorldPoint[] {
  const b = lotBounds(grid);
  const m = perimeterMargin(grid);
  const expMinX = b.minX - m;
  const expMaxX = b.maxX + m;
  const expMinZ = b.minZ - m;
  const expMaxZ = b.maxZ + m;

  const TL: WorldPoint = { x: expMinX, y: 0, z: expMinZ };
  const TR: WorldPoint = { x: expMaxX, y: 0, z: expMinZ };
  const BL: WorldPoint = { x: expMinX, y: 0, z: expMaxZ };
  const BR: WorldPoint = { x: expMaxX, y: 0, z: expMaxZ };

  switch (dir) {
    case 'N': {
      // Already heading toward the road-facing edge — push straight out to
      // the expanded boundary, no perimeter detour needed.
      return [{ x: p1.x, y: 0, z: expMinZ }];
    }
    case 'E': {
      const p1Exp: WorldPoint = { x: expMaxX, y: 0, z: p1.z };
      return [p1Exp, TR];
    }
    case 'W': {
      const p1Exp: WorldPoint = { x: expMinX, y: 0, z: p1.z };
      return [p1Exp, TL];
    }
    case 'S': {
      const p1Exp: WorldPoint = { x: p1.x, y: 0, z: expMaxZ };
      const viaWest = p1.x <= 0;
      return viaWest ? [p1Exp, BL, TL] : [p1Exp, BR, TR];
    }
  }
}

/** Diagonal parking-snap offset applied just before the final slot point —
 * alternates side by slot index parity so consecutive slots don't all snap
 * in from the identical angle (spec T5 line 163: "사선 주차 스냅"). */
function preSlotOffset(slotIndex: number): { dx: number; dz: number } {
  const sign = slotIndex % 2 === 0 ? 1 : -1;
  return { dx: sign * 0.35, dz: 0.35 };
}

export interface RoutePlan {
  readonly curve: THREE.CatmullRomCurve3;
  /** Raw waypoints in build order — exposed for tests (self-intersection /
   * lot-departure checks) rather than re-derived by sampling. */
  readonly waypoints: readonly WorldPoint[];
  readonly length: number;
}

export interface BuildRouteParams {
  anchor: readonly [number, number];
  dir: Dir;
  lengthCells: number;
  slotIndex: number;
  grid: GridSpec;
}

/**
 * Builds the full exit route: lot-local drive to the boundary, perimeter hug
 * around the outside, a road-zone waypoint bending toward the target slot's
 * X, a diagonal pre-slot offset, and the slot itself.
 */
export function buildExitRoute(params: BuildRouteParams): RoutePlan {
  const { anchor, dir, lengthCells, slotIndex, grid } = params;
  const anchorTuple: [number, number] = [anchor[0], anchor[1]];
  const front = coreFrontCell(anchorTuple, dir, lengthCells);
  const frontCellPos = lotGridToWorld(front[0], front[1], grid);
  const center = vehicleCenterWorld(anchorTuple, dir, lengthCells, grid);

  const p1 = lotExitPoint(frontCellPos, dir, grid);
  const hug = perimeterHug(p1, dir, grid);
  const gateway = hug[hug.length - 1]!;

  const slotPos = slotWorld(slotIndex, grid);
  const { dx, dz } = preSlotOffset(slotIndex);
  const preSlot: WorldPoint = { x: slotPos.x + dx, y: 0, z: slotPos.z + dz };

  // Bend waypoint toward the slot's X while crossing from the gateway to the
  // pre-slot point — deliberately the MIDPOINT between those two Z values
  // (not a fixed "road zone center"), so it always sits strictly between
  // them and the route never reverses direction along Z. A fixed road-zone-
  // center Z can land on the wrong side of `gateway.z` on small grids (the
  // perimeter margin can overshoot past the road zone's own center), which
  // caused a visible self-intersecting backtrack near the gateway before
  // this fix.
  const roadWaypoint: WorldPoint = { x: (gateway.x + slotPos.x) / 2, y: 0, z: (gateway.z + preSlot.z) / 2 };

  const waypoints: WorldPoint[] = [center, p1, ...hug, roadWaypoint, preSlot, slotPos];

  const points = waypoints.map((p) => new THREE.Vector3(p.x, p.y, p.z));
  const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal');

  return { curve, waypoints, length: curve.getLength() };
}

function clamp01(t: number): number {
  return Math.min(1, Math.max(0, t));
}

/** Position along the route at normalized arc-length `t` (0..1). */
export function getPointAt(route: RoutePlan, t: number): WorldPoint {
  const p = route.curve.getPointAt(clamp01(t));
  return { x: p.x, y: p.y, z: p.z };
}

/**
 * Body heading (radians) at normalized arc-length `t` — matches
 * RendererPort.setVehicleTransform's `rotationY` convention (vehicles.ts:
 * canonical local +Z is "front", `group.rotation.y = rotationY + tiltRad`,
 * which maps local +Z to world direction (sin(rotationY), 0, cos(rotationY))
 * under three.js's rotation-Y matrix — hence atan2(tangent.x, tangent.z)).
 */
export function getTangentAt(route: RoutePlan, t: number): number {
  const tangent = route.curve.getTangentAt(clamp01(t));
  return Math.atan2(tangent.x, tangent.z);
}

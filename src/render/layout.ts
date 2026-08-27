// Zone ratios + grid<->world coordinate conversion. Single source of truth
// for layout math (plan §4 W1-T1: "이동: 격자 ↔ 월드 좌표 변환을
// src/render/layout.ts로"). Deliberately three-free — a pure math module so
// it can be unit tested without a WebGL context and so src/game/routing.ts,
// src/game/sceneBinder.ts, and src/render/camera.ts (Wave 2/3) all convert
// coordinates exactly one way. styles.css must consume the CSS variables
// injectLayoutVars() writes rather than hardcoding these ratios itself.

import { TOTAL_SLOTS } from '../core/rules';

/** A bare 3-number point — deliberately not `THREE.Vector3` so this module
 * never imports three. Callers on the render side convert 1:1. */
export interface WorldPoint {
  x: number;
  y: number;
  z: number;
}

export interface GridSpec {
  w: number;
  h: number;
}

/** World units per grid cell. */
export const CELL_SIZE = 1;

/**
 * Vertical screen-height zones (spec T5 line 165), top to bottom:
 * facade/HUD -> queue plaza -> slot strip -> road -> lot -> booster bar.
 * Values sum to 0.96; the remaining 0.04 is `safeMargin`, distributed as
 * extra breathing room rather than assigned to any single zone (spec: "+
 * 안전 마진").
 */
export const ZONE_RATIOS = {
  facadeHud: 0.17,
  queuePlaza: 0.09,
  slotStrip: 0.11,
  road: 0.04,
  lot: 0.45,
  boosterBar: 0.1,
} as const;

export type ZoneKey = keyof typeof ZONE_RATIOS;

const ZONE_ORDER: readonly ZoneKey[] = ['facadeHud', 'queuePlaza', 'slotStrip', 'road', 'lot', 'boosterBar'];

export const SAFE_MARGIN =
  1 - (Object.values(ZONE_RATIOS) as number[]).reduce((sum, ratio) => sum + ratio, 0);

/**
 * World-space depth (Z axis) of the whole scene, derived by treating the
 * lot's own depth (grid.h * CELL_SIZE) as the known quantity that equals
 * ZONE_RATIOS.lot's share of the total — every other zone's world depth
 * scales off this same total, so world layout always agrees with the CSS
 * zone ratios injectLayoutVars() exports.
 */
export function sceneDepth(grid: GridSpec): number {
  return (grid.h * CELL_SIZE) / ZONE_RATIOS.lot;
}

/** World-space Z where `zone` begins (facadeHud starts at z=0, zones stack
 * along +Z in ZONE_ORDER toward the camera/booster bar). */
export function zoneStartZ(zone: ZoneKey, grid: GridSpec): number {
  const depth = sceneDepth(grid);
  let z = 0;
  for (const key of ZONE_ORDER) {
    if (key === zone) return z;
    z += ZONE_RATIOS[key] * depth;
  }
  throw new Error(`layout: unknown zone ${String(zone)}`);
}

export function zoneWorldDepth(zone: ZoneKey, grid: GridSpec): number {
  return ZONE_RATIOS[zone] * sceneDepth(grid);
}

/** Grid (col, row) -> world point, XZ ground plane (three.js convention,
 * y up), grid centered on the world origin. */
export function gridToWorld(col: number, row: number, grid: GridSpec): WorldPoint {
  const originX = -(grid.w * CELL_SIZE) / 2;
  const originZ = -(grid.h * CELL_SIZE) / 2;
  return {
    x: originX + (col + 0.5) * CELL_SIZE,
    y: 0,
    z: originZ + (row + 0.5) * CELL_SIZE,
  };
}

/** Inverse of gridToWorld — world point -> containing grid cell. */
export function worldToGrid(point: Pick<WorldPoint, 'x' | 'z'>, grid: GridSpec): { col: number; row: number } {
  const originX = -(grid.w * CELL_SIZE) / 2;
  const originZ = -(grid.h * CELL_SIZE) / 2;
  return {
    col: Math.floor((point.x - originX) / CELL_SIZE),
    row: Math.floor((point.z - originZ) / CELL_SIZE),
  };
}

/**
 * World-space Z offset of the lot zone's own center (EA-2, plan Execution
 * Amendments: ".omc/plans/ralplan-bus-escape-web-game.md" — "gridToWorld(원점
 * 중심)와 zoneStartZ/slotWorld/spawnerWorld(존 누적 배치)의 좌표 관례
 * 불일치"). `gridToWorld` documents the LOT's own (col,row) space as centered
 * on world Z=0, but every other zone-aware helper here (`zoneStartZ`,
 * `slotWorld`, `spawnerWorld`) places zones by cumulative stacking, where the
 * lot zone sits far from Z=0 once facadeHud/queuePlaza/slotStrip/road are
 * stacked ahead of it. This is the single offset that reconciles the two —
 * every lot-space grid<->world conversion (vehicle placement, routing,
 * sceneBinder) must go through `lotGridToWorld`/`worldToLotGrid` below rather
 * than reimplementing this addition locally (that reimplementation is
 * exactly what src/render/spike.ts's old `lotWorldPoint` used to do before
 * EA-2 promoted it to this official helper).
 */
export function lotZOffset(grid: GridSpec): number {
  return zoneStartZ('lot', grid) + zoneWorldDepth('lot', grid) / 2;
}

/**
 * Grid (col, row) -> world point WITHIN THE LOT ZONE specifically — combines
 * `gridToWorld`'s per-cell math with the lot zone's actual stacked Z offset
 * (EA-2). This is the canonical conversion every lot-space caller (vehicle
 * placement, `src/game/routing.ts`, `src/game/sceneBinder.ts`) must use;
 * `gridToWorld` itself stays zone-agnostic (used directly only by
 * `slotWorld`/`spawnerWorld`/`worldToGrid`, none of which are lot-relative).
 */
export function lotGridToWorld(col: number, row: number, grid: GridSpec): WorldPoint {
  const p = gridToWorld(col, row, grid);
  return { x: p.x, y: p.y, z: p.z + lotZOffset(grid) };
}

/** Inverse of `lotGridToWorld` — a world point within the lot zone -> its
 * containing grid cell. */
export function worldToLotGrid(point: Pick<WorldPoint, 'x' | 'z'>, grid: GridSpec): { col: number; row: number } {
  return worldToGrid({ x: point.x, z: point.z - lotZOffset(grid) }, grid);
}

/**
 * World position of boarding slot `index` (0..rules.TOTAL_SLOTS-1). Slot
 * positions are fixed regardless of lock state — locked slots occupy their
 * position and just render a lock overlay (see core/types.ts SlotState
 * comment on lock state not being stored per-slot).
 */
export function slotWorld(index: number, grid: GridSpec): WorldPoint {
  if (index < 0 || index >= TOTAL_SLOTS) {
    throw new Error(`layout: slot index ${index} out of range 0..${TOTAL_SLOTS - 1}`);
  }
  const zoneDepth = zoneWorldDepth('slotStrip', grid);
  const z = zoneStartZ('slotStrip', grid) + zoneDepth / 2;
  const totalWidth = grid.w * CELL_SIZE;
  const spacing = totalWidth / TOTAL_SLOTS;
  const originX = -totalWidth / 2;
  const x = originX + (index + 0.5) * spacing;
  return { x, y: 0, z };
}

/** World position of the passenger spawner/pipeline origin (queue plaza
 * zone center, on-axis). */
export function spawnerWorld(grid: GridSpec): WorldPoint {
  const zoneDepth = zoneWorldDepth('queuePlaza', grid);
  const z = zoneStartZ('queuePlaza', grid) + zoneDepth / 2;
  return { x: 0, y: 0, z };
}

/**
 * Writes each zone ratio (as a percentage) onto `root` as a CSS custom
 * property `--zone-<kebab-key>`, plus `--zone-safe-margin`. styles.css must
 * consume these variables only — it may not redefine the ratios itself.
 */
export function injectLayoutVars(root: { style: { setProperty(name: string, value: string): void } }): void {
  for (const key of ZONE_ORDER) {
    const kebab = key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
    root.style.setProperty(`--zone-${kebab}`, `${(ZONE_RATIOS[key] * 100).toFixed(4)}%`);
  }
  root.style.setProperty('--zone-safe-margin', `${(SAFE_MARGIN * 100).toFixed(4)}%`);
}

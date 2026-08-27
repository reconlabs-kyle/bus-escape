// Measured palette (spec T5 line 164, plan §4 M2-T1: "실측 RGB"). Render-layer
// only — src/core/** never touches color literals (P1); this is the single
// source every hex/RGB value in scene.ts, vehicles.ts, people.ts, and
// effects.ts pulls from, so a palette correction only ever touches one file.

import type { ColorId } from '../core/types';

export interface RGB {
  r: number;
  g: number;
  b: number;
}

function rgb(r: number, g: number, b: number): RGB {
  return { r, g, b };
}

function toHex({ r, g, b }: RGB): number {
  return (r << 16) | (g << 8) | b;
}

/** Vehicle tint palette, indexed by ColorId 0..7, screenshot-measured RGB
 * (spec T5 line 164). Order matches the spec's listing. */
export const VEHICLE_RGB: Record<ColorId, RGB> = {
  0: rgb(59, 213, 72), // green
  1: rgb(248, 211, 72), // yellow
  2: rgb(62, 134, 254), // blue
  3: rgb(158, 66, 246), // purple
  4: rgb(56, 215, 221), // teal
  5: rgb(180, 70, 64), // maroon
  6: rgb(250, 64, 64), // red (#FA4040)
  7: rgb(246, 80, 170), // pink (#F650AA)
};

export const VEHICLE_HEX: Record<ColorId, number> = {
  0: toHex(VEHICLE_RGB[0]),
  1: toHex(VEHICLE_RGB[1]),
  2: toHex(VEHICLE_RGB[2]),
  3: toHex(VEHICLE_RGB[3]),
  4: toHex(VEHICLE_RGB[4]),
  5: toHex(VEHICLE_RGB[5]),
  6: toHex(VEHICLE_RGB[6]),
  7: toHex(VEHICLE_RGB[7]),
};

export function vehicleColor(id: ColorId): number {
  return VEHICLE_HEX[id];
}

/** Floor zone colors (spec T5 line 164). Deliberately exactly the 4 zones
 * that get 3D floor geometry in scene.ts — facadeHud and boosterBar are DOM
 * chrome with no measured floor color and no floor plane (see scene.ts). */
export const FLOOR_RGB = {
  lot: rgb(197, 209, 227),
  road: rgb(103, 112, 140),
  slotStrip: rgb(137, 146, 170),
  queuePlaza: rgb(220, 226, 246),
} as const;

export type FloorZoneKey = keyof typeof FLOOR_RGB;

export const FLOOR_HEX: Record<FloorZoneKey, number> = {
  lot: toHex(FLOOR_RGB.lot),
  road: toHex(FLOOR_RGB.road),
  slotStrip: toHex(FLOOR_RGB.slotStrip),
  queuePlaza: toHex(FLOOR_RGB.queuePlaza),
};

export const ARROW_RGB = rgb(252, 243, 254);
export const ARROW_HEX = toHex(ARROW_RGB);

/** Fixed non-tint colors used across vehicle/people meshes (not part of the
 * measured 8-color palette, but consistently reused so they live here too
 * rather than as magic literals scattered through vehicles.ts/people.ts). */
export const WINDOW_HEX = 0x1c2740; // navy
export const WHEEL_HEX = 0x24262c; // near-black
export const SEAT_HEX = 0xf3ead2; // cream (open-top exposed seats)
/** Spec T5 line 161: "밝은 루프" — the roof is a fixed bright/light color,
 * distinct from the body's 8-color tint ("색은 머티리얼 틴트 8종" refers to
 * the body only). Never varies per vehicle color. */
export const ROOF_HEX = 0xf5f6fa;

/** CSS-friendly `rgb(r, g, b)` string, for DOM (HUD/CSS) consumers that
 * can't use a hex number directly. */
export function rgbCss({ r, g, b }: RGB): string {
  return `rgb(${r}, ${g}, ${b})`;
}

// Camera setup (plan §4 M2-T1, spec T5 line 159): PerspectiveCamera fov 40,
// elevation angle ~70° from horizontal (~20° tilt off top-down), auto
// distance fit to the lot's width, resize support. Pure math + THREE.Camera
// construction — no WebGL context needed, so this is exercised directly by
// test/render.budget.test.ts.

import * as THREE from 'three';
import { CELL_SIZE, zoneStartZ, zoneWorldDepth, type GridSpec } from './layout';

export const CAMERA_FOV_DEG = 40;
/** Elevation angle above the horizon (spec: "고도각 ≈70°(수직에서 ~20°
 * 틸트)" — 70° up from horizontal is equivalently 20° off straight-down). */
export const CAMERA_ELEVATION_DEG = 70;

/**
 * Target fraction of the viewport width the lot's world-space width should
 * fill after fitCameraToGrid — the M2-T1 completion check (plan §4) requires
 * this ratio land in [0.9, 1.0]; 0.95 sits at the band's midpoint so
 * floating-point error never crosses either edge.
 */
const FIT_WIDTH_RATIO = 0.95;

export function createCamera(aspect: number): THREE.PerspectiveCamera {
  return new THREE.PerspectiveCamera(CAMERA_FOV_DEG, aspect, 0.1, 500);
}

function lotCenterZ(grid: GridSpec): number {
  return zoneStartZ('lot', grid) + zoneWorldDepth('lot', grid) / 2;
}

/**
 * Points `camera` at the lot's center and backs it off along the fixed
 * elevation angle until the lot's world-space width fills FIT_WIDTH_RATIO of
 * the viewport.
 *
 * Derivation: the elevation tilt is a pure pitch (rotation about the
 * camera's local X axis; no roll/yaw, and both camera and target sit on
 * world X=0), so the camera's local right vector stays exactly aligned with
 * world +X regardless of tilt. That means the visible width at the target's
 * focal plane is exactly `2 * distance * tan(hFov/2)` — the same formula as
 * an untilted camera — independent of CAMERA_ELEVATION_DEG.
 */
export function fitCameraToGrid(camera: THREE.PerspectiveCamera, grid: GridSpec, aspect: number): void {
  camera.aspect = aspect;

  const vFovRad = THREE.MathUtils.degToRad(camera.fov);
  const hFovRad = 2 * Math.atan(Math.tan(vFovRad / 2) * aspect);
  const lotWidth = grid.w * CELL_SIZE;
  const visibleWidth = lotWidth / FIT_WIDTH_RATIO;
  const distance = visibleWidth / (2 * Math.tan(hFovRad / 2));

  const elevationRad = THREE.MathUtils.degToRad(CAMERA_ELEVATION_DEG);
  const targetZ = lotCenterZ(grid);
  camera.position.set(0, distance * Math.sin(elevationRad), targetZ - distance * Math.cos(elevationRad));
  camera.up.set(0, 1, 0);
  camera.lookAt(0, 0, targetZ);
  camera.updateProjectionMatrix();
  // lookAt() only updates .quaternion — .matrixWorld (and the
  // .matrixWorldInverse that Vector3.project() reads) stays stale until
  // updateMatrixWorld() runs, which normally happens once per render frame.
  // Callers of fitCameraToGrid (including this module's own
  // lotWidthViewportFraction, used by test/render.budget.test.ts) need a
  // correct projection immediately, not "eventually on next render".
  camera.updateMatrixWorld(true);
}

/** Recomputes aspect + refits distance/position on a viewport resize. */
export function resizeCamera(camera: THREE.PerspectiveCamera, width: number, height: number, grid: GridSpec): void {
  fitCameraToGrid(camera, grid, width / height);
}

/**
 * Fraction of the viewport width the lot's world-space bounding box occupies
 * under `camera`'s current projection — computed by projecting the lot's 4
 * ground corners to NDC and measuring the X extent (NDC spans [-1, 1], i.e.
 * 2 units = 100% of the viewport width). Used by
 * test/render.budget.test.ts to verify the [0.9, 1.0] fit band via the
 * camera's actual projection matrix rather than re-deriving the same
 * trigonometry fitCameraToGrid used.
 */
export function lotWidthViewportFraction(camera: THREE.PerspectiveCamera, grid: GridSpec): number {
  const halfWidth = (grid.w * CELL_SIZE) / 2;
  const z = lotCenterZ(grid);
  const corners = [
    new THREE.Vector3(-halfWidth, 0, z),
    new THREE.Vector3(halfWidth, 0, z),
  ];
  const ndcXs = corners.map((corner) => corner.clone().project(camera).x);
  return (Math.max(...ndcXs) - Math.min(...ndcXs)) / 2;
}

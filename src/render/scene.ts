// WebGL scene assembly: renderer, toon shading gradient map, lights, and the
// 4 measured floor planes (plan §4 M2-T1). Split deliberately into
// WebGL-context-requiring pieces (createRenderer) and pure Object3D-graph
// builders (buildToonGradientMap, buildFloorPlanes, buildLights,
// buildBaseScene) — the builders run fine in plain Node (no canvas/GL
// context needed to construct Scene/Mesh/Light/Texture objects), which is
// exactly what test/render.budget.test.ts relies on (plan §4 M2-T5 / R7:
// "WebGLRenderer 생성 금지" in the node test path).

import * as THREE from 'three';
import type { GridSpec } from './layout';
import { zoneStartZ, zoneWorldDepth } from './layout';
import { FLOOR_HEX, type FloorZoneKey } from './palette';

/** Floor zones rendered as 3D ground planes, back-to-front along +Z in this
 * order (matches ZONE_ORDER's relative order in layout.ts, restricted to
 * the 4 zones with a measured floor color — facadeHud/boosterBar are DOM
 * chrome only, see palette.ts FLOOR_HEX). */
export const FLOOR_ZONES: readonly FloorZoneKey[] = ['queuePlaza', 'slotStrip', 'road', 'lot'];

/** 3-step toon gradient map (spec T5 line 160: "MeshToonMaterial(3단
 * gradientMap)"). Shared by every MeshToonMaterial the render layer builds
 * (vehicles.ts, people.ts, effects.ts) so lighting response is visually
 * consistent scene-wide and there is exactly one gradient texture, not one
 * per material. */
export function buildToonGradientMap(): THREE.DataTexture {
  const steps = new Uint8Array([64, 160, 255]);
  const texture = new THREE.DataTexture(steps, steps.length, 1, THREE.RedFormat);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.needsUpdate = true;
  return texture;
}

export interface SceneLights {
  directional: THREE.DirectionalLight;
  ambient: THREE.AmbientLight;
}

/** Single directional key light from the upper-right (spec T5 line 160) +
 * ambient fill. No shadow maps — real-time shadow mapping is explicitly not
 * introduced (plan §4 M2-T1 / §5 R2 mitigation 5 keeps that off the table);
 * effects.ts's blob-shadow planes stand in for cast shadows instead. */
export function buildLights(): SceneLights {
  const directional = new THREE.DirectionalLight(0xffffff, 1.6);
  directional.position.set(6, 10, 4); // upper-right, per spec
  directional.castShadow = false;
  const ambient = new THREE.AmbientLight(0xffffff, 0.55);
  return { directional, ambient };
}

/**
 * The 4 measured floor planes (lot/road/slotStrip/queuePlaza), sized and
 * positioned from layout.ts's zone math so the 3D floor always agrees with
 * the CSS zone ratios injectLayoutVars() exports. Each mesh carries
 * `userData.zone` for test/render.budget.test.ts to identify it by.
 */
export function buildFloorPlanes(grid: GridSpec): THREE.Mesh[] {
  const totalWidth = grid.w;
  return FLOOR_ZONES.map((zone) => {
    const depth = zoneWorldDepth(zone, grid);
    const geometry = new THREE.PlaneGeometry(totalWidth, depth);
    const material = new THREE.MeshToonMaterial({ color: FLOOR_HEX[zone] });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(0, 0, zoneStartZ(zone, grid) + depth / 2);
    mesh.userData.zone = zone;
    return mesh;
  });
}

/**
 * Assembles the level-independent parts of the scene: lights + floor. Vehicle
 * / passenger / effect objects are added separately by sceneBinder.ts (Wave
 * 3, M3-T4) as the level loads.
 */
export function buildBaseScene(grid: GridSpec): { scene: THREE.Scene; lights: SceneLights; floor: THREE.Mesh[] } {
  const scene = new THREE.Scene();
  const lights = buildLights();
  const floor = buildFloorPlanes(grid);
  scene.add(lights.directional, lights.ambient, ...floor);
  return { scene, lights, floor };
}

/**
 * Creates the actual WebGLRenderer bound to `canvas`. Requires a real GL
 * context — never call this from a node test (R7); it's exercised by
 * spike.ts / main.ts in the browser only.
 */
export function createRenderer(canvas: HTMLCanvasElement): THREE.WebGLRenderer {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(canvas.clientWidth || window.innerWidth, canvas.clientHeight || window.innerHeight, false);
  renderer.setClearColor(FLOOR_HEX.lot, 1);
  return renderer;
}

// Automated checks for every M2-T1..T5 "(자동 검사)" completion condition
// (plan §4 M2) plus AC#2's static rendering budget (plan §3 AC#2, R7). Pure
// node — no WebGLRenderer is ever constructed here (R7: "WebGLRenderer 생성
// 금지"); every module under test builds plain THREE.Scene/Object3D/
// BufferGeometry graphs, which run fine without a GL context.

import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { ColorId, VehicleDef } from '../src/core/types';
import { CAPACITY } from '../src/core/rules';
import { TIMINGS } from '../src/game/timings';
import { buildBaseScene, buildToonGradientMap, FLOOR_ZONES } from '../src/render/scene';
import { ZONE_RATIOS, sceneDepth, type GridSpec } from '../src/render/layout';
import { CAMERA_ELEVATION_DEG, createCamera, fitCameraToGrid, lotWidthViewportFraction } from '../src/render/camera';
import {
  boundingBoxWidth,
  buildSeatLayout,
  buildVehicleMesh,
  renderableMeshCount,
  setVehicleParked,
  setVehicleTransform,
} from '../src/render/vehicles';
import { PeopleRenderer } from '../src/render/people';
import { EffectsSystem, buildHelicopterTimeline } from '../src/render/effects';
import { buildSpikeScene, renderableObjectCount, SPIKE_VEHICLE_COUNT } from '../src/render/spike';

const TEST_GRID: GridSpec = { w: 12, h: 10 };

function makeVehicleDef(overrides: Partial<VehicleDef> = {}): VehicleDef {
  return { id: 0, kind: 'car', color: 0, dir: 'N', anchor: [0, 0], ...overrides };
}

// ---------------------------------------------------------------------------
// M2-T1 — scene, camera, palette
// ---------------------------------------------------------------------------

describe('M2-T1 scene + camera (자동 검사)', () => {
  it('builds exactly 4 floor zone planes', () => {
    const { floor } = buildBaseScene(TEST_GRID);
    expect(floor).toHaveLength(4);
    expect(new Set(floor.map((m) => m.userData.zone))).toEqual(new Set(FLOOR_ZONES));
  });

  it('each floor plane depth ratio matches layout.ts ZONE_RATIOS within ±1%', () => {
    const { floor } = buildBaseScene(TEST_GRID);
    const total = sceneDepth(TEST_GRID);
    for (const mesh of floor) {
      const zone = mesh.userData.zone as keyof typeof ZONE_RATIOS;
      const geo = mesh.geometry as THREE.PlaneGeometry;
      const depthRatio = geo.parameters.height / total;
      expect(depthRatio).toBeCloseTo(ZONE_RATIOS[zone], 2);
    }
  });

  it('camera fit lands the lot width in [0.9, 1.0] of the viewport across 3 viewports', () => {
    const viewports: [number, number][] = [
      [360, 640],
      [390, 844],
      [1280, 800],
    ];
    for (const [w, h] of viewports) {
      const camera = createCamera(w / h);
      fitCameraToGrid(camera, TEST_GRID, w / h);
      const fraction = lotWidthViewportFraction(camera, TEST_GRID);
      expect(fraction).toBeGreaterThanOrEqual(0.9);
      expect(fraction).toBeLessThanOrEqual(1.0);
    }
  });

  it('camera elevation angle is fixed at 70°', () => {
    expect(CAMERA_ELEVATION_DEG).toBe(70);
  });
});

// ---------------------------------------------------------------------------
// M2-T2 — vehicle meshes
// ---------------------------------------------------------------------------

describe('M2-T2 vehicles (자동 검사)', () => {
  const gradientMap = buildToonGradientMap();

  it('a vehicle is exactly 2 renderable meshes, parked or not', () => {
    const vm = buildVehicleMesh(makeVehicleDef({ id: 1 }), gradientMap);
    expect(renderableMeshCount(vm)).toBe(2);
    setVehicleParked(vm, true);
    expect(renderableMeshCount(vm)).toBe(2);
    setVehicleParked(vm, false);
    expect(renderableMeshCount(vm)).toBe(2);
  });

  it('car boundingBox width / shortBus boundingBox width = 0.8 ± 0.02 (CAR_VISUAL_SCALE)', () => {
    // tiltDeg pinned to 0 on both: a nonzero cosmetic yaw changes a
    // rectangular footprint's axis-aligned bounding box width independent
    // of CAR_VISUAL_SCALE, which would confound this comparison.
    const car = buildVehicleMesh(makeVehicleDef({ id: 2, kind: 'car', tiltDeg: 0 }), gradientMap);
    const shortBus = buildVehicleMesh(makeVehicleDef({ id: 3, kind: 'shortBus', tiltDeg: 0 }), gradientMap);
    setVehicleTransform(car, { x: 0, y: 0, z: 0 }, 0);
    setVehicleTransform(shortBus, { x: 0, y: 0, z: 0 }, 0);
    const ratio = boundingBoxWidth(car) / boundingBoxWidth(shortBus);
    expect(ratio).toBeGreaterThanOrEqual(0.78);
    expect(ratio).toBeLessThanOrEqual(0.82);
  });

  it('seat bench object count = capacity / 2 for every kind', () => {
    for (const kind of ['car', 'shortBus', 'longBus'] as const) {
      expect(buildSeatLayout(kind)).toHaveLength(CAPACITY[kind] / 2);
    }
  });

  it('setVehicleParked(true) hides the roof mesh and exposes the seat mesh', () => {
    const vm = buildVehicleMesh(makeVehicleDef({ id: 4, kind: 'longBus' }), gradientMap);
    expect(vm.roofMesh.visible).toBe(true);
    expect(vm.seatMesh.visible).toBe(false);
    setVehicleParked(vm, true);
    expect(vm.roofMesh.visible).toBe(false);
    expect(vm.seatMesh.visible).toBe(true);
    setVehicleParked(vm, false);
    expect(vm.roofMesh.visible).toBe(true);
    expect(vm.seatMesh.visible).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// M2-T3 — passengers
// ---------------------------------------------------------------------------

describe('M2-T3 people (자동 검사)', () => {
  const gradientMap = buildToonGradientMap();

  it('82 passengers across 8 colors render as <= 16 objects on the instanced backend', () => {
    const people = new PeopleRenderer('instanced', gradientMap);
    for (let i = 0; i < 82; i++) people.spawn(i, (i % 8) as ColorId);
    expect(people.passengerCount).toBe(82);
    expect(people.renderableObjectCount()).toBeLessThanOrEqual(16);
  });

  it.each(['instanced', 'object'] as const)('%s backend: setTransform -> getTransform round-trips', (backend) => {
    const people = new PeopleRenderer(backend, gradientMap);
    people.spawn(1, 3);
    people.setTransform(1, { x: 1.5, y: 0, z: -2.25 }, Math.PI / 3, 0.9);
    const t = people.getTransform(1);
    expect(t?.pos.x).toBeCloseTo(1.5, 5);
    expect(t?.pos.z).toBeCloseTo(-2.25, 5);
    expect(t?.rotationY).toBeCloseTo(Math.PI / 3, 5);
    expect(t?.scale).toBeCloseTo(0.9, 5);
  });

  it.each(['instanced', 'object'] as const)('%s backend: walking update(dt) runs without throwing and keeps the transform readable', (backend) => {
    const people = new PeopleRenderer(backend, gradientMap);
    people.spawn(1, 0);
    people.setTransform(1, { x: 0, y: 0, z: 0 }, 0);
    people.setWalking(1, true);
    expect(() => {
      for (let i = 0; i < 30; i++) people.update(1 / 60);
    }).not.toThrow();
    expect(people.getTransform(1)).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// M2-T4 — effects + helicopter
// ---------------------------------------------------------------------------

describe('M2-T4 effects (자동 검사)', () => {
  const gradientMap = buildToonGradientMap();

  it('blob shadow pool is exactly 1 renderable object regardless of active shadow count', () => {
    const effects = new EffectsSystem(gradientMap);
    for (let i = 0; i < 48; i++) effects.shadows.set(i, { x: i, y: 0, z: 0 });
    expect(effects.shadows.objectCount()).toBe(1);
  });

  it('particle pool is exactly 1 renderable object, and active count stays bounded after each trigger kind', () => {
    const effects = new EffectsSystem(gradientMap);
    for (const kind of ['dust', 'smokeTrail', 'confetti'] as const) {
      const before = effects.particles.activeCount();
      effects.particles.spawn(kind, { x: 0, y: 0, z: 0 });
      const after = effects.particles.activeCount();
      expect(after).toBeGreaterThan(before);
      expect(after).toBeLessThanOrEqual(100);
    }
    expect(effects.particles.objectCount()).toBe(1);
  });

  it('helicopter pickup timeline duration equals TIMINGS.helicopterPickup', () => {
    const effects = new EffectsSystem(gradientMap);
    const tl = buildHelicopterTimeline(effects.helicopter, { x: 0, y: 0, z: 0 });
    expect(tl.duration()).toBeCloseTo(TIMINGS.helicopterPickup, 5);
  });
});

// ---------------------------------------------------------------------------
// M2-T5 / AC#2 — worst-case static budget (draw-call proxy + direct
// triangle/material/geometry counts). Budget derivation: plan §3 AC#2 —
// 48 vehicles x 2 + 8-color people x 2 + 1 blob shadow + 4 floor +
// 2 helicopter + 1 particle pool = 122, +30% margin -> ceiling 160.
// ---------------------------------------------------------------------------

interface SceneBudget {
  drawCallProxy: number;
  triangles: number;
  materialInstances: number;
  geometryInstances: number;
}

function triangleCountOf(mesh: THREE.Mesh | THREE.Points): number {
  if ((mesh as THREE.Points).isPoints) return 0;
  const geo = mesh.geometry;
  const perInstance = geo.index ? geo.index.count / 3 : (geo.getAttribute('position')?.count ?? 0) / 3;
  const instances = (mesh as THREE.InstancedMesh).isInstancedMesh ? (mesh as THREE.InstancedMesh).count : 1;
  return perInstance * instances;
}

function computeSceneBudget(root: THREE.Object3D): SceneBudget {
  let triangles = 0;
  const materials = new Set<THREE.Material>();
  const geometries = new Set<THREE.BufferGeometry>();

  root.traverse((node) => {
    const isMesh = (node as THREE.Mesh).isMesh === true;
    const isPoints = (node as THREE.Points).isPoints === true;
    if (!isMesh && !isPoints) return;
    const renderable = node as THREE.Mesh | THREE.Points;
    triangles += triangleCountOf(renderable);
    geometries.add(renderable.geometry);
    const mat = renderable.material;
    if (Array.isArray(mat)) mat.forEach((m) => materials.add(m));
    else materials.add(mat);
  });

  return {
    drawCallProxy: renderableObjectCount(root),
    triangles,
    materialInstances: materials.size,
    geometryInstances: geometries.size,
  };
}

describe('M2-T5 / AC#2 worst-case static budget (자동 검사, R7 proxy)', () => {
  it('builds the documented worst case: 48 vehicles + 82 passengers + active effects', () => {
    const spike = buildSpikeScene();
    expect(spike.vehicleMeshes).toHaveLength(SPIKE_VEHICLE_COUNT);
    expect(spike.people.passengerCount).toBe(12 + 70);
  });

  it('draw-call proxy <= 160', () => {
    const spike = buildSpikeScene();
    const budget = computeSceneBudget(spike.scene);
    expect(budget.drawCallProxy).toBeLessThanOrEqual(160);
  });

  it('triangles <= 180,000, materials <= 40, geometries <= 60', () => {
    const spike = buildSpikeScene();
    const budget = computeSceneBudget(spike.scene);
    expect(budget.triangles).toBeLessThanOrEqual(180_000);
    expect(budget.materialInstances).toBeLessThanOrEqual(40);
    expect(budget.geometryInstances).toBeLessThanOrEqual(60);
  });
});

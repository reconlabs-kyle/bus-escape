// LevelData -> scene binding (plan §4 M3-T4) — the concrete three.js-backed
// RendererPort implementation main.ts injects into createApp(). Built
// entirely from the Wave 2 render/** building blocks (scene/camera/vehicles/
// people/effects/palette/three-addons) plus this lane's own layout.ts EA-2
// helpers and routing.ts — never reimplementing coordinate math locally
// (plan: "좌표 변환은 layout.ts 호출만").
//
// Split the same way render/spike.ts is (R7/R8): `buildLevelScene` is pure
// THREE object-graph construction (no WebGLRenderer, no canvas) so
// test/sceneBinder.test.ts can call it directly in node and assert
// reproduction accuracy against an arbitrary LevelData; `createSceneRenderer`
// is the browser-only RendererPort wrapper main.ts uses, owning the actual
// WebGLRenderer, render loop, and pointer-event wiring.

import gsap from 'gsap';
import * as THREE from 'three';
import type { ColorId, Dir, LevelData, VehicleDef, VehicleKind } from '../core/types';
import { CAPACITY, LENGTH, TOTAL_SLOTS } from '../core/rules';
import { VISIBLE_QUEUE } from '../core/tuning';
import { buildBaseScene, buildToonGradientMap, createRenderer } from '../render/scene';
import { createCamera, fitCameraToGrid } from '../render/camera';
import { buildSeatLayout, buildVehicleMesh, setVehicleParked, setVehicleTransform, type VehicleMesh } from '../render/vehicles';
import { PeopleRenderer } from '../render/people';
import { EffectsSystem } from '../render/effects';
import { lotGridToWorld, slotWorld, spawnerWorld, type GridSpec, type WorldPoint } from '../render/layout';
import { dirHeading, vehicleCenterWorld } from './routing';
import { TIMINGS } from './timings';
import type { RendererPort } from './renderer-port';

/** Queue-plaza display avatars use a disjoint id range from real
 * PassengerState ids (bridge.ts's setPassengerTransform/removePassenger
 * calls use those directly) — this base is far above any realistic
 * passenger count (rules.MAX_VEHICLES * max CAPACITY caps it in the low
 * hundreds). */
const QUEUE_DISPLAY_ID_BASE = 1_000_000;

const SLOT_LOCK_HEIGHT = 0.18;
const SLOT_LOCK_SIZE = 0.4;

export interface LevelScene {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly grid: GridSpec;
  readonly vehicleMeshes: Map<number, VehicleMesh>;
  readonly vehicleDefs: Map<number, VehicleDef>;
  readonly slotLockMeshes: THREE.Mesh[];
  readonly people: PeopleRenderer;
  readonly effects: EffectsSystem;
  readonly gradientMap: THREE.Texture;
}

function buildSlotLockMeshes(grid: GridSpec): THREE.Mesh[] {
  const geometry = new THREE.BoxGeometry(SLOT_LOCK_SIZE, SLOT_LOCK_HEIGHT, SLOT_LOCK_SIZE);
  const material = new THREE.MeshToonMaterial({ color: 0x2a2a2e });
  const meshes: THREE.Mesh[] = [];
  for (let i = 0; i < TOTAL_SLOTS; i++) {
    const mesh = new THREE.Mesh(geometry, material);
    const pos = slotWorld(i, grid);
    mesh.position.set(pos.x, SLOT_LOCK_HEIGHT / 2 + 0.3, pos.z);
    mesh.userData.slotIndex = i;
    mesh.visible = false;
    meshes.push(mesh);
  }
  return meshes;
}

/**
 * Pure scene construction for `level` — no WebGLRenderer/canvas involved, so
 * this runs fine in plain node (R7), which is exactly what
 * test/sceneBinder.test.ts's reproduction-accuracy checks rely on.
 */
export function buildLevelScene(level: LevelData, gradientMap: THREE.Texture = buildToonGradientMap()): LevelScene {
  const grid: GridSpec = level.grid;
  const { scene } = buildBaseScene(grid);
  const camera = createCamera(9 / 16);
  fitCameraToGrid(camera, grid, 9 / 16);

  const vehicleMeshes = new Map<number, VehicleMesh>();
  const vehicleDefs = new Map<number, VehicleDef>();
  for (const def of level.vehicles) {
    vehicleDefs.set(def.id, def);
    const vm = buildVehicleMesh(def, gradientMap);
    const pos = vehicleCenterWorld(def.anchor, def.dir, LENGTH[def.kind], grid);
    setVehicleTransform(vm, pos, dirHeading(def.dir));
    vm.group.userData.vehicleId = def.id;
    vehicleMeshes.set(def.id, vm);
    scene.add(vm.group);
  }

  const slotLockMeshes = buildSlotLockMeshes(grid);
  scene.add(...slotLockMeshes);

  const people = new PeopleRenderer('instanced', gradientMap);
  scene.add(people.root);

  const effects = new EffectsSystem(gradientMap);
  scene.add(effects.root);

  return { scene, camera, grid, vehicleMeshes, vehicleDefs, slotLockMeshes, people, effects, gradientMap };
}

/** Vehicle count / grid position / color / arrow-direction reproduction
 * accuracy check helper — exported for test/sceneBinder.test.ts rather than
 * duplicated there: for every VehicleDef in `level`, the built scene must
 * have exactly one matching VehicleMesh at the expected world position and
 * heading, with `vehicleDefs` preserving color/kind/dir unchanged. */
export function reproductionErrors(level: LevelData, built: LevelScene): string[] {
  const errors: string[] = [];
  if (built.vehicleMeshes.size !== level.vehicles.length) {
    errors.push(`vehicle count mismatch: expected ${level.vehicles.length}, got ${built.vehicleMeshes.size}`);
  }
  for (const def of level.vehicles) {
    const vm = built.vehicleMeshes.get(def.id);
    const trackedDef = built.vehicleDefs.get(def.id);
    if (!vm || !trackedDef) {
      errors.push(`vehicle ${def.id}: missing from built scene`);
      continue;
    }
    if (trackedDef.color !== def.color) errors.push(`vehicle ${def.id}: color mismatch`);
    if (trackedDef.dir !== def.dir) errors.push(`vehicle ${def.id}: dir mismatch`);
    if (trackedDef.kind !== def.kind) errors.push(`vehicle ${def.id}: kind mismatch`);

    const expectedPos = vehicleCenterWorld(def.anchor, def.dir, LENGTH[def.kind], level.grid);
    const EPS = 1e-4;
    if (Math.abs(vm.group.position.x - expectedPos.x) > EPS || Math.abs(vm.group.position.z - expectedPos.z) > EPS) {
      errors.push(`vehicle ${def.id}: world position mismatch (got ${vm.group.position.x},${vm.group.position.z}, want ${expectedPos.x},${expectedPos.z})`);
    }
    const expectedHeading = dirHeading(def.dir) + vm.tiltRad;
    const headingDiff = Math.abs(((vm.group.rotation.y - expectedHeading + Math.PI) % (2 * Math.PI)) - Math.PI);
    if (headingDiff > 1e-4) errors.push(`vehicle ${def.id}: heading mismatch`);
  }
  return errors;
}

// ---------------------------------------------------------------------------
// RendererPort implementation (browser-only from here down — createRenderer
// requires a real canvas/GL context, R7).
// ---------------------------------------------------------------------------

function seatWorldOffset(kind: VehicleKind, seatIndex: number): { x: number; z: number } {
  const layout = buildSeatLayout(kind);
  if (layout.length === 0) return { x: 0, z: 0 };
  const bench = layout[seatIndex % layout.length]!;
  return { x: bench.x, z: bench.z };
}

export function createSceneRenderer(canvas: HTMLCanvasElement): RendererPort {
  const glRenderer = createRenderer(canvas);
  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();
  const pointerListeners = new Set<(x: number, y: number) => void>();

  let level: LevelScene | null = null;
  let aspect = 16 / 9;
  let rafHandle: number | null = null;
  let last = 0;
  const lastTransform = new Map<number, { pos: WorldPoint; rotationY: number }>();
  const queueDisplayColors = new Map<number, ColorId>();

  canvas.style.touchAction = 'none';
  canvas.addEventListener('pointerdown', (ev) => {
    const rect = canvas.getBoundingClientRect();
    const x = ev.clientX - rect.left;
    const y = ev.clientY - rect.top;
    for (const cb of pointerListeners) cb(x, y);
  });

  function requireLevel(): LevelScene {
    if (!level) throw new Error('sceneBinder: loadLevel(level) must be called first');
    return level;
  }

  function disposeLevel(): void {
    if (!level) return;
    level.scene.clear();
    lastTransform.clear();
    queueDisplayColors.clear();
    level = null;
  }

  return {
    mount(root: HTMLElement): void {
      const width = root.clientWidth || canvas.clientWidth || window.innerWidth;
      const height = root.clientHeight || canvas.clientHeight || window.innerHeight;
      aspect = width / Math.max(1, height);
      glRenderer.setSize(width, height, false);
      last = performance.now();
      const loop = (now: number): void => {
        const dt = Math.min(0.1, (now - last) / 1000);
        last = now;
        if (level) {
          level.people.update(dt);
          level.effects.update(dt);
          glRenderer.render(level.scene, level.camera);
        }
        rafHandle = requestAnimationFrame(loop);
      };
      rafHandle = requestAnimationFrame(loop);
    },

    unmount(): void {
      if (rafHandle !== null) {
        cancelAnimationFrame(rafHandle);
        rafHandle = null;
      }
    },

    resize(width: number, height: number): void {
      aspect = width / Math.max(1, height);
      glRenderer.setSize(width, height, false);
      if (level) fitCameraToGrid(level.camera, level.grid, aspect);
    },

    loadLevel(newLevel: LevelData): void {
      disposeLevel();
      level = buildLevelScene(newLevel);
      fitCameraToGrid(level.camera, level.grid, aspect);
    },

    clearLevel(): void {
      disposeLevel();
    },

    setVehicleTransform(vehicleId: number, pos: WorldPoint, rotationY: number): void {
      const scene = requireLevel();
      const vm = scene.vehicleMeshes.get(vehicleId);
      if (!vm) return;
      setVehicleTransform(vm, pos, rotationY);
      lastTransform.set(vehicleId, { pos: { ...pos }, rotationY });
    },

    setVehicleParked(vehicleId: number, parked: boolean): void {
      const scene = requireLevel();
      const vm = scene.vehicleMeshes.get(vehicleId);
      if (vm) setVehicleParked(vm, parked);
    },

    setVehicleColor(vehicleId: number, color: ColorId): void {
      const scene = requireLevel();
      const oldVm = scene.vehicleMeshes.get(vehicleId);
      const def = scene.vehicleDefs.get(vehicleId);
      if (!oldVm || !def) return;
      const wasParked = !oldVm.roofMesh.visible;
      const transform = lastTransform.get(vehicleId);

      scene.scene.remove(oldVm.group);
      const newDef: VehicleDef = { ...def, color };
      const newVm = buildVehicleMesh(newDef, scene.gradientMap);
      newVm.group.userData.vehicleId = vehicleId;
      if (transform) setVehicleTransform(newVm, transform.pos, transform.rotationY);
      setVehicleParked(newVm, wasParked);
      scene.scene.add(newVm.group);
      scene.vehicleMeshes.set(vehicleId, newVm);
      scene.vehicleDefs.set(vehicleId, newDef);
    },

    removeVehicle(vehicleId: number): void {
      const scene = requireLevel();
      const vm = scene.vehicleMeshes.get(vehicleId);
      if (vm) {
        scene.scene.remove(vm.group);
        scene.vehicleMeshes.delete(vehicleId);
      }
      lastTransform.delete(vehicleId);
    },

    bumpVehicle(vehicleId: number): void {
      const scene = requireLevel();
      const vm = scene.vehicleMeshes.get(vehicleId);
      const def = scene.vehicleDefs.get(vehicleId);
      if (!vm || !def) return;
      const forward = new THREE.Vector3(0, 0, 1).applyEuler(vm.group.rotation);
      const distance = LENGTH[def.kind] * TIMINGS.tapBumpForwardRatio;
      const origin = vm.group.position.clone();
      const target = origin.clone().addScaledVector(forward, distance);
      const leg = TIMINGS.tapBumpDuration / 2;
      gsap
        .timeline()
        .to(vm.group.position, { x: target.x, y: target.y, z: target.z, duration: leg, ease: 'power1.out' })
        .to(vm.group.position, { x: origin.x, y: origin.y, z: origin.z, duration: leg, ease: 'power1.in' });
    },

    spawnPassenger(passengerId: number, color: ColorId): void {
      const scene = requireLevel();
      if (scene.people.getTransform(passengerId)) return; // idempotent re-spawn
      scene.people.spawn(passengerId, color);
    },

    setPassengerTransform(passengerId: number, pos: WorldPoint, rotationY: number): void {
      const scene = requireLevel();
      if (!scene.people.getTransform(passengerId)) return; // defensive — spawnPassenger must run first
      scene.people.setTransform(passengerId, pos, rotationY);
    },

    removePassenger(passengerId: number): void {
      const scene = requireLevel();
      scene.people.remove(passengerId);
    },

    setSlotLocked(index: number, locked: boolean): void {
      const scene = requireLevel();
      const mesh = scene.slotLockMeshes[index];
      if (mesh) mesh.visible = locked;
    },

    setQueueDisplay(queue: ColorId[]): void {
      const scene = requireLevel();
      const visible = queue.slice(0, VISIBLE_QUEUE);
      const plaza = spawnerWorld(scene.grid);

      visible.forEach((color, i) => {
        const id = QUEUE_DISPLAY_ID_BASE + i;
        const existingColor = queueDisplayColors.get(id);
        if (existingColor === undefined) {
          scene.people.spawn(id, color);
          queueDisplayColors.set(id, color);
        } else if (existingColor !== color) {
          scene.people.remove(id);
          scene.people.spawn(id, color);
          queueDisplayColors.set(id, color);
        }
        scene.people.setTransform(id, { x: plaza.x + (i - visible.length / 2) * 0.3, y: 0, z: plaza.z }, 0);
      });

      for (const [id] of queueDisplayColors) {
        if (id - QUEUE_DISPLAY_ID_BASE >= visible.length) {
          scene.people.remove(id);
          queueDisplayColors.delete(id);
        }
      }
    },

    playEffect(kind, at?: WorldPoint): void {
      const scene = requireLevel();
      if (kind === 'dust' || kind === 'smokeTrail' || kind === 'confetti') {
        scene.effects.trigger(kind, at ?? { x: 0, y: 0, z: 0 });
      } else if (kind === 'stuckShake') {
        scene.effects.trigger('stuckShake', undefined, { target: scene.scene });
      } else if (kind === 'helicopterPickup' && at) {
        scene.effects.trigger('helicopterPickup', at);
      }
    },

    pickVehicleAt(clientX: number, clientY: number): number | null {
      if (!level) return null;
      const rect = canvas.getBoundingClientRect();
      pointerNdc.set((clientX / rect.width) * 2 - 1, -(clientY / rect.height) * 2 + 1);
      raycaster.setFromCamera(pointerNdc, level.camera);
      const targets = Array.from(level.vehicleMeshes.values()).map((vm) => vm.group);
      const hits = raycaster.intersectObjects(targets, true);
      if (hits.length === 0) return null;
      let obj: THREE.Object3D | null = hits[0]!.object;
      while (obj && obj.userData.vehicleId === undefined) obj = obj.parent;
      return obj ? (obj.userData.vehicleId as number) : null;
    },

    onPointerDown(cb: (clientX: number, clientY: number) => void): () => void {
      pointerListeners.add(cb);
      return () => pointerListeners.delete(cb);
    },
  };
}

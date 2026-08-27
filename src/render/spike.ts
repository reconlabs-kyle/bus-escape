// Worst-case stress scene (plan §4 M2-T5, G3): 48 vehicles + 12 queued +
// 70 seated passengers + an active particle burst + a visible helicopter —
// the single simultaneous frame AC#2's draw-call/triangle/material/geometry
// budget is derived from (plan §3 AC#2: "차량 48 + 대기열 12 + 착석 70 +
// 파티클 풀 가동", budget derivation 96+16+1+4+2+1=122, ceiling 160).
//
// `buildSpikeScene` is pure THREE object-graph construction (no
// WebGLRenderer) so test/render.budget.test.ts can call it directly in node
// (R7). `mountSpikeApp` is the browser-only bootstrap spike.html's script
// entry uses — it owns the actual WebGLRenderer, render loop, and the
// `?perf=1` HUD.

import * as THREE from 'three';
import type { ColorId, Dir, VehicleDef, VehicleKind } from '../core/types';
import { CAPACITY } from '../core/rules';
import { buildBaseScene, buildToonGradientMap, createRenderer, FLOOR_ZONES } from './scene';
import { createCamera, fitCameraToGrid } from './camera';
import { CELL_SIZE, gridToWorld, spawnerWorld, zoneStartZ, zoneWorldDepth, type GridSpec, type WorldPoint } from './layout';
import { buildSeatLayout, buildVehicleMesh, setVehicleParked, setVehicleTransform, type VehicleMesh } from './vehicles';
import { PeopleRenderer } from './people';
import { EffectsSystem } from './effects';
import { FrameTimeRingBuffer, buildPerfOverlay, dumpPerfSnapshot, buildPerfSnapshot, type RendererInfoLike } from './perf';

export const SPIKE_GRID: GridSpec = { w: 12, h: 10 };
export const SPIKE_VEHICLE_COUNT = 48;
export const SPIKE_QUEUED_COUNT = 12;
export const SPIKE_SEATED_COUNT = 70;
/** How many of the 48 vehicles are shown open-top (parked, seats exposed) —
 * seated passengers are distributed across these. */
const SPIKE_PARKED_COUNT = 10;

const KIND_CYCLE: VehicleKind[] = ['car', 'car', 'car', 'shortBus', 'shortBus', 'longBus'];
const DIR_CYCLE: Dir[] = ['N', 'E', 'S', 'W'];

/**
 * Contract gap found while wiring this up (worth flagging to the layout.ts
 * owner / M3-T4 sceneBinder, plan §4 W1-T1): `gridToWorld` documents itself
 * as "grid centered on the world origin" — i.e. it treats the LOT's own
 * (col,row) space as centered at world Z=0 — while `zoneStartZ`/`slotWorld`/
 * `spawnerWorld` all place the lot zone at `zoneStartZ('lot', grid)`, which
 * is nowhere near Z=0 once facadeHud/queuePlaza/slotStrip/road are stacked
 * ahead of it (12x10 -> lot center at Z ≈ 14, not 0 — confirmed by running
 * both against the same grid). camera.ts's fitCameraToGrid targets the
 * zone-stack's lot Z, so anything placed via raw gridToWorld ends up
 * entirely outside the camera frustum (18+ world units away) and gets
 * frustum-culled — which is what actually happened here (a real headless
 * run showed 23 draw calls against the ~120 the node budget proxy expects
 * for this same scene, before this fix).
 *
 * `lotWorldPoint` is the local reconciliation: shift gridToWorld's
 * lot-local Z by the lot zone's actual stacked Z center. sceneBinder.ts
 * (Wave 3) will need the same offset unless layout.ts grows an official
 * helper for it.
 */
function lotWorldPoint(col: number, row: number, grid: GridSpec): WorldPoint {
  const p = gridToWorld(col, row, grid);
  const lotZ = zoneStartZ('lot', grid) + zoneWorldDepth('lot', grid) / 2;
  return { x: p.x, y: p.y, z: p.z + lotZ };
}

function buildSpikeVehicleDefs(): VehicleDef[] {
  return Array.from({ length: SPIKE_VEHICLE_COUNT }, (_, i) => ({
    id: i,
    kind: KIND_CYCLE[i % KIND_CYCLE.length]!,
    color: (i % 8) as ColorId,
    dir: DIR_CYCLE[i % DIR_CYCLE.length]!,
    anchor: [i % SPIKE_GRID.w, Math.floor(i / SPIKE_GRID.w) % SPIKE_GRID.h] as [number, number],
  }));
}

export interface SpikeScene {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  vehicleMeshes: VehicleMesh[];
  people: PeopleRenderer;
  effects: EffectsSystem;
  gradientMap: THREE.Texture;
}

/** Every renderable (visible) Mesh/Points in `object`'s subtree, counting
 * any InstancedMesh as exactly 1 regardless of instance count (R7's
 * draw-call proxy — a real renderer issues ~1 draw call per InstancedMesh
 * too, unlike per-instance Mesh duplication).
 *
 * Deliberately a manual recursion rather than THREE.Object3D.traverse():
 * traverse() always visits every descendant regardless of `.visible`, which
 * would over-count a hidden group's visible children — exactly the shape of
 * effects.ts's helicopter (`group.visible = false` wrapping a body+rotor
 * that are each individually visible). Stopping the recursion at the first
 * invisible node matches what a real renderer actually submits. */
export function renderableObjectCount(object: THREE.Object3D): number {
  if (!object.visible) return 0;
  let count = (object as THREE.Mesh).isMesh || (object as THREE.Points).isPoints ? 1 : 0;
  for (const child of object.children) count += renderableObjectCount(child);
  return count;
}

export function buildSpikeScene(): SpikeScene {
  const { scene } = buildBaseScene(SPIKE_GRID);
  const gradientMap = buildToonGradientMap();
  const camera = createCamera(9 / 16);
  fitCameraToGrid(camera, SPIKE_GRID, 9 / 16);

  const defs = buildSpikeVehicleDefs();
  const vehicleMeshes = defs.map((def) => buildVehicleMesh(def, gradientMap));
  const effects = new EffectsSystem(gradientMap);

  vehicleMeshes.forEach((vm, i) => {
    const def = defs[i]!;
    const pos = lotWorldPoint(def.anchor[0], def.anchor[1], SPIKE_GRID);
    setVehicleTransform(vm, pos, 0);
    scene.add(vm.group);
    effects.shadows.set(vm.id, pos, vm.kind === 'longBus' ? 1.4 : 1);
  });

  const parkedMeshes = vehicleMeshes.slice(0, SPIKE_PARKED_COUNT);
  for (const vm of parkedMeshes) setVehicleParked(vm, true);

  const people = new PeopleRenderer('instanced', gradientMap);
  scene.add(people.root);

  let passengerId = 0;
  const plaza = spawnerWorld(SPIKE_GRID);
  for (let i = 0; i < SPIKE_QUEUED_COUNT; i++) {
    const color = (i % 8) as ColorId;
    people.spawn(passengerId, color);
    people.setTransform(passengerId, { x: plaza.x + (i - SPIKE_QUEUED_COUNT / 2) * 0.3, y: 0, z: plaza.z }, 0);
    passengerId++;
  }

  let seatedPlaced = 0;
  let lastParkedPos = { x: 0, y: 0, z: 0 };
  outer: for (const vm of parkedMeshes) {
    const def = defs[vehicleMeshes.indexOf(vm)]!;
    const basePos = lotWorldPoint(def.anchor[0], def.anchor[1], SPIKE_GRID);
    lastParkedPos = basePos;
    const seatLayout = buildSeatLayout(vm.kind);
    const capacity = CAPACITY[vm.kind];
    for (let s = 0; s < capacity && seatedPlaced < SPIKE_SEATED_COUNT; s++) {
      const seat = seatLayout[s % seatLayout.length]!;
      const color = (seatedPlaced % 8) as ColorId;
      people.spawn(passengerId, color);
      people.setTransform(passengerId, { x: basePos.x + seat.x, y: basePos.y, z: basePos.z + seat.z }, 0);
      passengerId++;
      seatedPlaced++;
      if (seatedPlaced >= SPIKE_SEATED_COUNT) break outer;
    }
  }
  // Any remainder (more seated passengers requested than the parked
  // vehicles' combined capacity provides) still needs to exist for the
  // passenger-count budget check — stack the rest at the last parked
  // vehicle's position.
  while (seatedPlaced < SPIKE_SEATED_COUNT) {
    const color = (seatedPlaced % 8) as ColorId;
    people.spawn(passengerId, color);
    people.setTransform(passengerId, lastParkedPos, 0);
    passengerId++;
    seatedPlaced++;
  }

  scene.add(effects.root);
  effects.particles.spawn('dust', lotWorldPoint(0, 0, SPIKE_GRID));
  effects.particles.spawn('smokeTrail', lotWorldPoint(1, 1, SPIKE_GRID));
  effects.particles.spawn('confetti', lotWorldPoint(2, 2, SPIKE_GRID));
  effects.helicopter.group.visible = true;
  effects.helicopter.group.position.copy(lotWorldPoint(6, 5, SPIKE_GRID) as THREE.Vector3Like);

  return { scene, camera, vehicleMeshes, people, effects, gradientMap };
}

export { FLOOR_ZONES, CELL_SIZE };

// ---------------------------------------------------------------------------
// Browser-only bootstrap (spike.html's module entry). Guarded so importing
// this file from a node test never touches `window`/`document`.
// ---------------------------------------------------------------------------

function isBrowser(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined';
}

/** Exposed on `window` for scripts/perf-headless.ts's playwright driver to
 * pull live measurements from — see that script for the consumer side. Not
 * used by anything in the shipped game (main.ts never touches spike.ts). */
export interface SpikePerfHandle {
  getSnapshot: () => import('./perf').PerfSnapshot;
  frameCount: () => number;
}

declare global {
  interface Window {
    __busEscapePerf?: SpikePerfHandle;
  }
}

function detectBackend(renderer: THREE.WebGLRenderer): string {
  const gl = renderer.getContext();
  const dbgExt = gl.getExtension('WEBGL_debug_renderer_info');
  if (dbgExt) return String(gl.getParameter(dbgExt.UNMASKED_RENDERER_WEBGL));
  return String(gl.getParameter(gl.RENDERER));
}

export function mountSpikeApp(canvas: HTMLCanvasElement): void {
  const spike = buildSpikeScene();
  const renderer = createRenderer(canvas);
  const showPerf = new URLSearchParams(window.location.search).get('perf') === '1';
  const backend = detectBackend(renderer);

  let overlay: ReturnType<typeof buildPerfOverlay> | undefined;
  if (showPerf) {
    overlay = buildPerfOverlay(document);
    document.body.appendChild(overlay.el);
  }

  // Capacity 2000 comfortably covers a full 30s measurement window (spec
  // AC#2: "실기기 ?perf=1 30초 측정" / plan §4 M2-T5's perf:headless) even
  // at a sustained 60fps+ — only the very earliest frames of the window
  // would ever be evicted, which doesn't meaningfully move a median/p95.
  const frames = new FrameTimeRingBuffer(2000);
  const startTime = performance.now();
  let last = startTime;
  let dumped = false;

  window.__busEscapePerf = {
    getSnapshot: () => buildPerfSnapshot(frames, renderer.info as unknown as RendererInfoLike, backend),
    frameCount: () => frames.size,
  };

  function resize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    renderer.setSize(w, h, false);
    fitCameraToGrid(spike.camera, SPIKE_GRID, w / h);
  }
  window.addEventListener('resize', resize);
  resize();

  function loop(now: number): void {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    frames.push(dt * 1000);
    spike.effects.update(dt);
    spike.people.update(dt);
    renderer.render(spike.scene, spike.camera);

    if (showPerf && overlay) {
      const snapshot = buildPerfSnapshot(frames, renderer.info as unknown as RendererInfoLike, backend);
      overlay.update(snapshot);
      if (!dumped && now - startTime >= 30_000) {
        dumped = true;
        void dumpPerfSnapshot(snapshot);
      }
    }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
}

if (isBrowser()) {
  const canvas = document.querySelector<HTMLCanvasElement>('#spike-canvas');
  if (canvas) mountSpikeApp(canvas);
}

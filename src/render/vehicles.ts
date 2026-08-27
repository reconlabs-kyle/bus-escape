// Procedural vehicle meshes (plan §4 M2-T2). Every vehicle is exactly 2
// renderable meshes: a merged chassis+windows+wheels body, and a merged
// roof-block+arrow "roof" (swapped for an open-top seat mesh once parked) —
// see setVehicleParked. That 2-per-vehicle draw-call budget is what plan
// §3 AC#2's 160 ceiling is built from (48 vehicles x 2 = 96 of the 122
// baseline).
//
// Orientation convention (for src/game/sceneBinder.ts, Wave 3, to match):
// every mesh here is built in a CANONICAL local orientation with the
// vehicle's long axis (rules.LENGTH cells) along local +Z, "front"/arrow end
// toward +Z. setVehicleTransform's `rotationY` (renderer-port.ts contract)
// is applied on top of that, plus this vehicle's fixed cosmetic tilt
// (tuning.TILT_DEG_RANGE / VehicleDef.tiltDeg) — see `group.rotation.y`
// below. Grid-cell-axis alignment (rotating a N/S-facing vs E/W-facing
// vehicle) is the caller's job, not baked in here.
//
// Coloring strategy (N2 revision — see git history for the earlier,
// rejected approach): every sub-part is *vertex-colored* into one merged,
// SINGLE-MATERIAL geometry per mesh, deliberately avoiding
// mergeGeometries(..., useGroups=true)'s multi-material groups. A
// multi-material THREE.Mesh costs one real WebGL draw call *per group* —
// verified against an actual WebGLRenderer via `npm run perf:headless`,
// where a 3-group body + 2-group roof measured 254 real draw calls for the
// worst-case scene against a 160 budget, even though the simplified node
// proxy (test/render.budget.test.ts, which can't construct a real
// renderer — R7) only "saw" 120. Single-material vertex-colored meshes
// measure correctly as 1 draw call each in both the proxy and the real
// renderer.
//
// This also matches the spec better than the discarded design: T5 line 161
// calls the roof "밝은 루프" (a fixed bright/light color), distinct from
// the body's 8-color tint — so the roof needs no per-color variation at
// all, and its geometry cache is keyed by VehicleKind alone (see
// buildRoofGeometry). Body geometry is keyed by (kind, color) since its
// vertex colors do vary by color. Every mesh shares ONE MeshToonMaterial
// (vertexColors: true) — see sharedVertexColorMaterial.

import * as THREE from 'three';
import type { ColorId, VehicleDef, VehicleKind } from '../core/types';
import { CAPACITY, LENGTH } from '../core/rules';
import { CAR_VISUAL_SCALE, TILT_DEG_RANGE } from '../core/tuning';
import { CELL_SIZE, type WorldPoint } from './layout';
import { ARROW_HEX, ROOF_HEX, SEAT_HEX, WHEEL_HEX, WINDOW_HEX, vehicleColor } from './palette';
import { RoundedBoxGeometry, mergeGeometries } from './three-addons';

const CHASSIS_WIDTH = CELL_SIZE * 0.78;
const CHASSIS_HEIGHT = 0.5;
const CHASSIS_LENGTH_MARGIN = 0.86; // leaves a visual gap between adjacent cells

function chassisLength(kind: VehicleKind): number {
  return LENGTH[kind] * CELL_SIZE * CHASSIS_LENGTH_MARGIN;
}

/** mergeGeometries requires every input to be uniformly indexed or
 * uniformly non-indexed. RoundedBoxGeometry forces itself non-indexed
 * internally (three.js addon implementation detail), so every plain
 * indexed primitive it gets merged with (BoxGeometry, CylinderGeometry,
 * PlaneGeometry) needs converting first. */
function nonIndexed(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  if (!geo.index) return geo;
  const converted = geo.toNonIndexed();
  geo.dispose();
  return converted;
}

/** Paints every vertex of `geo` the same solid color (mutates in place —
 * caller owns disposal). Used instead of mergeGeometries' multi-material
 * groups so a merged multi-part shape (body: chassis+windows+wheels; roof:
 * block+arrow) still renders as exactly 1 draw call through one shared
 * MeshToonMaterial (see sharedVertexColorMaterial). */
function paintVertexColor(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const color = new THREE.Color(hex);
  const count = geo.getAttribute('position')?.count ?? 0;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    colors[i * 3] = color.r;
    colors[i * 3 + 1] = color.g;
    colors[i * 3 + 2] = color.b;
  }
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  return geo;
}

let sharedVertexColorMaterial: THREE.MeshToonMaterial | undefined;
function getSharedVertexColorMaterial(gradientMap: THREE.Texture): THREE.MeshToonMaterial {
  if (!sharedVertexColorMaterial) {
    sharedVertexColorMaterial = new THREE.MeshToonMaterial({ vertexColors: true, gradientMap });
  }
  return sharedVertexColorMaterial;
}

// ---------------------------------------------------------------------------
// Body (chassis + windows + wheels), vertex-colored into one single-material
// mesh. Geometry cached per (kind, color) since vertex colors bake the
// vehicle's palette tint directly into the buffer.
// ---------------------------------------------------------------------------

function buildBodyGeometry(kind: VehicleKind, color: ColorId): THREE.BufferGeometry {
  const length = chassisLength(kind);
  const chassis = new RoundedBoxGeometry(CHASSIS_WIDTH, CHASSIS_HEIGHT, length, 2, 0.08);
  chassis.translate(0, CHASSIS_HEIGHT / 2, 0);
  paintVertexColor(chassis, vehicleColor(color));

  const windowBand = new THREE.BoxGeometry(CHASSIS_WIDTH + 0.035, CHASSIS_HEIGHT * 0.34, length * 0.82);
  windowBand.translate(0, CHASSIS_HEIGHT * 0.66, 0);
  paintVertexColor(windowBand, WINDOW_HEX);

  const wheelRadius = 0.13;
  const wheelWidth = 0.1;
  const wheelGeo = new THREE.CylinderGeometry(wheelRadius, wheelRadius, wheelWidth, 10);
  wheelGeo.rotateZ(Math.PI / 2);
  paintVertexColor(wheelGeo, WHEEL_HEX);
  const wheelOffsetX = CHASSIS_WIDTH / 2 + wheelWidth * 0.35;
  const wheelOffsetZ = length / 2 - wheelRadius * 1.3;
  const wheels = [-1, 1].flatMap((sx) =>
    [-1, 1].map((sz) => {
      const geo = wheelGeo.clone();
      geo.translate(sx * wheelOffsetX, wheelRadius * 0.85, sz * wheelOffsetZ);
      return geo;
    }),
  );
  wheelGeo.dispose();

  const parts = [chassis, windowBand, ...wheels].map(nonIndexed);
  const merged = mergeGeometries(parts, false);
  if (!merged) throw new Error(`vehicles: failed to merge body geometry for kind=${kind} color=${color}`);
  parts.forEach((geo) => geo.dispose());
  return merged;
}

const bodyGeometryCache = new Map<string, THREE.BufferGeometry>();
function getBodyGeometry(kind: VehicleKind, color: ColorId): THREE.BufferGeometry {
  const key = `${kind}:${color}`;
  let geo = bodyGeometryCache.get(key);
  if (!geo) {
    geo = buildBodyGeometry(kind, color);
    bodyGeometryCache.set(key, geo);
  }
  return geo;
}

// ---------------------------------------------------------------------------
// Roof (block + arrow), vertex-colored into one single-material mesh. Spec
// T5 line 161: the roof is a fixed "밝은" (bright/light) color, NOT tinted
// per vehicle color like the body — so geometry is cached per KIND ONLY (no
// color axis at all), independent of how many vehicle colors are active in
// a level.
// ---------------------------------------------------------------------------

function buildRoofGeometry(kind: VehicleKind): THREE.BufferGeometry {
  const length = chassisLength(kind);
  const block = new RoundedBoxGeometry(CHASSIS_WIDTH * 0.92, 0.12, length * 0.72, 1, 0.05);
  block.translate(0, CHASSIS_HEIGHT + 0.06, 0);
  paintVertexColor(block, ROOF_HEX);

  // Direction arrow: a flat triangular wedge (3-sided cone laid on its
  // side) pointing toward local +Z, matching the body's canonical "front"
  // axis (see module doc comment) — the caller's rotationY (from
  // VehicleDef.dir) carries this around to the real heading.
  const arrow = new THREE.ConeGeometry(Math.min(CHASSIS_WIDTH, length) * 0.22, length * 0.34, 3);
  arrow.rotateX(Math.PI / 2);
  arrow.rotateY(Math.PI); // apex toward +Z instead of the default -Z
  arrow.translate(0, CHASSIS_HEIGHT + 0.13, 0);
  paintVertexColor(arrow, ARROW_HEX);

  const parts = [block, arrow].map(nonIndexed);
  const merged = mergeGeometries(parts, false);
  if (!merged) throw new Error(`vehicles: failed to merge roof geometry for kind=${kind}`);
  parts.forEach((geo) => geo.dispose());
  return merged;
}

const roofGeometryCache = new Map<VehicleKind, THREE.BufferGeometry>();
function getRoofGeometry(kind: VehicleKind): THREE.BufferGeometry {
  let geo = roofGeometryCache.get(kind);
  if (!geo) {
    geo = buildRoofGeometry(kind);
    roofGeometryCache.set(kind, geo);
  }
  return geo;
}

// ---------------------------------------------------------------------------
// Open-top seats (spec T5 line 161: "크림색 좌석 그리드"). `capacity / 2`
// bench objects (2 seats per bench), grid rows = capacity/2, cols = 2 — see
// buildSeatLayout, exercised directly by test/render.budget.test.ts's
// "좌석 오브젝트 수 = 정원/2" check independent of the merged mesh.
// ---------------------------------------------------------------------------

export interface SeatBenchLayout {
  x: number;
  z: number;
}

export function buildSeatLayout(kind: VehicleKind): SeatBenchLayout[] {
  const rows = CAPACITY[kind] / 2;
  const length = chassisLength(kind);
  const usableLength = length * 0.8;
  const rowSpacing = rows > 0 ? usableLength / rows : 0;
  const start = -usableLength / 2 + rowSpacing / 2;
  return Array.from({ length: rows }, (_, row) => ({ x: 0, z: start + row * rowSpacing }));
}

const seatMaterial = new THREE.MeshToonMaterial({ color: SEAT_HEX });
const seatGeometryCache = new Map<VehicleKind, THREE.BufferGeometry>();

function buildSeatGeometry(kind: VehicleKind): THREE.BufferGeometry {
  const layout = buildSeatLayout(kind);
  const benchWidth = CHASSIS_WIDTH * 0.8;
  const benchDepth = Math.max(0.12, (chassisLength(kind) * 0.8) / Math.max(1, layout.length) - 0.05);
  const geometries = layout.map(({ x, z }) => {
    const geo = new THREE.BoxGeometry(benchWidth, 0.16, benchDepth);
    geo.translate(x, CHASSIS_HEIGHT * 0.55, z);
    return geo;
  });
  const merged = mergeGeometries(geometries, false);
  if (!merged) throw new Error(`vehicles: failed to merge seat geometry for kind=${kind}`);
  geometries.forEach((geo) => geo.dispose());
  return merged;
}

function getSeatGeometry(kind: VehicleKind): THREE.BufferGeometry {
  let geo = seatGeometryCache.get(kind);
  if (!geo) {
    geo = buildSeatGeometry(kind);
    seatGeometryCache.set(kind, geo);
  }
  return geo;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export interface VehicleMesh {
  readonly id: number;
  readonly kind: VehicleKind;
  /** Root transform node — position/rotationY/scale are all applied here by
   * setVehicleTransform. Contains `body` and `roofGroup`. */
  readonly group: THREE.Group;
  readonly body: THREE.Mesh;
  readonly roofGroup: THREE.Group;
  readonly roofMesh: THREE.Mesh;
  readonly seatMesh: THREE.Mesh;
  /** Fixed cosmetic micro-tilt in radians (never affects grid rules), baked
   * in at build time from VehicleDef.tiltDeg or a deterministic fallback. */
  readonly tiltRad: number;
}

function deterministicTiltDeg(id: number): number {
  const [min, max] = TILT_DEG_RANGE;
  // Stable per-id pseudo-variation (not Math.random()) so repeated builds of
  // the same level look identical run to run — purely cosmetic, never seeded
  // through core/rng (P1: this file is render-layer, not core).
  const frac = (Math.sin(id * 12.9898) * 43758.5453) % 1;
  const unit = frac < 0 ? frac + 1 : frac;
  const sign = id % 2 === 0 ? 1 : -1;
  return sign * (min + unit * (max - min));
}

/** Builds a fresh mesh instance for `def`, sharing cached geometry/material
 * where possible (see module doc comment). `gradientMap` should be the one
 * shared toon gradient (scene.ts's buildToonGradientMap()). */
export function buildVehicleMesh(def: VehicleDef, gradientMap: THREE.Texture): VehicleMesh {
  const { kind, color, id } = def;
  const material = getSharedVertexColorMaterial(gradientMap);

  const body = new THREE.Mesh(getBodyGeometry(kind, color), material);
  const roofMesh = new THREE.Mesh(getRoofGeometry(kind), material);
  const seatMesh = new THREE.Mesh(getSeatGeometry(kind), seatMaterial);
  seatMesh.visible = false;

  const roofGroup = new THREE.Group();
  roofGroup.add(roofMesh, seatMesh);

  const group = new THREE.Group();
  group.add(body, roofGroup);
  if (kind === 'car') group.scale.setScalar(CAR_VISUAL_SCALE);

  const tiltRad = THREE.MathUtils.degToRad(def.tiltDeg ?? deterministicTiltDeg(id));

  return { id, kind, group, body, roofGroup, roofMesh, seatMesh, tiltRad };
}

/** Matches RendererPort.setVehicleTransform (renderer-port.ts) — `rotationY`
 * is the caller-computed heading (grid-cell-axis alignment from VehicleDef.dir
 * plus any routing curve tangent); this vehicle's fixed cosmetic tilt is
 * added on top. */
export function setVehicleTransform(vm: VehicleMesh, pos: WorldPoint, rotationY: number): void {
  vm.group.position.set(pos.x, pos.y, pos.z);
  vm.group.rotation.y = rotationY + vm.tiltRad;
}

/** Open-top transition (spec T5 line 161): hides the roof, exposes the seat
 * bench mesh — swapped in place so the "roof" slot stays exactly 1 visible
 * mesh either way (draw-call budget unaffected by parked state). */
export function setVehicleParked(vm: VehicleMesh, parked: boolean): void {
  vm.roofMesh.visible = !parked;
  vm.seatMesh.visible = parked;
}

/** World-space bounding box width (X extent) of the vehicle's rendered
 * group, honoring the car visual scale — used by
 * test/render.budget.test.ts's car/shortBus 0.8 ratio check. */
export function boundingBoxWidth(vm: VehicleMesh): number {
  const box = new THREE.Box3().setFromObject(vm.group);
  return box.max.x - box.min.x;
}

/** Renderable (visible) Mesh count for one vehicle — always 2 (body + the
 * currently-visible roof-slot mesh), regardless of parked state. Exposed for
 * tests rather than re-derived, so the "2 draw calls / vehicle" invariant is
 * asserted directly against the built mesh rather than assumed. */
export function renderableMeshCount(vm: VehicleMesh): number {
  const roofSlotVisible = vm.roofMesh.visible ? vm.roofMesh : vm.seatMesh.visible ? vm.seatMesh : null;
  return (vm.body.visible ? 1 : 0) + (roofSlotVisible ? 1 : 0);
}

// Procedural passenger characters (plan §4 M2-T3, spec T5 line 162):
// capsule+sphere skeleton-free character, MeshToonMaterial, sine-wave
// bob/waddle walk cycle, inverted-hull outline (passengers only — vehicles
// have none, spec T5 line 160).
//
// Backend-agnostic transform API (N2): callers only ever see
// setPassengerTransform/getPassengerTransform. The default backend is a
// per-color InstancedMesh pair (body + outline) — 8 active colors x 2 =
// <=16 renderable objects total regardless of passenger count, which is
// what keeps AC#2's worst case (82 passengers: 12 queued + 70 seated) inside
// the draw-call budget (an individual-Object3D backend would cost 82 x 2 =
// 164 instead). The individual-Object3D backend is kept only for debugging —
// see PeopleBackend.

import * as THREE from 'three';
import type { ColorId } from '../core/types';
import { vehicleColor } from './palette';

export type PeopleBackend = 'instanced' | 'object';

/** Upper bound on simultaneously-visible passengers of a single color —
 * sized for AC#2's worst case (82 total across <=8 colors); generous
 * headroom costs only a few KB of matrix storage, not draw calls. */
const MAX_PASSENGERS_PER_COLOR = 96;

const OUTLINE_SCALE = 1.08;

export interface PassengerTransform {
  pos: { x: number; y: number; z: number };
  rotationY: number;
  scale: number;
}

function defaultTransform(): PassengerTransform {
  return { pos: { x: 0, y: 0, z: 0 }, rotationY: 0, scale: 1 };
}

/** Capsule (torso) + sphere (head) character geometry, merged into one
 * shape, local origin at ground level (feet). Shared across every passenger
 * regardless of color/backend — color is a material property. */
function buildPersonGeometry(): THREE.BufferGeometry {
  const torso = new THREE.CapsuleGeometry(0.14, 0.22, 4, 8);
  torso.translate(0, 0.14 + 0.11, 0);
  const head = new THREE.SphereGeometry(0.1, 10, 8);
  head.translate(0, 0.14 + 0.22 + 0.1, 0);
  const merged = mergeSimple([torso, head]);
  torso.dispose();
  head.dispose();
  return merged;
}

/** Minimal local merge (position+normal+uv concat) — people geometry never
 * needs multi-material groups (color is per-instance/per-material, not
 * baked), so this avoids pulling in three-addons' group bookkeeping. */
function mergeSimple(geometries: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = new THREE.BufferGeometry();
  const attrNames = ['position', 'normal', 'uv'] as const;
  for (const name of attrNames) {
    const arrays: number[] = [];
    let itemSize = 3;
    for (const geo of geometries) {
      const attr = geo.getAttribute(name);
      if (!attr) continue;
      itemSize = attr.itemSize;
      for (let i = 0; i < attr.count; i++) {
        for (let c = 0; c < itemSize; c++) arrays.push(attr.getComponent(i, c));
      }
    }
    if (arrays.length > 0) merged.setAttribute(name, new THREE.Float32BufferAttribute(arrays, itemSize));
  }
  let indexOffset = 0;
  const indices: number[] = [];
  for (const geo of geometries) {
    const posCount = geo.getAttribute('position')?.count ?? 0;
    if (geo.index) {
      for (let i = 0; i < geo.index.count; i++) indices.push(geo.index.getX(i) + indexOffset);
    } else {
      for (let i = 0; i < posCount; i++) indices.push(i + indexOffset);
    }
    indexOffset += posCount;
  }
  merged.setIndex(indices);
  return merged;
}

let personGeometrySingleton: THREE.BufferGeometry | undefined;
function getPersonGeometry(): THREE.BufferGeometry {
  if (!personGeometrySingleton) personGeometrySingleton = buildPersonGeometry();
  return personGeometrySingleton;
}

const bodyMaterialCache = new Map<ColorId, THREE.MeshToonMaterial>();
function getBodyMaterial(color: ColorId, gradientMap: THREE.Texture): THREE.MeshToonMaterial {
  let mat = bodyMaterialCache.get(color);
  if (!mat) {
    mat = new THREE.MeshToonMaterial({ color: vehicleColor(color), gradientMap });
    bodyMaterialCache.set(color, mat);
  }
  return mat;
}

const outlineMaterialCache = new Map<ColorId, THREE.MeshBasicMaterial>();
function getOutlineMaterial(color: ColorId): THREE.MeshBasicMaterial {
  let mat = outlineMaterialCache.get(color);
  if (!mat) {
    // Inverted-hull outline: same hue, darkened ("동색 암화" — spec T5 line
    // 160), rendered back-face-only and slightly larger than the body.
    const c = new THREE.Color(vehicleColor(color)).multiplyScalar(0.45);
    mat = new THREE.MeshBasicMaterial({ color: c, side: THREE.BackSide });
    outlineMaterialCache.set(color, mat);
  }
  return mat;
}

interface PersonEntry {
  id: number;
  color: ColorId;
  transform: PassengerTransform;
  /** Only used by the 'object' backend. */
  object?: THREE.Group;
  /** Walk-cycle animation phase (radians), advanced by update(dt) while
   * `walking` is true. */
  walkPhase: number;
  walking: boolean;
}

const _matrix = new THREE.Matrix4();
const _quat = new THREE.Quaternion();
const _euler = new THREE.Euler();
const _pos = new THREE.Vector3();
const _scale = new THREE.Vector3();

/**
 * Manages every passenger's visual representation behind the backend-agnostic
 * transform API. `backend: 'instanced'` (default) is what ships; `'object'`
 * exists for debugging only (N2).
 */
export class PeopleRenderer {
  readonly root = new THREE.Group();
  private readonly entries = new Map<number, PersonEntry>();
  private readonly instancedByColor = new Map<ColorId, { body: THREE.InstancedMesh; outline: THREE.InstancedMesh }>();
  private readonly slotByColor = new Map<ColorId, Map<number, number>>(); // color -> (passengerId -> instance index)
  private readonly freeSlotsByColor = new Map<ColorId, number[]>();

  constructor(
    private readonly backend: PeopleBackend,
    private readonly gradientMap: THREE.Texture,
  ) {}

  private ensureColorBackend(color: ColorId): { body: THREE.InstancedMesh; outline: THREE.InstancedMesh } {
    let entry = this.instancedByColor.get(color);
    if (!entry) {
      const geo = getPersonGeometry();
      const body = new THREE.InstancedMesh(geo, this.getBodyMat(color), MAX_PASSENGERS_PER_COLOR);
      const outlineGeo = geo.clone().scale(OUTLINE_SCALE, OUTLINE_SCALE, OUTLINE_SCALE);
      const outline = new THREE.InstancedMesh(outlineGeo, getOutlineMaterial(color), MAX_PASSENGERS_PER_COLOR);
      body.count = 0;
      outline.count = 0;
      this.root.add(body, outline);
      entry = { body, outline };
      this.instancedByColor.set(color, entry);
      this.freeSlotsByColor.set(color, []);
      this.slotByColor.set(color, new Map());
    }
    return entry;
  }

  private getBodyMat(color: ColorId): THREE.MeshToonMaterial {
    return getBodyMaterial(color, this.gradientMap);
  }

  spawn(id: number, color: ColorId): void {
    const transform = defaultTransform();
    const entry: PersonEntry = { id, color, transform, walkPhase: 0, walking: false };
    if (this.backend === 'object') {
      const group = new THREE.Group();
      const body = new THREE.Mesh(getPersonGeometry(), this.getBodyMat(color));
      const outline = new THREE.Mesh(getPersonGeometry(), getOutlineMaterial(color));
      outline.scale.setScalar(OUTLINE_SCALE);
      group.add(body, outline);
      this.root.add(group);
      entry.object = group;
    } else {
      const { body, outline } = this.ensureColorBackend(color);
      const slots = this.freeSlotsByColor.get(color)!;
      const index = slots.length > 0 ? slots.pop()! : body.count;
      body.count = Math.max(body.count, index + 1);
      outline.count = Math.max(outline.count, index + 1);
      this.slotByColor.get(color)!.set(id, index);
    }
    this.entries.set(id, entry);
    this.applyTransform(entry);
  }

  remove(id: number): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    if (this.backend === 'object' && entry.object) {
      this.root.remove(entry.object);
      entry.object.clear();
    } else {
      const index = this.slotByColor.get(entry.color)?.get(id);
      if (index !== undefined) {
        // Park the freed instance off-screen (scale 0) rather than
        // compacting the InstancedMesh buffer — cheap and index-stable.
        this.writeInstance(entry.color, index, { pos: { x: 0, y: -1000, z: 0 }, rotationY: 0, scale: 0 });
        this.freeSlotsByColor.get(entry.color)!.push(index);
        this.slotByColor.get(entry.color)!.delete(id);
      }
    }
    this.entries.delete(id);
  }

  setTransform(id: number, pos: PassengerTransform['pos'], rotationY: number, scale = 1): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.transform = { pos: { ...pos }, rotationY, scale };
    this.applyTransform(entry);
  }

  getTransform(id: number): PassengerTransform | undefined {
    const entry = this.entries.get(id);
    return entry ? { pos: { ...entry.transform.pos }, rotationY: entry.transform.rotationY, scale: entry.transform.scale } : undefined;
  }

  setWalking(id: number, walking: boolean): void {
    const entry = this.entries.get(id);
    if (entry) entry.walking = walking;
  }

  /** Advances every walking passenger's sine-wave bob/waddle phase by `dt`
   * seconds and re-applies the resulting visual offset on top of the last
   * setTransform-supplied base transform. */
  update(dt: number): void {
    const WALK_HZ = 3.4;
    for (const entry of this.entries.values()) {
      if (!entry.walking) continue;
      entry.walkPhase += dt * WALK_HZ * Math.PI * 2;
      this.applyTransform(entry);
    }
  }

  private applyTransform(entry: PersonEntry): void {
    const bob = entry.walking ? Math.abs(Math.sin(entry.walkPhase)) * 0.05 : 0;
    const waddle = entry.walking ? Math.sin(entry.walkPhase * 0.5) * 0.06 : 0;
    const { pos, rotationY, scale } = entry.transform;
    const worldY = pos.y + bob;
    const worldRotZ = waddle;

    if (this.backend === 'object' && entry.object) {
      entry.object.position.set(pos.x, worldY, pos.z);
      entry.object.rotation.set(0, rotationY, worldRotZ);
      entry.object.scale.setScalar(scale);
      return;
    }

    const index = this.slotByColor.get(entry.color)?.get(entry.id);
    if (index === undefined) return;
    this.writeInstance(entry.color, index, { pos: { x: pos.x, y: worldY, z: pos.z }, rotationY, scale }, worldRotZ);
  }

  private writeInstance(color: ColorId, index: number, t: PassengerTransform, rotZ = 0): void {
    const entry = this.instancedByColor.get(color);
    if (!entry) return;
    _pos.set(t.pos.x, t.pos.y, t.pos.z);
    _euler.set(0, t.rotationY, rotZ);
    _quat.setFromEuler(_euler);
    _scale.setScalar(t.scale);
    _matrix.compose(_pos, _quat, _scale);
    entry.body.setMatrixAt(index, _matrix);
    entry.outline.setMatrixAt(index, _matrix);
    entry.body.instanceMatrix.needsUpdate = true;
    entry.outline.instanceMatrix.needsUpdate = true;
  }

  /** Renderable (visible) object count across every active color's
   * body+outline pair — the AC#2 budget line item ("승객 InstancedMesh 8색
   * x (본체+아웃라인) = 16"). */
  renderableObjectCount(): number {
    if (this.backend === 'object') return this.entries.size * 2;
    let count = 0;
    for (const { body, outline } of this.instancedByColor.values()) {
      if (body.count > 0) count += 1;
      if (outline.count > 0) count += 1;
    }
    return count;
  }

  get passengerCount(): number {
    return this.entries.size;
  }
}

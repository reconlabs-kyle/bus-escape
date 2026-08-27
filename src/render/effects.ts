// Particle/shadow effects + remove-booster helicopter sequence (plan §4
// M2-T4). Every effect kind funnels through exactly 3 renderable objects
// total, regardless of how many vehicles/particles are active: a single
// blob-shadow InstancedMesh, a single pooled Points system, and the
// helicopter's 2 meshes (body+cable merged, rotor separate — spec's
// "헬리콥터 2" budget line, plan §3 AC#2).

import gsap from 'gsap';
import * as THREE from 'three';
import type { WorldPoint } from './layout';
import { TIMINGS } from '../game/timings';

export type EffectKind = 'dust' | 'smokeTrail' | 'confetti' | 'stuckShake' | 'helicopterPickup';

// ---------------------------------------------------------------------------
// Blob shadows — single InstancedMesh (spec T5 line 160: "소프트 블롭
// 섀도(원형 그라데이션 평면)"). Radial alpha falloff is computed directly
// into a DataTexture (no canvas dependency, so it works identically in the
// browser and in the headless node test path — R7).
// ---------------------------------------------------------------------------

function buildRadialGradientTexture(size = 32): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  const center = (size - 1) / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x - center) / center;
      const dy = (y - center) / center;
      const dist = Math.min(1, Math.sqrt(dx * dx + dy * dy));
      const alpha = Math.max(0, 1 - dist) ** 1.6;
      const i = (y * size + x) * 4;
      data[i] = 20;
      data[i + 1] = 20;
      data[i + 2] = 24;
      data[i + 3] = Math.round(alpha * 180);
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.needsUpdate = true;
  return texture;
}

const MAX_SHADOWS = 64;

export class BlobShadowPool {
  readonly mesh: THREE.InstancedMesh;
  private readonly slotById = new Map<number, number>();
  private nextFree = 0;
  private readonly freed: number[] = [];

  constructor() {
    const geometry = new THREE.PlaneGeometry(0.9, 0.9);
    geometry.rotateX(-Math.PI / 2);
    const material = new THREE.MeshBasicMaterial({
      map: buildRadialGradientTexture(),
      transparent: true,
      depthWrite: false,
    });
    this.mesh = new THREE.InstancedMesh(geometry, material, MAX_SHADOWS);
    this.mesh.count = 0;
  }

  set(id: number, pos: WorldPoint, radius = 1): void {
    let index = this.slotById.get(id);
    if (index === undefined) {
      index = this.freed.length > 0 ? this.freed.pop()! : this.nextFree++;
      this.slotById.set(id, index);
      this.mesh.count = Math.max(this.mesh.count, index + 1);
    }
    const m = new THREE.Matrix4().compose(
      new THREE.Vector3(pos.x, pos.y + 0.002, pos.z),
      new THREE.Quaternion(),
      new THREE.Vector3(radius, 1, radius),
    );
    this.mesh.setMatrixAt(index, m);
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  remove(id: number): void {
    const index = this.slotById.get(id);
    if (index === undefined) return;
    this.mesh.setMatrixAt(index, new THREE.Matrix4().makeScale(0, 0, 0));
    this.mesh.instanceMatrix.needsUpdate = true;
    this.freed.push(index);
    this.slotById.delete(id);
  }

  /** Renderable object count — always 1 (plan §4 M2-T4 completion check). */
  objectCount(): number {
    return 1;
  }
}

// ---------------------------------------------------------------------------
// Particle pool — a single Points object shared by dust/smoke/confetti (plan
// §4 M2-T4: "컨페티(단일 Points + 재사용 풀 = 1)"). Dead particles are kept
// at the *end* of the buffer via swap-removal and excluded from rendering
// with geometry.setDrawRange, so exactly one draw call covers every active
// particle regardless of kind.
// ---------------------------------------------------------------------------

/** Per-trigger spawn counts — small, cheap bursts; kept well under the pool
 * capacity so "activeParticleCount after a trigger" always has headroom. */
const SPAWN_COUNTS: Record<'dust' | 'smokeTrail' | 'confetti', number> = {
  dust: 10,
  smokeTrail: 14,
  confetti: 40,
};

const POOL_CAPACITY = 400;

interface Particle {
  velocity: THREE.Vector3;
  life: number;
  maxLife: number;
}

export class ParticlePool {
  readonly points: THREE.Points;
  private readonly geometry: THREE.BufferGeometry;
  private readonly positions: Float32Array;
  private readonly colors: Float32Array;
  private readonly particles: Particle[] = [];
  private active = 0;

  constructor() {
    this.geometry = new THREE.BufferGeometry();
    this.positions = new Float32Array(POOL_CAPACITY * 3);
    this.colors = new Float32Array(POOL_CAPACITY * 3);
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute('color', new THREE.BufferAttribute(this.colors, 3));
    this.geometry.setDrawRange(0, 0);
    for (let i = 0; i < POOL_CAPACITY; i++) this.particles.push({ velocity: new THREE.Vector3(), life: 0, maxLife: 1 });

    const material = new THREE.PointsMaterial({
      size: 0.08,
      vertexColors: true,
      transparent: true,
      opacity: 0.85,
      sizeAttenuation: true,
      depthWrite: false,
    });
    this.points = new THREE.Points(this.geometry, material);
  }

  private spawnOne(index: number, at: WorldPoint, color: THREE.Color, speed: number, life: number): void {
    this.positions[index * 3] = at.x;
    this.positions[index * 3 + 1] = at.y;
    this.positions[index * 3 + 2] = at.z;
    this.colors[index * 3] = color.r;
    this.colors[index * 3 + 1] = color.g;
    this.colors[index * 3 + 2] = color.b;
    const dir = new THREE.Vector3((Math.random() - 0.5) * 2, Math.random() * 1.2 + 0.3, (Math.random() - 0.5) * 2)
      .normalize()
      .multiplyScalar(speed);
    const p = this.particles[index]!;
    p.velocity.copy(dir);
    p.life = life;
    p.maxLife = life;
  }

  /** Spawns a burst of `kind` at `at`. Returns the resulting active count. */
  spawn(kind: 'dust' | 'smokeTrail' | 'confetti', at: WorldPoint): number {
    const count = SPAWN_COUNTS[kind];
    const color = new THREE.Color(kind === 'confetti' ? Math.random() * 0xffffff : 0xdad4c8);
    const speed = kind === 'confetti' ? 2.2 : kind === 'smokeTrail' ? 0.8 : 1.1;
    const life = kind === 'confetti' ? 1.2 : kind === 'smokeTrail' ? 0.9 : 0.5;
    for (let n = 0; n < count && this.active < POOL_CAPACITY; n++) {
      this.spawnOne(this.active, at, color, speed, life);
      this.active++;
    }
    this.geometry.setDrawRange(0, this.active);
    this.geometry.attributes.position!.needsUpdate = true;
    this.geometry.attributes.color!.needsUpdate = true;
    return this.active;
  }

  /** Advances every active particle and reaps expired ones (swap-with-last
   * removal keeps the alive set contiguous at [0, active)). */
  update(dt: number): void {
    for (let i = this.active - 1; i >= 0; i--) {
      const p = this.particles[i]!;
      p.life -= dt;
      if (p.life <= 0) {
        this.swapRemove(i);
        continue;
      }
      p.velocity.y -= 1.6 * dt; // gravity
      this.positions[i * 3]! += p.velocity.x * dt;
      this.positions[i * 3 + 1]! += p.velocity.y * dt;
      this.positions[i * 3 + 2]! += p.velocity.z * dt;
    }
    this.geometry.setDrawRange(0, this.active);
    this.geometry.attributes.position!.needsUpdate = true;
  }

  private swapRemove(index: number): void {
    const last = this.active - 1;
    if (index !== last) {
      this.particles[index] = this.particles[last]!;
      for (let c = 0; c < 3; c++) {
        this.positions[index * 3 + c] = this.positions[last * 3 + c]!;
        this.colors[index * 3 + c] = this.colors[last * 3 + c]!;
      }
    }
    this.active = last;
  }

  activeCount(): number {
    return this.active;
  }

  /** Renderable object count — always 1 (plan §4 M2-T4 completion check). */
  objectCount(): number {
    return 1;
  }
}

// ---------------------------------------------------------------------------
// Helicopter (remove booster) — spec line 161/163, plan §4 M2-T4. Capsule
// body + cable merged into one mesh, rotor a separate spinning mesh: exactly
// the "헬리콥터 2" draw-call budget line.
// ---------------------------------------------------------------------------

export interface Helicopter {
  group: THREE.Group;
  body: THREE.Mesh;
  rotor: THREE.Mesh;
}

export function buildHelicopter(gradientMap: THREE.Texture): Helicopter {
  const capsule = new THREE.CapsuleGeometry(0.22, 0.4, 4, 8);
  const cable = new THREE.CylinderGeometry(0.015, 0.015, 1, 6);
  cable.translate(0, -0.7, 0);
  const merged = new THREE.BufferGeometry();
  // Cheap manual merge (2 simple primitives) avoids pulling in
  // three-addons' group bookkeeping for a shape this small.
  const geometries = [capsule, cable];
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  let offset = 0;
  for (const geo of geometries) {
    const pos = geo.getAttribute('position');
    const nor = geo.getAttribute('normal');
    for (let i = 0; i < pos.count; i++) {
      positions.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      normals.push(nor.getX(i), nor.getY(i), nor.getZ(i));
    }
    const index = geo.index;
    if (index) for (let i = 0; i < index.count; i++) indices.push(index.getX(i) + offset);
    offset += pos.count;
  }
  merged.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  merged.setIndex(indices);
  capsule.dispose();
  cable.dispose();

  const bodyMaterial = new THREE.MeshToonMaterial({ color: 0xe8e8ec, gradientMap });
  const body = new THREE.Mesh(merged, bodyMaterial);

  const rotorGeometry = new THREE.BoxGeometry(1.1, 0.02, 0.06);
  const rotorMaterial = new THREE.MeshBasicMaterial({ color: 0x2a2a2e });
  const rotor = new THREE.Mesh(rotorGeometry, rotorMaterial);
  rotor.position.y = 0.26;

  const group = new THREE.Group();
  group.add(body, rotor);
  group.visible = false;
  return { group, body, rotor };
}

/**
 * Descend -> pickup -> ascend GSAP timeline for the remove booster (spec:
 * "1.2s"). Total duration is exactly TIMINGS.helicopterPickup, split
 * 40/20/40% across the 3 phases — test/render.budget.test.ts asserts
 * `timeline.duration() === TIMINGS.helicopterPickup`.
 */
export function buildHelicopterTimeline(heli: Helicopter, at: WorldPoint, onRemoved?: () => void): gsap.core.Timeline {
  const total = TIMINGS.helicopterPickup;
  const descend = total * 0.4;
  const pickup = total * 0.2;
  const ascend = total * 0.4;

  const startY = at.y + 3;
  heli.group.position.set(at.x, startY, at.z);
  heli.group.visible = true;

  const tl = gsap.timeline({
    onStart: () => {
      heli.group.visible = true;
    },
    onComplete: () => {
      heli.group.visible = false;
    },
  });
  tl.to(heli.group.position, { y: at.y + 0.6, duration: descend, ease: 'power1.in' });
  tl.to({}, { duration: pickup, onComplete: () => onRemoved?.() });
  tl.to(heli.group.position, { y: startY, duration: ascend, ease: 'power1.out' });
  gsap.to(heli.rotor.rotation, { y: `+=${Math.PI * 8}`, duration: total, ease: 'none' });
  return tl;
}

// ---------------------------------------------------------------------------
// Aggregate system — what sceneBinder.ts / bridge.ts (Wave 3) talk to.
// ---------------------------------------------------------------------------

export class EffectsSystem {
  readonly root = new THREE.Group();
  readonly shadows = new BlobShadowPool();
  readonly particles = new ParticlePool();
  readonly helicopter: Helicopter;

  constructor(gradientMap: THREE.Texture) {
    this.helicopter = buildHelicopter(gradientMap);
    this.root.add(this.shadows.mesh, this.particles.points, this.helicopter.group);
  }

  trigger(kind: EffectKind, at?: WorldPoint, opts?: { target?: THREE.Object3D; onRemoved?: () => void }): void {
    if ((kind === 'dust' || kind === 'smokeTrail' || kind === 'confetti') && at) {
      this.particles.spawn(kind, at);
      return;
    }
    if (kind === 'stuckShake' && opts?.target) {
      shakeObject3D(opts.target);
      return;
    }
    if (kind === 'helicopterPickup' && at) {
      buildHelicopterTimeline(this.helicopter, at, opts?.onRemoved);
    }
  }

  update(dt: number): void {
    this.particles.update(dt);
  }
}

/** Deadlock feedback shake (spec T5 line 163). A small GSAP yoyo on the
 * target's local X position/rotation, total duration TIMINGS.stuckShake. */
export function shakeObject3D(target: THREE.Object3D): gsap.core.Timeline {
  const originalX = target.position.x;
  const tl = gsap.timeline({ onComplete: () => (target.position.x = originalX) });
  const bump = 0.06;
  const leg = TIMINGS.stuckShake / 4;
  tl.to(target.position, { x: originalX + bump, duration: leg, ease: 'power1.inOut' });
  tl.to(target.position, { x: originalX - bump, duration: leg * 2, ease: 'power1.inOut' });
  tl.to(target.position, { x: originalX, duration: leg, ease: 'power1.inOut' });
  return tl;
}

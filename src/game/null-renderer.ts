// Test-only no-op RendererPort (plan §4 M3-T5). Records every call instead
// of touching a real scene, so headless tests (bridge.test.ts,
// app.headless.test.ts) can assert on what WOULD have been drawn without a
// WebGL context — this is what makes `createApp({ renderer: nullRenderer,
// bridge: 'immediate', levels })` (AC#1) possible in plain Node.

import type { ColorId, LevelData } from '../core/types';
import type { RendererPort } from './renderer-port';
import type { WorldPoint } from '../render/layout';

export type RendererCall =
  | { method: 'mount' }
  | { method: 'unmount' }
  | { method: 'resize'; width: number; height: number }
  | { method: 'loadLevel'; level: LevelData }
  | { method: 'clearLevel' }
  | { method: 'setVehicleTransform'; vehicleId: number; pos: WorldPoint; rotationY: number }
  | { method: 'setVehicleParked'; vehicleId: number; parked: boolean }
  | { method: 'setVehicleColor'; vehicleId: number; color: ColorId }
  | { method: 'removeVehicle'; vehicleId: number }
  | { method: 'bumpVehicle'; vehicleId: number }
  | { method: 'spawnPassenger'; passengerId: number; color: ColorId }
  | { method: 'setPassengerTransform'; passengerId: number; pos: WorldPoint; rotationY: number }
  | { method: 'removePassenger'; passengerId: number }
  | { method: 'setSlotLocked'; index: number; locked: boolean }
  | { method: 'setQueueDisplay'; queue: ColorId[] }
  | { method: 'playEffect'; kind: string; at?: WorldPoint };

export interface NullRenderer extends RendererPort {
  /** Append-only call log — tests assert on the tail/filtered subsets. */
  readonly calls: RendererCall[];
  /** What pickVehicleAt() should return for subsequent calls (test hook for
   * game/input.ts's picking-driven tap flow). */
  setPickResult(vehicleId: number | null): void;
  /** Manually fires a pointerdown as if the user tapped at (clientX,
   * clientY) — the only way input.ts's subscribers get invoked under this
   * renderer, since there is no real canvas. */
  firePointerDown(clientX: number, clientY: number): void;
  clearCalls(): void;
}

export function createNullRenderer(): NullRenderer {
  const calls: RendererCall[] = [];
  let pickResult: number | null = null;
  const pointerListeners = new Set<(x: number, y: number) => void>();

  return {
    calls,
    setPickResult(vehicleId) {
      pickResult = vehicleId;
    },
    firePointerDown(x, y) {
      for (const listener of pointerListeners) listener(x, y);
    },
    clearCalls() {
      calls.length = 0;
    },

    mount() {
      calls.push({ method: 'mount' });
    },
    unmount() {
      calls.push({ method: 'unmount' });
    },
    resize(width, height) {
      calls.push({ method: 'resize', width, height });
    },
    loadLevel(level) {
      calls.push({ method: 'loadLevel', level });
    },
    clearLevel() {
      calls.push({ method: 'clearLevel' });
    },
    setVehicleTransform(vehicleId, pos, rotationY) {
      calls.push({ method: 'setVehicleTransform', vehicleId, pos: { ...pos }, rotationY });
    },
    setVehicleParked(vehicleId, parked) {
      calls.push({ method: 'setVehicleParked', vehicleId, parked });
    },
    setVehicleColor(vehicleId, color) {
      calls.push({ method: 'setVehicleColor', vehicleId, color });
    },
    removeVehicle(vehicleId) {
      calls.push({ method: 'removeVehicle', vehicleId });
    },
    bumpVehicle(vehicleId) {
      calls.push({ method: 'bumpVehicle', vehicleId });
    },
    spawnPassenger(passengerId, color) {
      calls.push({ method: 'spawnPassenger', passengerId, color });
    },
    setPassengerTransform(passengerId, pos, rotationY) {
      calls.push({ method: 'setPassengerTransform', passengerId, pos: { ...pos }, rotationY });
    },
    removePassenger(passengerId) {
      calls.push({ method: 'removePassenger', passengerId });
    },
    setSlotLocked(index, locked) {
      calls.push({ method: 'setSlotLocked', index, locked });
    },
    setQueueDisplay(queue) {
      calls.push({ method: 'setQueueDisplay', queue: queue.slice() });
    },
    playEffect(kind, at) {
      calls.push({ method: 'playEffect', kind, at: at ? { ...at } : undefined });
    },
    pickVehicleAt() {
      return pickResult;
    },
    onPointerDown(cb) {
      pointerListeners.add(cb);
      return () => pointerListeners.delete(cb);
    },
  };
}

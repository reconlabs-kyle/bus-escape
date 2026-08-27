// Simulation event contract. Frozen at W1-T1 alongside types.ts — the game
// bridge (src/game/bridge.ts, Wave 3) subscribes to these and routes them to
// per-resource GSAP timelines; the core only ever emits, never renders.

import type { ColorId } from './types';

export type SimEvent =
  | { type: 'vehicleExited'; vehicleId: number; slot: number }
  | { type: 'vehicleBumped'; vehicleId: number; reason: 'blocked' | 'noSlot' }
  | { type: 'vehicleParked'; vehicleId: number; slot: number }
  | {
      type: 'passengerBoarded';
      passengerId: number;
      vehicleId: number;
      slot: number;
      seatIndex: number;
      color: ColorId;
      remaining: number;
    }
  | { type: 'vehicleDeparted'; vehicleId: number; slot: number }
  /** Remove booster (helicopter). */
  | { type: 'vehicleRemoved'; vehicleId: number }
  /** Remix booster. */
  | { type: 'vehicleRecolored'; vehicleId: number; color: ColorId }
  | { type: 'queueChanged'; reason: 'sort' | 'remove' | 'remix'; queue: ColorId[] }
  /** Slot unlock (R9) — a normal stuck-escape path, not just a purchase. */
  | { type: 'slotsUnlocked'; unlockedSlots: number }
  | { type: 'stuck' }
  | { type: 'win' };

/**
 * Delivery envelope. `seq` lives here, not in SimState — it is a monotonic
 * emission counter for ordering/dedup, not part of the deterministic
 * snapshot. It is also NOT a generation/epoch identifier: the render bridge
 * (src/game/bridge.ts) owns a separate `epoch` counter for that, incremented
 * on clear() — reusing `seq` for that purpose is an explicitly rejected
 * design (see plan §5 R5, ADR-2 follow-ups).
 */
export interface SimEmission {
  seq: number;
  event: SimEvent;
}

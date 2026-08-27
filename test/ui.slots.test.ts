// @vitest-environment jsdom
//
// M4-T3 locked-slot-strip automated checks (plan §4 M4-T3 completion
// condition): unlocking a slot increments snapshot().unlockedSlots and
// deducts exactly tuning.SLOT_UNLOCK_COSTS[i] coins, and — when it clears a
// deadlock — recovers status to 'playing'; a purchase persists through the
// save store.

import { describe, expect, it } from 'vitest';
import type { LevelData } from '../src/core/types';
import { createApp } from '../src/game/app';
import { createNullRenderer } from '../src/game/null-renderer';
import { buildShell } from '../src/ui/shell';
import { createSlots } from '../src/ui/slots';
import { createSaveStore, type StorageLike } from '../src/ui/save';
import { FREE_SLOTS } from '../src/core/rules';
import { SLOT_UNLOCK_COSTS } from '../src/core/tuning';

class MemoryStorage implements StorageLike {
  private data = new Map<string, string>();
  getItem(key: string): string | null {
    return this.data.has(key) ? (this.data.get(key) as string) : null;
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
}

// vehicleCount same-color cars vs. an entirely-different-color queue — once
// every one of the `unlockedSlots` active slots fills, this deadlocks
// (rule 7). Mirrors test/app.economy.test.ts's fixture (kept local per this
// project's "don't reach across test files" convention).
function deadlockLevel(id: number, vehicleCount: number): LevelData {
  return {
    id,
    grid: { w: vehicleCount, h: 2 },
    vehicles: Array.from({ length: vehicleCount }, (_, i) => ({
      id: i + 1,
      kind: 'car' as const,
      color: 1 as const,
      dir: 'N' as const,
      anchor: [i, 1] as [number, number],
    })),
    queue: Array.from({ length: vehicleCount }, () => 0 as const),
    freeSlots: FREE_SLOTS,
    difficulty: 4,
  };
}

function mountShellIn(): HTMLDivElement {
  const shell = buildShell();
  document.body.append(shell);
  return shell;
}

function slotEl(shell: HTMLElement, index: number): HTMLDivElement {
  return shell.querySelector<HTMLDivElement>(`[data-role="slot"][data-slot-index="${index}"]`)!;
}

describe('ui/slots.ts', () => {
  it('renders each locked slot\'s SLOT_UNLOCK_COSTS price and the hud-slot--locked class', () => {
    const shell = mountShellIn();
    const storage = new MemoryStorage();
    const store = createSaveStore(storage);
    const level = deadlockLevel(701, FREE_SLOTS);
    const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
    app.loadLevel(701);
    const slots = createSlots({ root: shell, app });

    for (let i = 0; i < FREE_SLOTS; i++) {
      expect(slotEl(shell, i).classList.contains('hud-slot--locked')).toBe(false);
    }
    for (let i = FREE_SLOTS; i < FREE_SLOTS + SLOT_UNLOCK_COSTS.length; i++) {
      const el = slotEl(shell, i);
      expect(el.classList.contains('hud-slot--locked')).toBe(true);
      expect(el.querySelector('[data-role="slot-cost"]')?.textContent).toBe(String(SLOT_UNLOCK_COSTS[i - FREE_SLOTS]));
    }

    slots.dispose();
    shell.remove();
  });

  it('unlocking the next slot deducts exactly SLOT_UNLOCK_COSTS[0], increments unlockedSlots, and persists', () => {
    const shell = mountShellIn();
    const storage = new MemoryStorage();
    const store = createSaveStore(storage);
    store.save({ v: 1, level: 1, coins: SLOT_UNLOCK_COSTS[0], boosters: { sort: 0, remix: 0, remove: 0 }, unlockedSlots: FREE_SLOTS });
    const level = deadlockLevel(702, FREE_SLOTS);
    const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
    app.loadLevel(702);
    const slots = createSlots({ root: shell, app });

    slotEl(shell, FREE_SLOTS).click();

    expect(app.saveData.unlockedSlots).toBe(FREE_SLOTS + 1);
    expect(app.saveData.coins).toBe(0);
    expect(app.sim.snapshot().unlockedSlots).toBe(FREE_SLOTS + 1);
    expect(slotEl(shell, FREE_SLOTS).classList.contains('hud-slot--locked')).toBe(false);
    expect(slotEl(shell, FREE_SLOTS).querySelector('[data-role="slot-cost"]')?.textContent).toBe('');

    // persisted — a fresh store reading the same backing storage agrees
    expect(createSaveStore(storage).load().unlockedSlots).toBe(FREE_SLOTS + 1);

    slots.dispose();
    shell.remove();
  });

  it('clicking a locked slot that is NOT the next one in order is a no-op', () => {
    const shell = mountShellIn();
    const storage = new MemoryStorage();
    const store = createSaveStore(storage);
    store.save({
      v: 1,
      level: 1,
      coins: SLOT_UNLOCK_COSTS[1],
      boosters: { sort: 0, remix: 0, remove: 0 },
      unlockedSlots: FREE_SLOTS,
    });
    const level = deadlockLevel(703, FREE_SLOTS);
    const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
    app.loadLevel(703);
    const slots = createSlots({ root: shell, app });

    slotEl(shell, FREE_SLOTS + 1).click(); // skips over FREE_SLOTS
    expect(app.saveData.unlockedSlots).toBe(FREE_SLOTS);
    expect(app.saveData.coins).toBe(SLOT_UNLOCK_COSTS[1]);

    slots.dispose();
    shell.remove();
  });

  it('an insufficient-balance click leaves saveData and the DOM unchanged', () => {
    const shell = mountShellIn();
    const storage = new MemoryStorage();
    const store = createSaveStore(storage);
    store.save({
      v: 1,
      level: 1,
      coins: SLOT_UNLOCK_COSTS[0] - 1,
      boosters: { sort: 0, remix: 0, remove: 0 },
      unlockedSlots: FREE_SLOTS,
    });
    const level = deadlockLevel(704, FREE_SLOTS);
    const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
    app.loadLevel(704);
    const slots = createSlots({ root: shell, app });

    slotEl(shell, FREE_SLOTS).click();
    expect(app.saveData.unlockedSlots).toBe(FREE_SLOTS);
    expect(slotEl(shell, FREE_SLOTS).classList.contains('hud-slot--locked')).toBe(true);

    slots.dispose();
    shell.remove();
  });

  it('unlocking a slot can clear a deadlock end to end (status recovers to playing)', () => {
    const shell = mountShellIn();
    const storage = new MemoryStorage();
    const store = createSaveStore(storage);
    store.save({ v: 1, level: 1, coins: SLOT_UNLOCK_COSTS[0], boosters: { sort: 0, remix: 0, remove: 0 }, unlockedSlots: FREE_SLOTS });
    const level = deadlockLevel(705, FREE_SLOTS);
    const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
    app.loadLevel(705);
    const slots = createSlots({ root: shell, app });

    for (const vehicle of level.vehicles) app.sim.tap(vehicle.id);
    expect(app.status).toBe('stuck');

    slotEl(shell, FREE_SLOTS).click();
    expect(app.status).toBe('playing');

    slots.dispose();
    shell.remove();
  });

  it('resyncs the locked/unlocked visual when sim.setUnlockedSlots() is called directly, bypassing app.unlockNextSlot() entirely', () => {
    // Regression (Wave 4 round-2 verification): sim.setUnlockedSlots(n) is
    // a publicly-exposed SimApi method, callable directly on app.sim
    // without going through the economy purchase flow at all — that path
    // fires no onSaveDataChange/onLevelChange (neither saveData nor the
    // level changed), only the sim's own 'slotsUnlocked' SimEvent, which
    // slots.ts previously didn't subscribe to at all, leaving the lock
    // visual permanently stale for this path.
    const shell = mountShellIn();
    const level = deadlockLevel(706, FREE_SLOTS);
    const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level] }); // no economy adapter needed — this path never touches saveData
    app.loadLevel(706);
    const slots = createSlots({ root: shell, app });

    expect(slotEl(shell, FREE_SLOTS).classList.contains('hud-slot--locked')).toBe(true);

    app.sim.setUnlockedSlots(FREE_SLOTS + 1); // bypasses app.unlockNextSlot()

    expect(app.sim.snapshot().unlockedSlots).toBe(FREE_SLOTS + 1);
    expect(slotEl(shell, FREE_SLOTS).classList.contains('hud-slot--locked')).toBe(false);
    expect(slotEl(shell, FREE_SLOTS).querySelector('[data-role="slot-cost"]')?.textContent).toBe('');

    slots.dispose();
    shell.remove();
  });
});

// @vitest-environment jsdom
//
// M4-T4 modal automated checks (plan §4 M4-T4): win (reward + next-level /
// endless-entry), stuck (advisory, dismissable, restart/booster hint) vs.
// lost (terminal, not backdrop-dismissable, restart-only), settings
// (sound-toggle placeholder + restart), and the imperative endless-loading
// show/hide pair main.ts drives around Web Worker generation.

import { describe, expect, it } from 'vitest';
import type { LevelData } from '../src/core/types';
import { createApp } from '../src/game/app';
import { createNullRenderer } from '../src/game/null-renderer';
import { buildShell } from '../src/ui/shell';
import { createModals } from '../src/ui/modals';
import { createSaveStore, type StorageLike } from '../src/ui/save';
import { generateLevel } from '../src/core/generator';
import { levelReward } from '../src/core/tuning';
import { FREE_SLOTS } from '../src/core/rules';
import { smallGeneratorParams } from './fixtures';

class MemoryStorage implements StorageLike {
  private data = new Map<string, string>();
  getItem(key: string): string | null {
    return this.data.has(key) ? (this.data.get(key) as string) : null;
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
}

function deadlockLevel(id: number, vehicleCount = FREE_SLOTS): LevelData {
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

describe('ui/modals.ts — win modal', () => {
  it('shows the reward earned and a "다음 레벨" button that advances the app', () => {
    const shell = mountShellIn();
    const storage = new MemoryStorage();
    const store = createSaveStore(storage);
    store.save({ v: 1, level: 1, coins: 0, boosters: { sort: 0, remix: 0, remove: 0 }, unlockedSlots: FREE_SLOTS });

    const first = generateLevel(smallGeneratorParams({ id: 801, seed: 801 }));
    const second = generateLevel(smallGeneratorParams({ id: 802, seed: 802 }));
    if (!first || !second) throw new Error('ui.modals.test: level generation failed');

    const app = createApp({
      renderer: createNullRenderer(),
      bridge: 'immediate',
      levels: [first.level, second.level],
      economy: { store },
    });
    app.loadLevel(first.level.id);
    const modals = createModals({ root: shell, app, isLastCuratedLevel: () => false, onEnterEndless: () => {} });

    for (const vehicleId of first.taps) app.sim.tap(vehicleId); // D1: tap() alone auto-settles
    expect(app.status).toBe('won');

    const rewardEl = shell.querySelector('[data-role="win-reward"]');
    expect(rewardEl?.textContent).toBe(`+${levelReward(first.level.difficulty)}코인`);
    expect(shell.querySelector('[data-role="win-enter-endless"]')).toBeNull();

    shell.querySelector<HTMLButtonElement>('[data-role="win-next-level"]')!.click();
    expect(shell.querySelector('[data-role="modal-card"]')).toBeNull(); // closed
    expect(app.saveData.level).toBe(second.level.id); // advanced

    modals.dispose();
    shell.remove();
  });

  it('shows "무한 모드 시작" instead of "다음 레벨" when isLastCuratedLevel matches, and calls onEnterEndless', () => {
    const shell = mountShellIn();
    // A trivially winnable single-vehicle level: 1 car color 0, queue all
    // color 0 (matches the car's own 4-seat capacity).
    const winnable: LevelData = {
      id: 803,
      grid: { w: 2, h: 2 },
      vehicles: [{ id: 1, kind: 'car', color: 0, dir: 'N', anchor: [0, 1] }],
      queue: [0, 0, 0, 0],
      freeSlots: FREE_SLOTS,
      difficulty: 1,
    };

    // An economy adapter is required here — showWin() reads the just-won
    // level's id off app.saveData.level (the only place AppApi tracks
    // "which level is current"), which without an adapter stays pinned at
    // defaultSaveData()'s level (1) forever.
    const store = createSaveStore(new MemoryStorage());
    const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [winnable], economy: { store } });
    app.loadLevel(winnable.id);
    let enteredEndless = 0;
    const modals = createModals({
      root: shell,
      app,
      isLastCuratedLevel: (id) => id === 803,
      onEnterEndless: () => enteredEndless++,
    });

    app.sim.tap(1); // D1: auto-settles — no manual .settle() needed
    expect(app.status).toBe('won');

    expect(shell.querySelector('[data-role="win-next-level"]')).toBeNull();
    const endlessButton = shell.querySelector<HTMLButtonElement>('[data-role="win-enter-endless"]');
    expect(endlessButton).not.toBeNull();
    endlessButton!.click();

    expect(enteredEndless).toBe(1);
    expect(shell.querySelector('[data-role="modal-card"]')).toBeNull();

    modals.dispose();
    shell.remove();
  });
});

describe('ui/modals.ts — stuck vs. lost', () => {
  it('stuck: advisory card, backdrop-dismissable, restart button works', () => {
    const shell = mountShellIn();
    const level = deadlockLevel(804);
    const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level] });
    app.loadLevel(level.id);
    const modals = createModals({ root: shell, app, isLastCuratedLevel: () => false, onEnterEndless: () => {} });

    for (const vehicle of level.vehicles) app.sim.tap(vehicle.id);
    expect(app.status).toBe('stuck');
    expect(shell.querySelector('[data-role="modal-card"]')).not.toBeNull();

    const overlay = shell.querySelector<HTMLDivElement>('[data-role="modal-overlay"]')!;
    overlay.dispatchEvent(new Event('click', { bubbles: true }));
    // dispatched directly on overlay (event.target === overlay) — dismissible
    expect(shell.querySelector('[data-role="modal-card"]')).toBeNull();

    modals.dispose();
    shell.remove();
  });

  it('stuck: restart button closes the modal and restarts the sim', () => {
    const shell = mountShellIn();
    const level = deadlockLevel(805);
    const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level] });
    app.loadLevel(level.id);
    const modals = createModals({ root: shell, app, isLastCuratedLevel: () => false, onEnterEndless: () => {} });

    for (const vehicle of level.vehicles) app.sim.tap(vehicle.id);
    expect(app.status).toBe('stuck');

    shell.querySelector<HTMLButtonElement>('[data-role="deadlock-restart"]')!.click();
    expect(app.status).toBe('playing');
    expect(shell.querySelector('[data-role="modal-card"]')).toBeNull();

    modals.dispose();
    shell.remove();
  });

  it('lost: terminal card, NOT backdrop-dismissable, only restart clears it', () => {
    const shell = mountShellIn();
    const storage = new MemoryStorage();
    const store = createSaveStore(storage);
    store.save({ v: 1, level: 1, coins: 0, boosters: { sort: 0, remix: 0, remove: 0 }, unlockedSlots: 7 }); // TOTAL_SLOTS, nothing to unlock
    const level = deadlockLevel(806, 7);
    const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
    app.loadLevel(806);
    const modals = createModals({ root: shell, app, isLastCuratedLevel: () => false, onEnterEndless: () => {} });

    for (const vehicle of level.vehicles) app.sim.tap(vehicle.id);
    expect(app.status).toBe('lost');
    expect(shell.querySelector('[data-role="deadlock-dismiss"]')).toBeNull(); // no dismiss affordance at all

    const overlay = shell.querySelector<HTMLDivElement>('[data-role="modal-overlay"]')!;
    overlay.dispatchEvent(new Event('click', { bubbles: true }));
    expect(shell.querySelector('[data-role="modal-card"]')).not.toBeNull(); // still open

    shell.querySelector<HTMLButtonElement>('[data-role="deadlock-restart"]')!.click();
    expect(app.status).toBe('playing');
    expect(shell.querySelector('[data-role="modal-card"]')).toBeNull();

    modals.dispose();
    shell.remove();
  });
});

describe('ui/modals.ts — settings and endless loading', () => {
  it('showSettings() opens a card with a disabled sound toggle and working restart/close', () => {
    const shell = mountShellIn();
    const level = deadlockLevel(807);
    const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level] });
    app.loadLevel(level.id);
    const modals = createModals({ root: shell, app, isLastCuratedLevel: () => false, onEnterEndless: () => {} });

    modals.showSettings();
    const soundToggle = shell.querySelector<HTMLInputElement>('[data-role="settings-sound-toggle"]');
    expect(soundToggle?.disabled).toBe(true);

    shell.querySelector<HTMLButtonElement>('[data-role="settings-close"]')!.click();
    expect(shell.querySelector('[data-role="modal-card"]')).toBeNull();

    modals.showSettings();
    // Park exactly ONE of the 4 vehicles — deliberately not all of them,
    // since tapping every one would trigger this fixture's own 'stuck'
    // transition and modals.ts's reactive status handling would replace
    // this settings card with the stuck-advisory one before the restart
    // button below could be clicked.
    app.sim.tap(level.vehicles[0]!.id);
    expect(app.sim.snapshot().vehicles.some((v) => v.zone === 'slot')).toBe(true);

    shell.querySelector<HTMLButtonElement>('[data-role="settings-restart"]')!.click();
    expect(app.sim.snapshot().vehicles.every((v) => v.zone === 'lot')).toBe(true); // restarted

    modals.dispose();
    shell.remove();
  });

  it('showEndlessLoading()/hideEndlessLoading() toggle a non-dismissable loading card', () => {
    const shell = mountShellIn();
    const level = deadlockLevel(808);
    const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level] });
    app.loadLevel(level.id);
    const modals = createModals({ root: shell, app, isLastCuratedLevel: () => false, onEnterEndless: () => {} });

    modals.showEndlessLoading();
    expect(shell.querySelector('[data-role="endless-loading-label"]')).not.toBeNull();

    const overlay = shell.querySelector<HTMLDivElement>('[data-role="modal-overlay"]')!;
    overlay.dispatchEvent(new Event('click', { bubbles: true }));
    expect(shell.querySelector('[data-role="endless-loading-label"]')).not.toBeNull(); // NOT dismissed

    modals.hideEndlessLoading();
    expect(shell.querySelector('[data-role="modal-card"]')).toBeNull();

    modals.dispose();
    shell.remove();
  });
});

describe('ui/modals.ts — dispose()', () => {
  it('unsubscribes from status changes — no modal appears after dispose', () => {
    const shell = mountShellIn();
    const level = deadlockLevel(809);
    const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level] });
    app.loadLevel(level.id);
    const modals = createModals({ root: shell, app, isLastCuratedLevel: () => false, onEnterEndless: () => {} });
    modals.dispose();

    for (const vehicle of level.vehicles) app.sim.tap(vehicle.id);
    expect(app.status).toBe('stuck');
    expect(shell.querySelector('[data-role="modal-card"]')).toBeNull();

    shell.remove();
  });
});

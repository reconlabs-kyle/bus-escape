// @vitest-environment jsdom
//
// M4-T3 booster-bar automated checks (plan §4 M4-T3 completion condition):
// each button's `disabled` must match `!sim.canApplyBooster(kind)` across
// many states, a 0-charge tap must open a purchase-confirm popup rather
// than silently no-op'ing or auto-buying, and remove must enter
// game/input.ts's remove-target-mode rather than applying directly.

import { describe, expect, it } from 'vitest';
import type { LevelData } from '../src/core/types';
import { createApp } from '../src/game/app';
import { createNullRenderer } from '../src/game/null-renderer';
import { buildShell } from '../src/ui/shell';
import { createBoosters } from '../src/ui/boosters';
import { createSaveStore, type StorageLike } from '../src/ui/save';
import { BOOSTER_COST } from '../src/core/tuning';
import { smallLevel } from './fixtures';

class MemoryStorage implements StorageLike {
  private data = new Map<string, string>();
  getItem(key: string): string | null {
    return this.data.has(key) ? (this.data.get(key) as string) : null;
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
}

/** One car (color 0), queue entirely color 0 — tapping (without settling)
 * parks the car and leaves the queue non-empty, giving a 'playing' state
 * where sort/remix are BOTH structurally true (a parked color matches the
 * queue) while remove is false (no lot vehicles left). Before any tap,
 * it's the reverse: remove is true (an untapped lot vehicle exists) while
 * sort/remix are false (nothing parked yet to sort/remix). */
function boardingLevel(id: number): LevelData {
  return {
    id,
    grid: { w: 2, h: 2 },
    vehicles: [{ id: 1, kind: 'car', color: 0, dir: 'N', anchor: [0, 1] }],
    queue: [0, 0, 0, 0],
    freeSlots: 4,
    difficulty: 1,
  };
}

function mountShellIn(): HTMLDivElement {
  const shell = buildShell();
  document.body.append(shell);
  return shell;
}

describe('ui/boosters.ts — disabled state matches canApplyBooster', () => {
  it('across 20 freshly-generated levels\' initial states, every button.disabled === !canApplyBooster(kind)', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const shell = mountShellIn();
      const level = smallLevel(seed, 600 + seed);
      const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level] });
      app.loadLevel(level.id);
      const boosters = createBoosters({ root: shell, app });

      for (const kind of ['sort', 'remix', 'remove'] as const) {
        const button = shell.querySelector<HTMLButtonElement>(`[data-role="booster-button"][data-booster="${kind}"]`)!;
        expect(button.disabled, `seed=${seed} kind=${kind}`).toBe(!app.sim.canApplyBooster(kind));
      }

      boosters.dispose();
      shell.remove();
    }
  });
});

describe('ui/boosters.ts — tap flows', () => {
  it('0 owned charges opens a purchase-confirm popup instead of applying or auto-buying', () => {
    const shell = mountShellIn();
    const storage = new MemoryStorage();
    const store = createSaveStore(storage);
    store.save({ v: 1, level: 1, coins: 500, boosters: { sort: 0, remix: 0, remove: 0 }, unlockedSlots: 4 });
    const level = boardingLevel(601);
    const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
    app.loadLevel(level.id);
    app.sim.tap(1); // park the car so sort becomes structurally true
    expect(app.sim.canApplyBooster('sort')).toBe(true);

    const boosters = createBoosters({ root: shell, app });
    const sortButton = shell.querySelector<HTMLButtonElement>('[data-role="booster-button"][data-booster="sort"]')!;
    expect(sortButton.disabled).toBe(false);
    sortButton.click();

    const buyButton = shell.querySelector<HTMLButtonElement>('[data-role="booster-confirm-buy"]');
    expect(buyButton).not.toBeNull();
    expect(app.saveData.boosters.sort).toBe(0); // not applied, not auto-bought

    buyButton!.click();
    expect(app.saveData.boosters.sort).toBe(1);
    expect(app.saveData.coins).toBe(500 - BOOSTER_COST.sort);
    // popup closed after purchase
    expect(shell.querySelector('[data-role="booster-confirm-buy"]')).toBeNull();

    boosters.dispose();
    shell.remove();
  });

  it('cancel in the purchase-confirm popup buys nothing', () => {
    const shell = mountShellIn();
    const storage = new MemoryStorage();
    const store = createSaveStore(storage);
    store.save({ v: 1, level: 1, coins: 500, boosters: { sort: 0, remix: 0, remove: 0 }, unlockedSlots: 4 });
    const level = boardingLevel(602);
    const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
    app.loadLevel(level.id);
    app.sim.tap(1);

    const boosters = createBoosters({ root: shell, app });
    shell.querySelector<HTMLButtonElement>('[data-role="booster-button"][data-booster="sort"]')!.click();
    shell.querySelector<HTMLButtonElement>('[data-role="booster-confirm-cancel"]')!.click();

    expect(app.saveData.boosters.sort).toBe(0);
    expect(app.saveData.coins).toBe(500);
    expect(shell.querySelector('[data-role="modal-card"]')).toBeNull();

    boosters.dispose();
    shell.remove();
  });

  it('an insufficient-balance purchase inside the confirm popup leaves saveData unchanged', () => {
    const shell = mountShellIn();
    const storage = new MemoryStorage();
    const store = createSaveStore(storage);
    store.save({ v: 1, level: 1, coins: 0, boosters: { sort: 0, remix: 0, remove: 0 }, unlockedSlots: 4 });
    const level = boardingLevel(603);
    const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
    app.loadLevel(level.id);
    app.sim.tap(1);

    const boosters = createBoosters({ root: shell, app });
    shell.querySelector<HTMLButtonElement>('[data-role="booster-button"][data-booster="sort"]')!.click();
    shell.querySelector<HTMLButtonElement>('[data-role="booster-confirm-buy"]')!.click();

    expect(app.saveData.boosters.sort).toBe(0);
    expect(app.saveData.coins).toBe(0);

    boosters.dispose();
    shell.remove();
  });

  it('with an owned charge, tapping sort applies it immediately (no popup)', () => {
    const shell = mountShellIn();
    const storage = new MemoryStorage();
    const store = createSaveStore(storage);
    store.save({ v: 1, level: 1, coins: 0, boosters: { sort: 1, remix: 0, remove: 0 }, unlockedSlots: 4 });
    const level = boardingLevel(604);
    const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
    app.loadLevel(level.id);
    app.sim.tap(1);

    const boosters = createBoosters({ root: shell, app });
    shell.querySelector<HTMLButtonElement>('[data-role="booster-button"][data-booster="sort"]')!.click();

    expect(shell.querySelector('[data-role="booster-confirm-buy"]')).toBeNull(); // no popup
    expect(app.saveData.boosters.sort).toBe(0); // charge consumed

    boosters.dispose();
    shell.remove();
  });

  it('tapping remove with an owned charge enters remove-target-mode rather than applying directly', () => {
    const shell = mountShellIn();
    const storage = new MemoryStorage();
    const store = createSaveStore(storage);
    store.save({ v: 1, level: 1, coins: 0, boosters: { sort: 0, remix: 0, remove: 1 }, unlockedSlots: 4 });
    const level = boardingLevel(605);
    const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
    app.loadLevel(level.id); // untapped — remove is structurally true (a lot vehicle exists)
    expect(app.sim.canApplyBooster('remove')).toBe(true);

    const boosters = createBoosters({ root: shell, app });
    expect(app.removeTargetMode).toBe(false);
    shell.querySelector<HTMLButtonElement>('[data-role="booster-button"][data-booster="remove"]')!.click();

    expect(app.removeTargetMode).toBe(true);
    expect(app.saveData.boosters.remove).toBe(1); // NOT consumed yet — only the target pick applies it

    boosters.dispose();
    shell.remove();
  });
});

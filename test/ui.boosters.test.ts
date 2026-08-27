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

/**
 * Two cars: id 1 color 0 (tapped in most tests below), id 2 color 2 (left
 * untapped, still in the lot). Queue FRONT is color 2 (matching only the
 * UNTAPPED car, not the one that gets parked — so FIFO boarding is blocked
 * per rule 5: "선두가 못 타면 전원 대기") followed by three color-0 entries
 * that match car 1.
 *
 * Tapping car 1 parks it — since D1's fix, `tap()` now auto-`settle()`s
 * immediately afterward (matching the real game path), but the front's
 * color-2 mismatch means settle() boards NOBODY despite car 1 sharing a
 * color with the later queue entries — exactly what's needed so this
 * fixture stays in 'playing' with sort/remix BOTH structurally true
 * (hasSortableMatch scans the WHOLE queue, not just the front) instead of
 * draining straight to 'won' the way a front-matching single-vehicle queue
 * would. Car 2 also matters for `sort`'s actual application to succeed, not
 * just be structurally applicable: sort reorders the queue to
 * [0,0,0,2] and the booster only commits if THAT reordering solver-verifies
 * as winnable — with only car 1 in the level, the trailing color-2 entry
 * would be permanently unsatisfiable (no vehicle left to ever provide that
 * color) and sort would correctly be REJECTED despite canApplyBooster
 * reporting true; car 2 (still tappable) gives the verifier an actual
 * winning continuation (tap car 2 once the color-2 entry reaches the
 * front), so sort genuinely succeeds. remove is true before any tap (2 lot
 * vehicles) and stays true after tapping only car 1 (car 2 remains
 * untapped).
 */
function boardingLevel(id: number): LevelData {
  return {
    id,
    grid: { w: 3, h: 2 },
    vehicles: [
      { id: 1, kind: 'car', color: 0, dir: 'N', anchor: [0, 1] },
      { id: 2, kind: 'car', color: 2, dir: 'N', anchor: [1, 1] },
    ],
    queue: [2, 0, 0, 0],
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

// @vitest-environment jsdom
//
// M4-T2 HUD automated checks (plan §4 M4-T2 completion condition): the
// remaining-passenger signage must stay synchronously in lockstep with
// sim.snapshot().remaining as passengerBoarded events fire, and the coin
// badge must never contain a ⊕ purchase-affordance element (spec §1.4: the
// coin ⊕ button is REMOVED, not decorated — there is no real IAP).

import { describe, expect, it } from 'vitest';
import type { LevelData } from '../src/core/types';
import { createApp } from '../src/game/app';
import { createNullRenderer } from '../src/game/null-renderer';
import { buildShell } from '../src/ui/shell';
import { createHud } from '../src/ui/hud';
import { createSaveStore, type StorageLike } from '../src/ui/save';

class MemoryStorage implements StorageLike {
  private data = new Map<string, string>();
  getItem(key: string): string | null {
    return this.data.has(key) ? (this.data.get(key) as string) : null;
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
}

/** One car, capacity 4, queue of 4 matching-color entries — tapping parks
 * it immediately, and each step() boards exactly one passenger, letting the
 * test observe the signage update one passengerBoarded event at a time. */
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

describe('ui/hud.ts — live bindings', () => {
  it('renders initial coins/level/remaining from the app, and has zero ⊕ purchase buttons in the coin badge', () => {
    const shell = buildShell();
    document.body.append(shell);
    const storage = new MemoryStorage();
    const store = createSaveStore(storage);
    store.save({ v: 1, level: 3, coins: 777, boosters: { sort: 0, remix: 0, remove: 0 }, unlockedSlots: 4 });

    const level = boardingLevel(501);
    const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
    app.loadLevel(level.id);

    const hud = createHud({ root: shell, app });

    expect(shell.querySelector('[data-role="coin-count"]')?.textContent).toBe('777');
    expect(shell.querySelector('[data-role="level-label"]')?.textContent).toBe('레벨 501');
    expect(shell.querySelector('[data-role="remaining-signage"]')?.textContent).toBe('4명 남음');
    expect(shell.querySelectorAll('.hud-coin-badge button').length).toBe(0);

    hud.dispose();
    shell.remove();
  });

  it('the remaining signage updates synchronously with each passengerBoarded event (not just at settle)', () => {
    const shell = buildShell();
    document.body.append(shell);
    const level = boardingLevel(502);
    const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level] });
    app.loadLevel(level.id);
    const hud = createHud({ root: shell, app });

    const signage = shell.querySelector('[data-role="remaining-signage"]')!;
    expect(signage.textContent).toBe('4명 남음');

    // D1 fix (app.ts's wrapSimWithEconomy proxy): tap() now auto-settle()s
    // immediately afterward — matching the real game path (main.ts ->
    // input.ts -> sim.tap()), which never called settle() on its own before
    // and so never boarded a single passenger in actual play. That means a
    // single tap() on this fixture (1 car, capacity == queue length) now
    // drains the WHOLE queue synchronously in one call, not just parks the
    // vehicle — captured here via onSimEvent so the assertion still proves
    // the signage tracks each individual passengerBoarded as it happens,
    // not merely the end state.
    const observedAtEachEvent: string[] = [];
    const unsubscribe = app.onSimEvent(() => observedAtEachEvent.push(signage.textContent ?? ''));

    expect(app.sim.tap(1)).toBe('exited');
    expect(signage.textContent).toBe('0명 남음');

    // Dedupe consecutive repeats (vehicleExited/vehicleParked don't change
    // the count; vehicleDeparted/win after the last boarding stay at 0) to
    // isolate the actual sequence of DISTINCT values the signage passed
    // through — proving it counted down one at a time, in lockstep with
    // each passengerBoarded, during that single synchronous tap() call.
    const distinctSequence = observedAtEachEvent.filter((value, i) => value !== observedAtEachEvent[i - 1]);
    expect(distinctSequence).toEqual(['4명 남음', '3명 남음', '2명 남음', '1명 남음', '0명 남음']);

    unsubscribe();
    hud.dispose();
    shell.remove();
  });

  it('coin/level labels update reactively on a booster purchase (onSaveDataChange)', () => {
    const shell = buildShell();
    document.body.append(shell);
    const storage = new MemoryStorage();
    const store = createSaveStore(storage);
    store.save({ v: 1, level: 1, coins: 500, boosters: { sort: 0, remix: 0, remove: 0 }, unlockedSlots: 4 });
    const level = boardingLevel(503);
    const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level], economy: { store } });
    app.loadLevel(level.id);
    const hud = createHud({ root: shell, app });

    expect(app.purchaseBooster('sort')).toBe(true);
    expect(shell.querySelector('[data-role="coin-count"]')?.textContent).toBe(String(app.saveData.coins));

    hud.dispose();
    shell.remove();
  });

  it('resyncs the remaining signage on restart() even though restart() emits no SimEvent of its own', () => {
    const shell = buildShell();
    document.body.append(shell);
    const level = boardingLevel(504);
    const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level] });
    app.loadLevel(level.id);
    const hud = createHud({ root: shell, app });

    app.sim.tap(1); // D1: auto-settles — no manual .settle() needed
    const signage = shell.querySelector('[data-role="remaining-signage"]')!;
    expect(signage.textContent).toBe('0명 남음');

    app.restart();
    expect(signage.textContent).toBe('4명 남음');

    hud.dispose();
    shell.remove();
  });

  it('pause button click invokes onPause', () => {
    const shell = buildShell();
    document.body.append(shell);
    const level = boardingLevel(505);
    const app = createApp({ renderer: createNullRenderer(), bridge: 'immediate', levels: [level] });
    app.loadLevel(level.id);
    let paused = 0;
    const hud = createHud({ root: shell, app, onPause: () => paused++ });

    const pauseButton = shell.querySelector<HTMLButtonElement>('[data-role="pause-button"]')!;
    pauseButton.click();
    expect(paused).toBe(1);

    hud.dispose();
    pauseButton.click();
    expect(paused).toBe(1); // dispose() removed the listener

    shell.remove();
  });
});

// Locked-slot strip live bindings (plan §4 M4-T3). Wires shell.ts's 7
// static slot cells (`[data-role="slot"][data-slot-index]`, first
// rules.FREE_SLOTS unlocked, the rest locked) to a live AppApi: a locked
// cell shows its tuning.SLOT_UNLOCK_COSTS price, and tapping the NEXT
// locked slot in order charges coins, calls sim.setUnlockedSlots (which
// re-evaluates stuck/win synchronously — R9) via AppApi.unlockNextSlot,
// and persists the purchase permanently through the save store.
//
// Only the single next-in-order locked slot is ever clickable-to-unlock —
// slots.ts never lets a later slot be bought before an earlier one (that
// ordering is ui/economy.ts's nextSlotUnlockCost's own contract; this file
// just declines to call unlockNextSlot for any other index).

import type { AppApi } from '../game/renderer-port';
import { FREE_SLOTS } from '../core/rules';
import { SLOT_UNLOCK_COSTS } from '../core/tuning';

export interface SlotsOptions {
  root: HTMLElement;
  app: AppApi;
}

export interface SlotsController {
  dispose(): void;
}

function slotIndexOf(el: HTMLElement): number {
  return Number(el.dataset.slotIndex);
}

export function createSlots(opts: SlotsOptions): SlotsController {
  const { root, app } = opts;
  const slotEls = Array.from(root.querySelectorAll<HTMLDivElement>('[data-role="slot"]'));
  const lockedEls = slotEls.filter((el) => slotIndexOf(el) >= FREE_SLOTS);

  // Cost label is injected once here rather than baked into shell.ts's
  // static skeleton (that file stays a pure structural build, see its own
  // module header) — each locked cell gets exactly one `[data-role=
  // "slot-cost"]` child, reused across re-renders.
  const costLabels = new Map<HTMLDivElement, HTMLSpanElement>();
  for (const el of lockedEls) {
    const label = document.createElement('span');
    label.className = 'hud-slot-cost';
    label.dataset.role = 'slot-cost';
    el.append(label);
    costLabels.set(el, label);
  }

  function render(): void {
    const unlockedSlots = app.saveData.unlockedSlots;
    for (const el of slotEls) {
      const index = slotIndexOf(el);
      const locked = index >= unlockedSlots;
      el.classList.toggle('hud-slot--locked', locked);
      const label = costLabels.get(el);
      if (!label) continue; // a FREE_SLOTS-range cell — no cost label at all
      if (!locked) {
        label.textContent = '';
        continue;
      }
      const cost = SLOT_UNLOCK_COSTS[index - FREE_SLOTS];
      label.textContent = cost !== undefined ? String(cost) : '';
    }
  }

  function handleClick(el: HTMLDivElement): void {
    const index = slotIndexOf(el);
    if (index !== app.saveData.unlockedSlots) return; // only the immediate next slot is unlockable
    app.unlockNextSlot();
  }

  const clickHandlers = new Map<HTMLDivElement, () => void>();
  for (const el of lockedEls) {
    const handler = () => handleClick(el);
    clickHandlers.set(el, handler);
    el.addEventListener('click', handler);
  }

  render();
  const unsubscribeSaveData = app.onSaveDataChange(render);
  const unsubscribeLevelChange = app.onLevelChange(render);

  return {
    dispose(): void {
      unsubscribeSaveData();
      unsubscribeLevelChange();
      for (const [el, handler] of clickHandlers) el.removeEventListener('click', handler);
    },
  };
}

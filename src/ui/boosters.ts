// Booster bar live bindings (plan §4 M4-T3). Wires shell.ts's 3 static
// booster buttons (정렬/sort, 리믹스/remix, 제거/remove — data-booster
// attribute) to a live AppApi: quantity badge, disabled state, and the tap
// flow (a tap with an owned charge applies it immediately — remove enters
// game/input.ts's remove-target-mode instead of applying directly, since it
// needs a vehicle pick; a tap at 0 charges opens a purchase-confirm popup
// via ui/modal-layer.ts rather than silently no-op'ing or auto-buying).
//
// Button `disabled` is driven purely by `sim.canApplyBooster(kind)` (D2 —
// never re-derive rules in UI) — NOT by affordability or owned count. A
// structurally-useless booster stays disabled even with money/charges to
// spare; a structurally-useful one stays enabled even at 0 charges, so the
// player can still reach the purchase-confirm flow.

import type { AppApi } from '../game/renderer-port';
import type { BoosterKind } from '../core/types';
import { BOOSTER_COST } from '../core/tuning';
import { openModal } from './modal-layer';

const BOOSTER_KINDS: readonly BoosterKind[] = ['sort', 'remix', 'remove'];

const BOOSTER_LABELS: Record<BoosterKind, string> = {
  sort: '정렬',
  remix: '리믹스',
  remove: '제거',
};

export interface BoostersOptions {
  root: HTMLElement;
  app: AppApi;
}

export interface BoostersController {
  dispose(): void;
}

function requireButtons(root: HTMLElement): Map<BoosterKind, HTMLButtonElement> {
  const map = new Map<BoosterKind, HTMLButtonElement>();
  for (const kind of BOOSTER_KINDS) {
    const el = root.querySelector<HTMLButtonElement>(`[data-role="booster-button"][data-booster="${kind}"]`);
    if (!el) throw new Error(`boosters: expected a booster-button with data-booster="${kind}" under the mounted shell`);
    map.set(kind, el);
  }
  return map;
}

/** Opens a "0개 보유 — N코인에 구매하시겠습니까?" confirm popup. Confirming
 * only purchases a charge (ui/economy.ts's purchaseBooster via
 * AppApi.purchaseBooster) — it deliberately does NOT also apply the
 * booster in the same step, so the flow stays uniform with the "tap again
 * once you have a charge" path and never silently spends a just-bought
 * charge the player didn't explicitly ask to use yet. */
function openPurchaseConfirm(root: HTMLElement, app: AppApi, kind: BoosterKind): void {
  const modal = openModal(root, { cardClassName: 'hud-booster-confirm' });
  modal.card.dataset.booster = kind;

  const title = document.createElement('p');
  title.textContent = `${BOOSTER_LABELS[kind]} 부스터가 없어요`;
  const body = document.createElement('p');
  body.textContent = `${BOOSTER_COST[kind]}코인으로 구매할까요?`;

  const actions = document.createElement('div');
  actions.className = 'hud-modal-actions';

  const cancelButton = document.createElement('button');
  cancelButton.type = 'button';
  cancelButton.dataset.role = 'booster-confirm-cancel';
  cancelButton.textContent = '취소';
  cancelButton.addEventListener('click', () => modal.close());

  const buyButton = document.createElement('button');
  buyButton.type = 'button';
  buyButton.dataset.role = 'booster-confirm-buy';
  buyButton.textContent = '구매';
  buyButton.addEventListener('click', () => {
    app.purchaseBooster(kind);
    modal.close();
  });

  actions.append(cancelButton, buyButton);
  modal.card.append(title, body, actions);
}

export function createBoosters(opts: BoostersOptions): BoostersController {
  const { root, app } = opts;
  const buttons = requireButtons(root);

  function render(): void {
    for (const kind of BOOSTER_KINDS) {
      const button = buttons.get(kind)!;
      const badge = button.querySelector<HTMLElement>('[data-role="booster-count"]');
      if (badge) badge.textContent = String(app.saveData.boosters[kind]);
      button.disabled = !app.sim.canApplyBooster(kind);
      button.classList.toggle('hud-booster-button--targeting', kind === 'remove' && app.removeTargetMode);
    }
  }

  function handleClick(kind: BoosterKind): void {
    if (!app.sim.canApplyBooster(kind)) return; // defensive — disabled already prevents this
    if (app.saveData.boosters[kind] <= 0) {
      openPurchaseConfirm(root, app, kind);
      return;
    }
    if (kind === 'remove') {
      app.setRemoveTargetMode(!app.removeTargetMode);
      render();
      return;
    }
    app.useBooster(kind);
  }

  const clickHandlers = new Map<BoosterKind, () => void>();
  for (const kind of BOOSTER_KINDS) {
    const handler = () => handleClick(kind);
    clickHandlers.set(kind, handler);
    buttons.get(kind)!.addEventListener('click', handler);
  }

  render();
  const unsubscribeSaveData = app.onSaveDataChange(render);
  const unsubscribeSimEvent = app.onSimEvent(render);
  const unsubscribeLevelChange = app.onLevelChange(render);
  const unsubscribeStatus = app.onStatusChange(render);

  return {
    dispose(): void {
      unsubscribeSaveData();
      unsubscribeSimEvent();
      unsubscribeLevelChange();
      unsubscribeStatus();
      for (const [kind, handler] of clickHandlers) buttons.get(kind)!.removeEventListener('click', handler);
    },
  };
}

// Static HUD DOM skeleton for #ui-root (plan §4 M4-T1). Structure and CSS
// classes only — no Sim wiring, no event listeners, no state. The six
// `.hud-zone--*` blocks mirror src/render/layout.ts's ZONE_RATIOS 1:1 so
// styles.css's var(--zone-*) consumers have matching DOM to size. Real
// behavior (coin/queue/booster/slot wiring to a running Sim, modals) lands
// in Wave 4 (M4-T2 hud.ts, M4-T3 boosters.ts/slots.ts, M4-T4 modals.ts),
// which attach to elements here via the `data-role`/`data-*` hooks rather
// than rebuilding this structure.

import { FREE_SLOTS, TOTAL_SLOTS } from '../core/rules';

const BOOSTER_KINDS = ['sort', 'remix', 'remove'] as const;

function zone(kebabName: string): HTMLDivElement {
  const el = document.createElement('div');
  el.className = `hud-zone hud-zone--${kebabName}`;
  return el;
}

function buildFacade(): HTMLDivElement {
  const facade = zone('facade-hud');

  const coinBadge = document.createElement('div');
  coinBadge.className = 'hud-coin-badge';
  const coinIcon = document.createElement('span');
  coinIcon.className = 'hud-coin-icon';
  coinIcon.setAttribute('aria-hidden', 'true');
  const coinCount = document.createElement('span');
  coinCount.className = 'hud-coin-count';
  coinCount.dataset.role = 'coin-count';
  coinCount.textContent = '0';
  coinBadge.append(coinIcon, coinCount);

  const levelLabel = document.createElement('div');
  levelLabel.className = 'hud-level-label';
  levelLabel.dataset.role = 'level-label';
  levelLabel.textContent = '레벨 1';

  const pauseButton = document.createElement('button');
  pauseButton.type = 'button';
  pauseButton.className = 'hud-pause-button';
  pauseButton.dataset.role = 'pause-button';
  pauseButton.setAttribute('aria-label', '일시정지');

  facade.append(coinBadge, levelLabel, pauseButton);
  return facade;
}

function buildQueuePlaza(): HTMLDivElement {
  const queuePlaza = zone('queue-plaza');

  const signage = document.createElement('div');
  signage.className = 'hud-signage';
  signage.dataset.role = 'remaining-signage';
  signage.textContent = '0명 남음';

  const queueStrip = document.createElement('div');
  queueStrip.className = 'hud-queue-strip';
  queueStrip.dataset.role = 'queue-strip';

  queuePlaza.append(signage, queueStrip);
  return queuePlaza;
}

function buildSlotStrip(): HTMLDivElement {
  const slotStrip = zone('slot-strip');
  slotStrip.dataset.role = 'slot-strip';
  for (let index = 0; index < TOTAL_SLOTS; index += 1) {
    const slot = document.createElement('div');
    slot.className = index < FREE_SLOTS ? 'hud-slot' : 'hud-slot hud-slot--locked';
    slot.dataset.role = 'slot';
    slot.dataset.slotIndex = String(index);
    slotStrip.append(slot);
  }
  return slotStrip;
}

function buildBoosterBar(): HTMLDivElement {
  const boosterBar = zone('booster-bar');
  boosterBar.dataset.role = 'booster-bar';
  for (const kind of BOOSTER_KINDS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'hud-booster-button';
    button.dataset.role = 'booster-button';
    button.dataset.booster = kind;

    const badge = document.createElement('span');
    badge.className = 'hud-booster-badge';
    badge.dataset.role = 'booster-count';
    badge.textContent = '0';

    button.append(badge);
    boosterBar.append(button);
  }
  return boosterBar;
}

/** Builds the static shell as a detached DOM subtree — call `mountShell` to
 * attach it, or use this directly in a test that only wants to inspect the
 * structure without touching `document`'s live tree. */
export function buildShell(): HTMLDivElement {
  const shell = document.createElement('div');
  shell.className = 'hud-shell';

  const facade = buildFacade();
  const queuePlaza = buildQueuePlaza();
  const slotStrip = buildSlotStrip();
  // `road` and `lot` are deliberately empty passthrough zones: the 3D scene
  // canvas underneath handles all visuals and pointer input there (vehicle
  // tap picking lands in src/game/input.ts, Wave 3) — see styles.css's
  // `pointer-events: none` on `.hud-zone--road`/`.hud-zone--lot`.
  const road = zone('road');
  const lot = zone('lot');
  const boosterBar = buildBoosterBar();

  const safeMargin = document.createElement('div');
  safeMargin.className = 'hud-zone hud-zone--safe-margin';

  const modalLayer = document.createElement('div');
  modalLayer.className = 'hud-modal-layer';
  modalLayer.dataset.role = 'modal-layer';

  shell.append(facade, queuePlaza, slotStrip, road, lot, boosterBar, safeMargin, modalLayer);
  return shell;
}

/** Replaces `root`'s children with a freshly built shell and returns it.
 * `root` is meant to be `#ui-root` from index.html. */
export function mountShell(root: HTMLElement): HTMLDivElement {
  const shell = buildShell();
  root.replaceChildren(shell);
  return shell;
}

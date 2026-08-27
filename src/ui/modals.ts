// Meta/status modals (plan §4 M4-T4). Reactively shows a win/stuck/lost
// card in response to AppApi.onStatusChange, plus imperative
// showSettings()/showEndlessLoading()/hideEndlessLoading() entry points
// main.ts drives directly (HUD's pause button, the L50-clear endless-mode
// generation step). Built on the shared ui/modal-layer.ts primitive (also
// backing ui/boosters.ts's purchase-confirm popup, M4-T3 — the two tasks
// are declared parallel in the plan, so neither depends on the other).
//
// 'stuck' shows an ADVISORY card (dismiss-on-backdrop, an explicit close
// button) — escape is still possible via the booster bar/slot strip
// underneath, so this must never trap the player behind a modal they can't
// get out of. 'lost' shows a TERMINAL card (no backdrop dismiss, no close
// button) — restart() is the only way forward.

import type { AppApi, AppStatus } from '../game/renderer-port';
import { closeModalLayer, openModal } from './modal-layer';

export interface ModalsOptions {
  root: HTMLElement;
  app: AppApi;
  /** True when `id` is the highest curated level this app was given —
   * winning it shows an "enter endless mode" modal instead of the regular
   * win modal's "다음 레벨" button. */
  isLastCuratedLevel: (id: number) => boolean;
  /**
   * Called when the player confirms entering endless mode from that modal.
   * main.ts owns the actual generation (Web Worker, M5-T2 — src/levels/
   * endless.worker.ts) and is expected to call `showEndlessLoading()`
   * immediately, then `hideEndlessLoading()` + `app.loadLevel(...)` once
   * the generated level is ready.
   */
  onEnterEndless: () => void;
}

export interface ModalsController {
  dispose(): void;
  /** Opens the settings modal (sound-toggle placeholder + restart) —
   * main.ts wires this to ui/hud.ts's pause button. */
  showSettings(): void;
  /** Opens a non-dismissable "다음 레벨 준비 중" loading modal — main.ts
   * calls this right before kicking off endless-mode generation. */
  showEndlessLoading(): void;
  /** Closes whatever modal is open (expected to be the one
   * showEndlessLoading() opened) — main.ts calls this once the generated
   * level is ready (or replaces it with an error state of its own). */
  hideEndlessLoading(): void;
}

export function createModals(opts: ModalsOptions): ModalsController {
  const { root, app, isLastCuratedLevel, onEnterEndless } = opts;

  // Tracks the coin balance at the start of the CURRENT level so the win
  // modal can show the delta actually earned (tuning.levelReward(
  // difficulty)) — saveData.coins alone is a running total, not this
  // level's specific reward.
  let coinsAtLevelStart = app.saveData.coins;

  function showWin(): void {
    const wonLevelId = app.saveData.level;
    const reward = app.saveData.coins - coinsAtLevelStart;
    const modal = openModal(root, { cardClassName: 'hud-win-modal', dismissOnBackdrop: false });

    const title = document.createElement('p');
    title.textContent = '레벨 클리어!';
    const rewardLine = document.createElement('p');
    rewardLine.dataset.role = 'win-reward';
    rewardLine.textContent = `+${reward}코인`;

    const actions = document.createElement('div');
    actions.className = 'hud-modal-actions';

    if (isLastCuratedLevel(wonLevelId)) {
      const endlessButton = document.createElement('button');
      endlessButton.type = 'button';
      endlessButton.dataset.role = 'win-enter-endless';
      endlessButton.textContent = '무한 모드 시작';
      endlessButton.addEventListener('click', () => {
        modal.close();
        onEnterEndless();
      });
      actions.append(endlessButton);
    } else {
      const nextButton = document.createElement('button');
      nextButton.type = 'button';
      nextButton.dataset.role = 'win-next-level';
      nextButton.textContent = '다음 레벨';
      nextButton.addEventListener('click', () => {
        modal.close();
        app.nextLevel();
      });
      actions.append(nextButton);
    }

    modal.card.append(title, rewardLine, actions);
  }

  function showDeadlock(kind: 'stuck' | 'lost'): void {
    const modal = openModal(root, {
      cardClassName: kind === 'lost' ? 'hud-lost-modal' : 'hud-stuck-modal',
      dismissOnBackdrop: kind === 'stuck',
    });

    const title = document.createElement('p');
    title.textContent = kind === 'lost' ? '더 이상 진행할 수 없어요' : '차가 꽉 막혔어요';
    const body = document.createElement('p');
    // Wording precision (Wave 4 round-2 verification): "부스터를 쓰면" would
    // overclaim — the REMOVE booster trims future demand from the tail of
    // the queue, it never resolves the CURRENT front-color mismatch that
    // causes 'stuck' (sim.ts's canApplyBooster('remove') is being tightened
    // to report false during stuck for exactly this reason), so a generic
    // "use a booster" hint would point the player at a booster that cannot
    // actually escape this state. Only sort (when a reordering exists —
    // it's not guaranteed) and remix (structurally always available during
    // 'stuck', since parked vehicles always exist once every active slot is
    // occupied) can resolve the mismatch directly; slot unlocking is the
    // third, booster-independent escape (R9).
    body.textContent =
      kind === 'lost'
        ? '남은 부스터나 슬롯으로도 해결할 수 없는 상황이에요. 다시 시작해 볼까요?'
        : '정렬·리믹스 부스터(사용 가능한 것) 또는 슬롯 해제로 빠져나갈 수 있어요.';

    const actions = document.createElement('div');
    actions.className = 'hud-modal-actions';

    const restartButton = document.createElement('button');
    restartButton.type = 'button';
    restartButton.dataset.role = 'deadlock-restart';
    restartButton.textContent = '다시 시작';
    restartButton.addEventListener('click', () => {
      modal.close();
      app.restart();
    });
    actions.append(restartButton);

    if (kind === 'stuck') {
      const dismissButton = document.createElement('button');
      dismissButton.type = 'button';
      dismissButton.dataset.role = 'deadlock-dismiss';
      dismissButton.textContent = '닫기';
      dismissButton.addEventListener('click', () => modal.close());
      actions.append(dismissButton);
    }

    modal.card.append(title, body, actions);
  }

  function handleStatusChange(status: AppStatus): void {
    if (status === 'won') showWin();
    else if (status === 'stuck') showDeadlock('stuck');
    else if (status === 'lost') showDeadlock('lost');
    // 'playing' — deliberately no-op. A previously-open advisory ('stuck')
    // modal blocks the booster bar/slot strip underneath while it's shown,
    // so by the time status can flip back to 'playing' the player must
    // already have dismissed it; auto-closing here would risk stomping on
    // an unrelated modal (e.g. settings) opened in the meantime.
  }

  function showSettings(): void {
    const modal = openModal(root, { cardClassName: 'hud-settings-modal' });

    const title = document.createElement('p');
    title.textContent = '설정';

    const soundRow = document.createElement('label');
    soundRow.className = 'hud-settings-row';
    const soundCheckbox = document.createElement('input');
    soundCheckbox.type = 'checkbox';
    soundCheckbox.dataset.role = 'settings-sound-toggle';
    // Sound isn't implemented (out of scope, spec §1.4 Non-Goals doesn't
    // list it but no audio pipeline exists anywhere in this codebase) —
    // this is a placeholder affordance only ("사운드 토글 자리"), disabled
    // so it can't mislead the player into thinking it does something.
    soundCheckbox.disabled = true;
    soundRow.append(soundCheckbox, document.createTextNode(' 효과음 (준비 중)'));

    const actions = document.createElement('div');
    actions.className = 'hud-modal-actions';
    const restartButton = document.createElement('button');
    restartButton.type = 'button';
    restartButton.dataset.role = 'settings-restart';
    restartButton.textContent = '다시 시작';
    restartButton.addEventListener('click', () => {
      modal.close();
      app.restart();
    });
    const closeButton = document.createElement('button');
    closeButton.type = 'button';
    closeButton.dataset.role = 'settings-close';
    closeButton.textContent = '닫기';
    closeButton.addEventListener('click', () => modal.close());
    actions.append(restartButton, closeButton);

    modal.card.append(title, soundRow, actions);
  }

  function showEndlessLoading(): void {
    const modal = openModal(root, { cardClassName: 'hud-endless-loading-modal', dismissOnBackdrop: false });
    const label = document.createElement('p');
    label.dataset.role = 'endless-loading-label';
    label.textContent = '다음 레벨 준비 중...';
    modal.card.append(label);
  }

  function hideEndlessLoading(): void {
    closeModalLayer(root);
  }

  const unsubscribeStatus = app.onStatusChange(handleStatusChange);
  const unsubscribeLevelChange = app.onLevelChange(() => {
    coinsAtLevelStart = app.saveData.coins;
  });
  // Covers the (unusual but possible) case where createModals() is wired up
  // after the level is already won/stuck/lost.
  if (app.status !== 'playing') handleStatusChange(app.status);

  return {
    dispose(): void {
      unsubscribeStatus();
      unsubscribeLevelChange();
    },
    showSettings,
    showEndlessLoading,
    hideEndlessLoading,
  };
}

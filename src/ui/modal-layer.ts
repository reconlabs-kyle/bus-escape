// Shared modal-rendering primitive (Wave 4, backing both M4-T3's
// purchase-confirm popup and M4-T4's win/lose/settings/endless modals — the
// two tasks are declared parallel in the plan, §4 Wave 4: "M4-T2 -> (T3 ∥
// T4)", so neither may depend on the other; this file is the common ground
// both land on instead of duplicating overlay/card/dismiss plumbing).
//
// Renders into src/ui/shell.ts's `[data-role="modal-layer"]` zone (built
// ahead of time by mountShell()) — an overlay (`.hud-modal-overlay`,
// styles.css) plus a card (`.hud-modal-card`) the caller fills with its own
// content. Only ONE modal can be open at a time: opening a new one while
// one is already showing replaces it (closes the old one first) rather than
// stacking, since none of this game's modal flows are meant to nest.

export interface ModalHandle {
  /** The `.hud-modal-card` element — callers append their own content
   * (title, body, buttons) into this. */
  readonly card: HTMLDivElement;
  /** Closes this modal. A no-op if it has already been closed (by the user,
   * by another `openModal` call, or by a previous `close()`). */
  close(): void;
}

export interface OpenModalOptions {
  /** Extra class(es) appended to the card element, e.g. for
   * modal-kind-specific styling hooks in tests/CSS. */
  cardClassName?: string;
  /** Called once, right before this modal is actually removed from the DOM
   * (via `close()`, a backdrop tap, or being replaced by a new
   * `openModal` call) — never called twice for the same handle. */
  onClose?: () => void;
  /** Whether tapping the backdrop (outside the card) closes the modal.
   * Defaults to `true`; win/lose modals that require an explicit button
   * press should pass `false`. */
  dismissOnBackdrop?: boolean;
}

function requireModalLayer(root: HTMLElement): HTMLElement {
  const layer = root.querySelector<HTMLElement>('[data-role="modal-layer"]');
  if (!layer) throw new Error('modal-layer: expected an element with data-role="modal-layer" under the mounted shell');
  return layer;
}

/** Tracks the currently-open handle per modal-layer element, so a new
 * `openModal`/`closeModalLayer` call can properly call the PREVIOUS
 * handle's own `close()` (firing its `onClose`) instead of just wiping the
 * DOM out from under it. */
const openHandles = new WeakMap<HTMLElement, ModalHandle>();

/**
 * Opens a modal card in `root`'s modal layer. Returns a handle whose `card`
 * the caller populates with its own markup/listeners, and whose `close()`
 * tears it down again. Replaces any modal already open in the same layer
 * (closing it properly first, invoking its `onClose`).
 */
export function openModal(root: HTMLElement, options: OpenModalOptions = {}): ModalHandle {
  const layer = requireModalLayer(root);
  openHandles.get(layer)?.close();

  const overlay = document.createElement('div');
  overlay.className = 'hud-modal-overlay';
  overlay.dataset.role = 'modal-overlay';

  const card = document.createElement('div');
  card.className = options.cardClassName ? `hud-modal-card ${options.cardClassName}` : 'hud-modal-card';
  card.dataset.role = 'modal-card';

  let closed = false;
  function close(): void {
    if (closed) return;
    closed = true;
    if (openHandles.get(layer) === handle) openHandles.delete(layer);
    options.onClose?.();
    overlay.remove();
  }

  const dismissOnBackdrop = options.dismissOnBackdrop ?? true;
  overlay.addEventListener('click', (event) => {
    if (dismissOnBackdrop && event.target === overlay) close();
  });

  overlay.append(card);
  layer.replaceChildren(overlay);

  const handle: ModalHandle = { card, close };
  openHandles.set(layer, handle);
  return handle;
}

/** Closes whatever modal is currently open in `root`'s modal layer (a
 * no-op if none is), properly firing that modal's own `onClose` via its
 * `ModalHandle.close()`. For callers (e.g. an app-level teardown) that need
 * to force-clear the layer without holding onto the original handle. */
export function closeModalLayer(root: HTMLElement): void {
  const layer = requireModalLayer(root);
  openHandles.get(layer)?.close();
}

// On-device input diagnostics (2026-08-28): the live site froze on a real
// iPhone while every emulated WebKit run passed, so we need a way to see the
// input chain break on the actual device without a USB inspector. Activated
// only by `?debug=1`; renders a pass-through readout panel that logs, for
// every pointerdown/touchstart anywhere on the page (capture phase):
//   - the coordinates and which element hit-testing resolves there
//   - whether the <canvas> itself received the pointerdown
//   - script errors / unhandled rejections since boot
// The panel is pointer-events:none so it never alters the behavior it is
// observing.

export interface DebugOverlayHooks {
  canvas: HTMLCanvasElement;
  onSimEventText?: (cb: (text: string) => void) => void;
}

export function isDebugRequested(): boolean {
  try {
    return new URLSearchParams(window.location.search).has('debug');
  } catch {
    return false;
  }
}

export function mountDebugOverlay(root: HTMLElement, hooks: DebugOverlayHooks): void {
  const panel = document.createElement('div');
  panel.setAttribute(
    'style',
    [
      'position:fixed', 'left:4px', 'top:15%', 'z-index:9999', 'max-width:92vw',
      'font:11px/1.35 ui-monospace,monospace', 'color:#fff',
      'background:rgba(10,14,24,0.82)', 'border-radius:8px', 'padding:6px 8px',
      'pointer-events:none', 'white-space:pre-wrap', 'word-break:break-all',
    ].join(';'),
  );
  const lines: string[] = [];
  const MAX = 14;
  const push = (s: string): void => {
    lines.push(s);
    while (lines.length > MAX) lines.shift();
    panel.textContent = lines.join('\n');
  };
  root.appendChild(panel);

  const ua = navigator.userAgent.replace(/Mozilla\/5\.0 \([^)]*\)\s*/, '');
  push(`build=fix-22efd7f dpr=${window.devicePixelRatio} vv=${window.visualViewport ? `${Math.round(window.visualViewport.width)}x${Math.round(window.visualViewport.height)}@${window.visualViewport.scale}` : 'none'}`);
  push(`inner=${window.innerWidth}x${window.innerHeight} ua=${ua.slice(0, 60)}`);
  try {
    const safeTop = getComputedStyle(document.documentElement).getPropertyValue('--safe-top') || '(unset)';
    push(`--safe-top=${safeTop.trim() || '(empty)'}`);
  } catch { /* ignore */ }

  window.addEventListener('error', (ev) => push(`ERR ${ev.message} @${(ev.filename ?? '').split('/').pop()}:${ev.lineno}`));
  window.addEventListener('unhandledrejection', (ev) => push(`REJ ${String(ev.reason).slice(0, 120)}`));

  let canvasGot = 0;
  hooks.canvas.addEventListener('pointerdown', () => {
    canvasGot += 1;
  });

  const describe = (x: number, y: number): string => {
    const el = document.elementFromPoint(x, y);
    if (!el) return 'null';
    const cs = getComputedStyle(el);
    const cls = String((el as HTMLElement).className || '').split(' ')[0];
    return `${el.tagName}${cls ? '.' + cls : ''}[pe=${cs.pointerEvents}]`;
  };

  let n = 0;
  window.addEventListener(
    'pointerdown',
    (ev) => {
      n += 1;
      push(`#${n} pd (${Math.round(ev.clientX)},${Math.round(ev.clientY)}) tgt=${(ev.target as HTMLElement)?.tagName}.${String((ev.target as HTMLElement)?.className || '').split(' ')[0]} hit=${describe(ev.clientX, ev.clientY)} canvasGot=${canvasGot}`);
    },
    { capture: true },
  );
  window.addEventListener(
    'touchstart',
    (ev) => {
      const t = ev.touches[0];
      if (t) push(`#${n} ts (${Math.round(t.clientX)},${Math.round(t.clientY)})`);
    },
    { capture: true, passive: true },
  );

  hooks.onSimEventText?.((text) => push(`sim: ${text}`));
}

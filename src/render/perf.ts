// Frame-time ring buffer + draw-call/triangle counters (plan §4 M2-T5, R7,
// AC#2). Pure math on the ring buffer (no THREE/DOM dependency) so it's
// unit-testable headless; the `?perf=1` HUD + clipboard dump wire this up to
// a live THREE.WebGLRenderer in the browser only (spike.ts).

export interface FrameStats {
  count: number;
  medianMs: number;
  p95Ms: number;
  /** Fraction of frames over `longFrameThresholdMs` (default 33ms — spec
   * AC#2's "장기 프레임(>33ms) ≤ 1%"). */
  longFrameRatio: number;
}

/** Fixed-capacity ring buffer of recent frame durations (ms), with
 * median/p95/long-frame-ratio queries. */
export class FrameTimeRingBuffer {
  private readonly buf: number[] = [];
  private writeIndex = 0;
  private filled = false;

  constructor(private readonly capacity: number) {
    if (capacity <= 0) throw new Error('FrameTimeRingBuffer: capacity must be > 0');
  }

  push(dtMs: number): void {
    this.buf[this.writeIndex] = dtMs;
    this.writeIndex = (this.writeIndex + 1) % this.capacity;
    if (this.writeIndex === 0) this.filled = true;
  }

  reset(): void {
    this.buf.length = 0;
    this.writeIndex = 0;
    this.filled = false;
  }

  get size(): number {
    return this.filled ? this.capacity : this.writeIndex;
  }

  private sorted(): number[] {
    return this.buf.slice(0, this.size).sort((a, b) => a - b);
  }

  median(): number {
    const s = this.sorted();
    if (s.length === 0) return 0;
    const mid = Math.floor(s.length / 2);
    return s.length % 2 === 0 ? (s[mid - 1]! + s[mid]!) / 2 : s[mid]!;
  }

  percentile(p: number): number {
    const s = this.sorted();
    if (s.length === 0) return 0;
    const index = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
    return s[index]!;
  }

  p95(): number {
    return this.percentile(95);
  }

  longFrameRatio(longFrameThresholdMs = 33): number {
    const s = this.sorted();
    if (s.length === 0) return 0;
    const longCount = s.filter((v) => v > longFrameThresholdMs).length;
    return longCount / s.length;
  }

  snapshot(longFrameThresholdMs = 33): FrameStats {
    return {
      count: this.size,
      medianMs: this.median(),
      p95Ms: this.p95(),
      longFrameRatio: this.longFrameRatio(longFrameThresholdMs),
    };
  }
}

/** Minimal shape of the fields perf reads off THREE.WebGLRenderer.info —
 * kept as a narrow structural type so this module doesn't need to import
 * `three` just to describe the numbers it reports. */
export interface RendererInfoLike {
  render: { calls: number; triangles: number };
  memory: { geometries: number; textures: number };
}

export interface PerfSnapshot extends FrameStats {
  drawCalls: number;
  triangles: number;
  geometries: number;
  backend: string;
  timestamp: string;
}

export function buildPerfSnapshot(frames: FrameTimeRingBuffer, info: RendererInfoLike, backend: string): PerfSnapshot {
  return {
    ...frames.snapshot(),
    drawCalls: info.render.calls,
    triangles: info.render.triangles,
    geometries: info.memory.geometries,
    backend,
    timestamp: new Date().toISOString(),
  };
}

/**
 * Browser-only: dumps `snapshot` to the console and, best-effort, the
 * clipboard (plan §5 R7 — "실기기 측정 편의를 위해 perf.ts가 결과 JSON을
 * 클립보드로 복사한다"). Never throws if clipboard access is unavailable
 * (permissions, non-secure context, headless).
 */
export async function dumpPerfSnapshot(snapshot: PerfSnapshot): Promise<void> {
  const json = JSON.stringify(snapshot, null, 2);
  // eslint-disable-next-line no-console
  console.info('[bus-escape:perf]', json);
  try {
    const nav = typeof navigator === 'undefined' ? undefined : navigator;
    await nav?.clipboard?.writeText(json);
  } catch {
    // Clipboard access denied/unavailable — the console dump above already
    // has the data, so this is a soft failure by design.
  }
}

/** Builds the `?perf=1` on-screen overlay element. Pure DOM construction —
 * caller (spike.ts) is responsible for appending it and calling `update()`
 * once per frame. */
export function buildPerfOverlay(doc: Document): { el: HTMLDivElement; update: (s: PerfSnapshot) => void } {
  const el = doc.createElement('div');
  el.style.cssText =
    'position:fixed;top:8px;left:8px;z-index:9999;font:12px/1.4 monospace;' +
    'color:#fff;background:rgba(0,0,0,0.6);padding:8px 10px;border-radius:6px;white-space:pre;pointer-events:none;';
  const update = (s: PerfSnapshot): void => {
    el.textContent =
      `backend: ${s.backend}\n` +
      `frames: ${s.count}\n` +
      `median: ${s.medianMs.toFixed(2)}ms  p95: ${s.p95Ms.toFixed(2)}ms\n` +
      `long(>33ms): ${(s.longFrameRatio * 100).toFixed(1)}%\n` +
      `drawCalls: ${s.drawCalls}  tris: ${s.triangles}  geoms: ${s.geometries}`;
  };
  return { el, update };
}

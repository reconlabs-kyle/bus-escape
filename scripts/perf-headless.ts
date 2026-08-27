// npm run perf:headless (plan §4 M2-T5, AC#2, R7; curated pass added
// M6-T1). Drives spike.html under playwright headless Chromium for a 30s
// measurement of the worst-case scene (48 vehicles + 12 queued + 70 seated
// + active particles/helicopter — see src/render/spike.ts) and records
// real GPU-vs-SwiftShader backend + frame-time distribution + actual
// renderer.info draw calls to reports/perf-headless.md.
//
// M6-T1 adds a second pass right after that one: the same headless
// measurement re-run against the REAL curated catalog's highest-density B5
// levels (L48-L50) instead of spike.ts's synthetic scene — see
// curated-perf.html / scripts/curated-perf-app.ts for that harness and its
// own header comment for why it can only report frame-time + backend (no
// renderer.info draw-call access without touching src/render/src/game,
// out of scope for this wave). Both passes are appended to the same
// reports/perf-headless.md.
//
// Deliberately records-only: plan §2.3/N4 — the 12.0ms/18.0ms thresholds are
// provisional until `npm run pilot`'s performance-pilot calibration freezes
// them (that calibration is Lane A's M1-T7, not this script's job). This
// script's exit code reflects whether the measurement *ran successfully*,
// never a pass/fail judgment against a threshold.
//
// Serves spike.html / curated-perf.html via vite's own dev server (not
// `vite preview`, which only serves a production `dist/` build) — both are
// dev-only harnesses, deliberately outside the shipped game's build output
// (AC#8's size budget is for main.ts's bundle, not these stress-test
// pages).

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser } from 'playwright';
import { createServer, type ViteDevServer } from 'vite';
import type { PerfSnapshot } from '../src/render/perf';
import type { CuratedPerfSnapshot } from './curated-perf-app';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const MEASUREMENT_MS = 30_000;
const POLL_INTERVAL_MS = 500;
const CURATED_MEASUREMENT_MS = 12_000;
const CURATED_LEVEL_IDS = [48, 49, 50];

interface PerfHandleWindow {
  __busEscapePerf?: {
    getSnapshot: () => PerfSnapshot;
    frameCount: () => number;
  };
}

interface CuratedPerfHandleWindow {
  __busEscapeCuratedPerf?: {
    getSnapshot: () => CuratedPerfSnapshot;
    frameCount: () => number;
  };
}

/** Fixed IPv4 loopback host/port, rather than `port: 0` (an ephemeral
 * assignment): vite's dev server binds `port: 0` to its configured/default
 * port anyway (not a random one) and, worse, defaults to the IPv6 loopback
 * (`::1`) when no `host` is given — which playwright's `127.0.0.1` request
 * can't reach, producing ERR_CONNECTION_REFUSED (found by running this
 * exact setup and inspecting `server.httpServer.address()`). 4173 (rather
 * than the common 5173 dev-server default) avoids colliding with a
 * developer's already-running `npm run dev`. */
const DEV_SERVER_HOST = '127.0.0.1';
const DEV_SERVER_PORT = 4173;

async function startDevServer(): Promise<{ server: ViteDevServer; base: string }> {
  const server = await createServer({
    root: ROOT,
    server: { host: DEV_SERVER_HOST, port: DEV_SERVER_PORT, strictPort: true },
  });
  await server.listen();
  const base = server.resolvedUrls?.local[0];
  if (!base) throw new Error('perf-headless: vite dev server did not report a resolved URL');
  return { server, base };
}

async function measure(url: string): Promise<PerfSnapshot> {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.goto(url, { waitUntil: 'load' });
    await page.waitForFunction(() => Boolean((window as unknown as PerfHandleWindow).__busEscapePerf), undefined, {
      timeout: 15_000,
    });

    // spike.ts's own render loop measures wall-clock time internally (see
    // mountSpikeApp's startTime/30_000ms check) and produces a stable
    // snapshot once it crosses that mark; this loop just waits at least
    // that long (+ a margin for page startup jitter) before reading it.
    const deadline = Date.now() + MEASUREMENT_MS + 5_000;
    while (Date.now() < deadline) {
      await page.waitForTimeout(POLL_INTERVAL_MS);
    }

    return await page.evaluate(() => (window as unknown as PerfHandleWindow).__busEscapePerf!.getSnapshot());
  } finally {
    await browser.close();
  }
}

async function measureCurated(browser: Browser, base: string, levelId: number): Promise<CuratedPerfSnapshot> {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    const url = `${base}curated-perf.html?level=${levelId}&perf=1`;
    await page.goto(url, { waitUntil: 'load' });
    await page.waitForFunction(
      () => Boolean((window as unknown as CuratedPerfHandleWindow).__busEscapeCuratedPerf),
      undefined,
      { timeout: 15_000 },
    );

    // Shorter window than the spike pass (12s vs 30s) — this is a
    // supplementary real-scene sanity check, not the AC#2/G3 hard gate
    // (that stays on spike.ts's synthetic scene), so it trades some sample
    // depth for keeping `npm run perf:headless`'s total wall time bounded
    // across 3 levels.
    const deadline = Date.now() + CURATED_MEASUREMENT_MS + 3_000;
    while (Date.now() < deadline) {
      await page.waitForTimeout(POLL_INTERVAL_MS);
    }

    return await page.evaluate(
      () => (window as unknown as CuratedPerfHandleWindow).__busEscapeCuratedPerf!.getSnapshot(),
    );
  } finally {
    await page.close();
  }
}

async function measureCuratedAll(base: string): Promise<CuratedPerfSnapshot[]> {
  const browser = await chromium.launch({ headless: true });
  try {
    const results: CuratedPerfSnapshot[] = [];
    for (const levelId of CURATED_LEVEL_IDS) {
      console.info(`[perf-headless] measuring curated L${levelId} for ${CURATED_MEASUREMENT_MS / 1000}s...`);
      const snapshot = await measureCurated(browser, base, levelId);
      console.info(`[perf-headless] curated L${levelId} snapshot:`, JSON.stringify(snapshot, null, 2));
      results.push(snapshot);
    }
    return results;
  } finally {
    await browser.close();
  }
}

function renderReport(snapshot: PerfSnapshot): string {
  const lines = [
    '# Headless Performance Measurement',
    '',
    `Generated: ${snapshot.timestamp}`,
    '',
    '**Records only — no pass/fail threshold applied here.** AC#2\'s 12.0ms /',
    '18.0ms thresholds are provisional until `npm run pilot` freezes them',
    '(plan §5 N4). This file exists so that calibration has real backend +',
    'distribution data to calibrate against.',
    '',
    '## Scene',
    '',
    '- Worst-case spike scene: 48 vehicles + 12 queued + 70 seated passengers + active particles/helicopter',
    '- `src/render/spike.ts` (`buildSpikeScene`)',
    '',
    '## Backend',
    '',
    `- \`${snapshot.backend}\``,
    '- SwiftShader (software rasterizer) if this string contains "SwiftShader" or "Software" — expected in most headless CI/sandbox environments without a real GPU.',
    '',
    '## Frame-time distribution',
    '',
    `- Frames sampled: ${snapshot.count}`,
    `- Median: ${snapshot.medianMs.toFixed(3)} ms`,
    `- p95: ${snapshot.p95Ms.toFixed(3)} ms`,
    `- Long-frame ratio (>33ms): ${(snapshot.longFrameRatio * 100).toFixed(2)}%`,
    '',
    '## Renderer.info (actual, not the node-test draw-call proxy)',
    '',
    `- Draw calls: ${snapshot.drawCalls}`,
    `- Triangles: ${snapshot.triangles}`,
    `- Geometries (renderer.info.memory): ${snapshot.geometries}`,
    '',
  ];
  return lines.join('\n');
}

function renderCuratedReport(snapshots: CuratedPerfSnapshot[]): string {
  const backendLabel = (b: string): string => (b.includes('SwiftShader') || b.includes('Software') ? `SwiftShader (${b})` : b);
  const lines = [
    '## Curated real-level scene (L48-L50, B5, actual gameplay replay)',
    '',
    'M6-T1 (plan §4): re-measured against the REAL curated catalog instead of',
    "spike.ts's synthetic worst-case — boots the actual production stack",
    "(`createSceneRenderer` + `createApp`, `bridge: 'animated'`, the",
    'committed `levels.json` catalog) for each level and continuously',
    "replays that level's own stored winning `taps` sequence (the same",
    "tap+settle pattern `test/app.headless.test.ts` uses for its curated",
    "replay), restarting and replaying again on every win — so the window",
    'stays busy with real animated exits/parking/boarding rather than a',
    'single idle frame.',
    '',
    '**Records only here too** — no threshold judgment. AC#2\'s draw-call/',
    "triangle/material budget is validated against spike.ts's synthetic",
    'scene (G3\'s hard gate, already passed), which structurally bounds',
    "every real curated level: 48 synthetic vehicles exceeds any curated",
    "level's actual vehicle count (L48-L50 measured here: 40/39/39 — B5's",
    'band cap is 43), and the 12-passenger visible-queue cap is a fixed',
    'rule (`tuning.VISIBLE_QUEUE`) independent of level. No `renderer.info`',
    "access was available here (`sceneBinder.ts`'s `RendererPort`",
    'abstraction does not expose the underlying `THREE.WebGLRenderer`, and',
    'this pass intentionally stayed out of src/render/src/game to get it —',
    'out of scope for this wave) — draw calls/triangles are therefore',
    `omitted; frame-time distribution below covers a ${CURATED_MEASUREMENT_MS / 1000}s window per level`,
    '(shorter than the spike pass\'s 30s, to keep 3-level total wall time bounded).',
    '',
    '| Level | Vehicles | Colors | Backend | Frames | Median ms | p95 ms | Long-frame % |',
    '|-------|----------|--------|---------|--------|-----------|--------|--------------|',
    ...snapshots.map(
      (s) =>
        `| L${s.levelId} | ${s.vehicleCount} | ${s.colorCount} | ${backendLabel(s.backend)} | ${s.count} | ${s.medianMs.toFixed(3)} | ${s.p95Ms.toFixed(3)} | ${(s.longFrameRatio * 100).toFixed(2)} |`,
    ),
    '',
    `Generated: ${snapshots[0]?.timestamp ?? new Date().toISOString()}`,
    '',
  ];
  return lines.join('\n');
}

async function main(): Promise<void> {
  const { server, base } = await startDevServer();
  try {
    const spikeUrl = `${base}spike.html?perf=1`;
    console.info(`[perf-headless] measuring ${spikeUrl} for ${MEASUREMENT_MS / 1000}s...`);
    const snapshot = await measure(spikeUrl);
    console.info('[perf-headless] snapshot:', JSON.stringify(snapshot, null, 2));

    const curatedSnapshots = await measureCuratedAll(base);

    const reportsDir = path.join(ROOT, 'reports');
    await mkdir(reportsDir, { recursive: true });
    const report = `${renderReport(snapshot)}\n${renderCuratedReport(curatedSnapshots)}`;
    await writeFile(path.join(reportsDir, 'perf-headless.md'), report, 'utf-8');
    console.info('[perf-headless] wrote reports/perf-headless.md');
  } finally {
    await server.close();
  }
}

main().catch((err: unknown) => {
  console.error('[perf-headless] failed:', err);
  process.exitCode = 1;
});

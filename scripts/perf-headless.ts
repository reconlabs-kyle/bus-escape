// npm run perf:headless (plan §4 M2-T5, AC#2, R7). Drives spike.html under
// playwright headless Chromium for a 30s measurement of the worst-case scene
// (48 vehicles + 12 queued + 70 seated + active particles/helicopter — see
// src/render/spike.ts) and records real GPU-vs-SwiftShader backend +
// frame-time distribution + actual renderer.info draw calls to
// reports/perf-headless.md.
//
// Deliberately records-only: plan §2.3/N4 — the 12.0ms/18.0ms thresholds are
// provisional until `npm run pilot`'s performance-pilot calibration freezes
// them (that calibration is Lane A's M1-T7, not this script's job). This
// script's exit code reflects whether the measurement *ran successfully*,
// never a pass/fail judgment against a threshold.
//
// Serves spike.html via vite's own dev server (not `vite preview`, which
// only serves a production `dist/` build) — spike.html is a dev-only
// harness, deliberately outside the shipped game's build output (AC#8's
// size budget is for main.ts's bundle, not this stress-test page).

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer, type ViteDevServer } from 'vite';
import type { PerfSnapshot } from '../src/render/perf';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const MEASUREMENT_MS = 30_000;
const POLL_INTERVAL_MS = 500;

interface PerfHandleWindow {
  __busEscapePerf?: {
    getSnapshot: () => PerfSnapshot;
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

async function startDevServer(): Promise<{ server: ViteDevServer; url: string }> {
  const server = await createServer({
    root: ROOT,
    server: { host: DEV_SERVER_HOST, port: DEV_SERVER_PORT, strictPort: true },
  });
  await server.listen();
  const base = server.resolvedUrls?.local[0];
  if (!base) throw new Error('perf-headless: vite dev server did not report a resolved URL');
  return { server, url: `${base}spike.html?perf=1` };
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

async function main(): Promise<void> {
  const { server, url } = await startDevServer();
  try {
    console.info(`[perf-headless] measuring ${url} for ${MEASUREMENT_MS / 1000}s...`);
    const snapshot = await measure(url);
    console.info('[perf-headless] snapshot:', JSON.stringify(snapshot, null, 2));

    const reportsDir = path.join(ROOT, 'reports');
    await mkdir(reportsDir, { recursive: true });
    await writeFile(path.join(reportsDir, 'perf-headless.md'), renderReport(snapshot), 'utf-8');
    console.info('[perf-headless] wrote reports/perf-headless.md');
  } finally {
    await server.close();
  }
}

main().catch((err: unknown) => {
  console.error('[perf-headless] failed:', err);
  process.exitCode = 1;
});

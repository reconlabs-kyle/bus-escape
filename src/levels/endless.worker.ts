// Web Worker entry point for endless-mode generation (plan §4 M5-T2). Keeps
// generateEndlessLevel's solve() work off the main thread while M4-T4's
// loading modal is up. Loaded via Vite's native worker support
// (`new Worker(new URL('./endless.worker.ts', import.meta.url), { type:
// 'module' })`, see endless.ts's getWorker()) — no bundler plugin, no new
// dependency (plan §1.3: exactly 2 runtime deps).
//
// Deliberately does NOT add "webworker" to tsconfig.json's shared `lib`
// array: that array also serves the main-thread/Node code (DOM lib), and
// TypeScript's DOM and webworker libs declare conflicting global types for
// the same identifiers (`self`, `postMessage`, ...) when both are present
// in one program — a genuine, well-known incompatibility, not something
// `skipLibCheck` papers over (these are ambient global declarations, not
// library .d.ts files skipLibCheck skips checking). Instead, this file
// locally shadows just the two worker-global members it actually touches;
// because this file has top-level import/export statements (making it an
// ES module), a `declare const` here is module-scoped, not a global
// augmentation — it can never conflict with the rest of the program's DOM-
// lib-based `self` typing.
declare const self: {
  onmessage: ((event: { data: EndlessWorkerRequest }) => void) | null;
  postMessage: (data: EndlessWorkerResponse) => void;
};

import { generateEndlessLevel } from './endless';
import type { EndlessWorkerRequest, EndlessWorkerResponse } from './endless';

self.onmessage = (event) => {
  const { id, level } = event.data;
  try {
    const result = generateEndlessLevel(level);
    self.postMessage({ id, ok: true, level: result });
  } catch (err) {
    self.postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};

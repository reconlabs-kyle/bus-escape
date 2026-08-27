import { configDefaults, defineConfig } from 'vitest/config';

// Kept separate from vite.config.ts: importing `defineConfig` from
// 'vitest/config' (not 'vite') is what lets the `test` key typecheck here.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    exclude: [...configDefaults.exclude, '**/*.slow.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/core/**/*.ts', 'src/ui/save.ts', 'src/ui/economy.ts', 'src/game/**/*.ts'],
      // Per-glob thresholds (vitest 3.x's `thresholds` accepts glob-keyed
      // entries instead of one flat global bar — Wave 4 round-2
      // verification: "coverage gate regression prevention", added when
      // src/game/** was folded into `include` for the first time here).
      // src/core/** and src/ui/{save,economy}.ts keep the original AC#7 bar
      // (85 lines / 75 branches, unchanged) exactly as before this file had
      // any glob-keyed entries at all.
      //
      // src/game/** gets its OWN, lower, evidence-based floor rather than
      // being folded into the 85/75 bar — measured via `npm run test:cov`
      // on 2026-08-27 (this same round): 77.78% lines / 91.41% branches /
      // 85.71% functions, aggregated across the whole src/game/** glob (not
      // per-file). That number is NOT evenly spread — it's pulled down
      // almost entirely by two files neither of which this lane owns or
      // can reasonably move: sceneBinder.ts (26.44% lines) does three.js/
      // WebGL scene construction that is inherently hard to exercise
      // headlessly (sceneBinder.test.ts covers its pure LevelData->scene
      // mapping logic — reproductionErrors/buildLevelScene — but not
      // createSceneRenderer's mount/render-loop internals, which need a
      // real WebGL context); renderer-port.ts is a pure type-only
      // interface file with ZERO executable statements, so it reports 0%
      // but — like core/types.ts, core/events.ts, core/sim-api.ts, which
      // already exhibit the identical pattern above — contributes 0
      // statements to the WEIGHTED aggregate, i.e. it does not actually
      // drag the ratio down. app.ts itself (this lane's own file) measures
      // 100% lines / 94.11% branches / 100% functions. The thresholds
      // below are set a small, deliberate margin BELOW the measured
      // baseline (not at it) so routine test refactors don't flake the
      // gate, while still catching a genuine regression (e.g. deleted
      // app.ts test coverage) — this is a regression floor for TODAY's
      // baseline, not a target additional game/** work must clear.
      thresholds: {
        'src/core/**/*.ts': { lines: 85, branches: 75 },
        'src/ui/save.ts': { lines: 85, branches: 75 },
        'src/ui/economy.ts': { lines: 85, branches: 75 },
        'src/game/**/*.ts': { lines: 77, branches: 90 },
      },
    },
  },
});

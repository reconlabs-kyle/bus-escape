# Bus Escape: Traffic Jam (web clone)

A Bus Out-style vehicle jam puzzle, rebuilt for the web with observed rules and
parameters from the original mobile game. Vite + TypeScript + vanilla
Three.js + GSAP, no server/backend, deploys as a static site.

Full implementation plan: `.omc/plans/ralplan-bus-escape-web-game.md` (not
committed — local planning artifact).

## Requirements

- Node.js >= 20 (developed against v25.9.0)
- npm >= 10

## Setup

```sh
npm install
```

## Develop

```sh
npm run dev
```

Opens a local dev server with hot reload.

## Typecheck

```sh
npm run typecheck
```

## Test

```sh
npm run test          # fast suite (vitest.config.ts)
npm run test:watch    # watch mode
npm run test:cov      # with coverage (src/core/**, src/ui/save.ts, src/ui/economy.ts)
npm run test:levels   # slow levels.json/seeds.json checksum regression (~85s, vitest.slow.config.ts)
```

## Build

```sh
npm run build
```

Type-checks (`tsc --noEmit`) then builds a static production bundle to
`dist/` via `vite build`. Preview it locally with:

```sh
npm run preview
```

## Level data & reports

```sh
npm run gen:levels    # regenerate src/levels/levels.json + seeds.json from the generator
npm run pilot         # calibrate difficulty-report thresholds (reports/pilot-calibration.md)
npm run report        # headless difficulty report (reports/difficulty-report.md)
npm run size          # gzip bundle size gate (400KB hard cap)
npm run perf:headless # playwright headless perf gate
```

If you change `src/core/generator.ts` or `src/core/difficulty.ts`, re-run
`npm run gen:levels` and commit `src/levels/levels.json` and
`src/levels/seeds.json` together — `npm run test:levels` checks that the
seeds reproduce the committed levels.

## Architecture

- `src/core/**` — renderer-independent pure TypeScript game logic (rules,
  simulator, generator, solver). No `three`, `gsap`, DOM, or `Math.random`
  imports; the same code drives both real gameplay and offline level
  verification.
- `src/render/**` — Three.js scene, procedural meshes, camera, effects.
- `src/game/**` — core-to-render bridge, input handling, GSAP orchestration.
- `src/ui/**` — DOM-overlay HUD, boosters, modals.
- `src/levels/**` — curated level data (`levels.json`) and seed table
  (`seeds.json`).
- `scripts/**` — offline generation, difficulty report, size/perf gates.
- `test/**` — vitest unit/integration tests.

## Deploy

Static build only, no backend. `npm run build` produces `dist/`, deployable
to any static host (GitHub Pages, Vercel, Cloudflare Pages, ...).
`.github/workflows/deploy.yml` is wired for GitHub Pages once this repo has a
remote and Pages is enabled in the repo settings.

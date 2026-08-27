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

Opens a local dev server (prints the URL, typically
`http://localhost:5173/`) with hot reload.

### Play locally

Open the dev server URL in a browser (desktop or mobile — it's responsive,
portrait-first). Tap/click a vehicle in the lot: if the cells in front of it
(in the direction of its painted arrow) are all empty, it drives out and
auto-parks in the first free slot along the road, boarding matching-color
queued passengers one at a time until full, then departs and frees the
slot. Tapping a blocked vehicle just bumps it in place. Use the booster bar
(sort/remix/remove) or unlock a paid slot to escape a `stuck` layout. Clear
all 50 curated levels to unlock endless mode (procedurally generated,
verified levels 51+).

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
npm run perf:headless # playwright headless perf gate — spike.html's synthetic
                       # worst-case scene, then the real curated L48-L50 scenes
```

If you change `src/core/generator.ts` or `src/core/difficulty.ts`, re-run
`npm run gen:levels` and commit `src/levels/levels.json` and
`src/levels/seeds.json` together — `npm run test:levels` checks that the
seeds reproduce the committed levels.

`spike.html` and `curated-perf.html` (repo root) are dev-only performance
harnesses `npm run perf:headless` drives under playwright — not linked from
the shipped game and not part of the `npm run build`/`npm run preview`
output (vite only bundles `index.html`'s entry). Both are only reachable at
their own path while `npm run dev` is running (e.g.
`http://localhost:5173/spike.html`), for iterating on rendering performance
directly; there's no in-game link to either.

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
to any static host (GitHub Pages, Vercel, Cloudflare Pages, ...) — `base:
'./'` in `vite.config.ts` keeps every asset reference relative, so `dist/`
works unmodified from any subpath, not just a domain root.

`.github/workflows/deploy.yml` is wired for GitHub Pages and runs on every
push to `main`: `npm ci` → `typecheck` → `test` → `test:levels` → `build` →
`size`, then uploads `dist/` as a Pages artifact and deploys it. This repo
has no git remote yet, so the workflow has never run — to actually deploy:

1. Create a GitHub repo and add it as this repo's remote (`git remote add
   origin <url>`), then push `main`.
2. In the GitHub repo's **Settings → Pages**, set **Source** to **GitHub
   Actions** (one-time setup — the workflow needs this enabled before its
   `deploy` job can publish).
3. The push itself (or a manual **Actions → Deploy → Run workflow**) runs
   the pipeline above and publishes to the Pages URL GitHub shows in the
   workflow run summary and in **Settings → Pages**.

For Vercel/Cloudflare Pages instead: point their build command at `npm run
build` and output directory at `dist`; no other config needed.

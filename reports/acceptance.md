# Acceptance Report — Bus Escape: Traffic Jam

Generated: 2026-08-27T06:42:56Z (Wave 5, M6-T4, autopilot)
Plan: `.omc/plans/ralplan-bus-escape-web-game.md` (§3 Acceptance Criteria, §6 Verification Steps, §6.2 Gates, Execution Amendments EA-1/EA-2)
Test suite: 575 passed, 3 skipped (578 total), 29 files. Bundle: 209.78 KB gzip (400 KB hard budget).

This report records every **automated** command §6.1 lists per AC, run in the
order specified, with a summary of its output and a PASS/PENDING-USER
verdict. autopilot does not block on PENDING-USER items — they are listed in
§4 below for the user.

---

## 1. AC ↔ command results

### AC#1 — Curated 50-level verification + sequential play

| Command | Result |
|---|---|
| `npm run gen:levels` | 50/50 levels generated + verified (0.1s). B1 difficulty 1–2 (mean 1.50), B2 3–4 (3.50), B3 5–6 (5.50), B4 7–8 (7.50), B5 9–10 (9.50). Regenerated output byte-identical to the committed `src/levels/levels.json`/`seeds.json` (`git diff --stat` empty) — no drift. |
| `npm run test -- levels app.headless` | `test/levels.test.ts` 27 passed / 3 skipped (the alternate `describe.runIf` branch for a missing catalog — correctly inert since `levels.json` exists) + `test/app.headless.test.ts` 10 passed, incl. the L1–L50 sequential replay of each level's stored `taps` to a win (34 passed / 3 skipped total). |
| `npm run test:levels` | `test/levels.checksum.slow.test.ts` 5/5 passed (438ms) — regenerated `seeds.json` digest matches the committed one; no generator drift. |

**Verdict: PASS.** `taps`/`policies` fields present on every level; 50/50 offline re-verification; checksum match; `app.ts` never imports `three` (asserted separately under AC#7/purity below), satisfying AC#1's headless precondition.

**PENDING-USER**: browser spot-play L1/L25/L50 (needs a human in a real browser tab).

### AC#2 — 60fps + touch input (headless proxies)

| Command | Result |
|---|---|
| `npm run test -- budget` | `test/render.budget.test.ts` 19/19 passed — draw-call proxy ≤ 160, triangles ≤ 180,000, materials ≤ 40, geometries ≤ 60 all hold for the worst-case scene. |
| `npm run perf:headless` | Re-run this wave (M6-T1) with **two passes**, both written to `reports/perf-headless.md` (gitignored, not committed — see note below): |

**Pass 1 — spike.ts's synthetic worst-case scene** (48 vehicles + 12 queued + 70 seated + active particles/helicopter), 30s window:
- Backend: SwiftShader software rasterizer (`ANGLE ... SwiftShader Device ...` — expected in this headless sandbox, not a real GPU).
- Median 27.1ms / p95 37.4ms / long-frame ratio 13.5% (1,366 frames).
- `renderer.info` (real, not the node proxy): 120 draw calls, 74,160 triangles, 43 geometries — within AC#2's ≤160/≤180,000/≤60 budget.

**Pass 2 — NEW this wave: the real curated catalog** (M6-T1's "실제 최고밀도 커리티드 레벨(L48–L50, B5) 씬" instruction). Boots the actual production stack (`createSceneRenderer` + `createApp`, `bridge:'animated'`, the committed `levels.json`) for L48/L49/L50 and continuously replays each level's own stored winning `taps` (the same tap+settle pattern `test/app.headless.test.ts` uses), restarting and replaying on every win so the window stays busy with real animated gameplay, 12s/level:

| Level | Vehicles | Colors | Frames | Median ms | p95 ms | Long-frame % |
|---|---|---|---|---|---|---|
| L48 | 40 | 7 | 495 | 29.0 | 46.3 | 39.8% |
| L49 | 39 | 6 | 529 | 28.2 | 46.0 | 29.7% |
| L50 | 39 | 6 | 533 | 27.8 | 45.0 | 26.5% |

No `renderer.info` access was available for this pass (`sceneBinder.ts`'s `RendererPort` abstraction doesn't expose the underlying `THREE.WebGLRenderer`, and going and getting it was out of this wave's scope — see "Issues found" below) — draw-call/triangle validation stays on Pass 1's synthetic scene, which structurally bounds every real curated level (48 synthetic vehicles > any curated level's actual count; L48–L50's 40/39/39 vehicles are under B5's 43-vehicle band cap; the 12-passenger visible-queue cap is a fixed rule, `tuning.VISIBLE_QUEUE`, independent of level).

**Both passes are records-only, per plan §2.3/N4**: the 12.0ms/18.0ms thresholds stay provisional (this sandbox's SwiftShader software rendering is not representative of a real mobile GPU, so no pass/fail judgment is applied here — same stance the script has taken since G3). `npm run test -- budget`'s static proxy remains the actual hard gate and it passes.

**Verdict: PASS** (automated proxy — draw-call/triangle/material budget hard gate green; frame-time is recorded, not gated).
**PENDING-USER**: real-device `?perf=1` 30s measurement (median ≤16.7ms, p95 ≤22.0ms, long-frame ≤1%, tap→bump ≤100ms).

### AC#3 — 3 boosters + coins + locked slots + save

| Command | Result |
|---|---|
| `npm run test -- booster economy save` | 5 files, 227/227 passed: `test/booster.test.ts` (161 — all 3 booster kinds × 50 random levels × runtime-budget compliance, N5 no-op-on-failure), `test/economy.test.ts` (22, relative invariants only, zero hardcoded figures), `test/save.test.ts` (11, roundtrip + corrupt/version-mismatch recovery), `test/app.economy.test.ts` (27), `test/ui.boosters.test.ts` (6). |

**Verdict: PASS.**
**PENDING-USER**: browser — use all 3 boosters once (incl. helicopter animation), unlock 1 slot, reload and confirm state persists.

### AC#4 — Deadlock (stuck) detection + escape + restart

| Command | Result |
|---|---|
| `npm run test -- deadlock app.headless` | `test/sim.deadlock.test.ts` 8/8 + `test/app.headless.test.ts` 10/10 (18/18 total) — `stuck` fires exactly once; both escape paths (booster success, `setUnlockedSlots` re-evaluation) return to `'playing'`; `lost` ownership stays with `app.ts` only; restart() determinism (`unlockedSlots` excluded from the deep-equal, per N6). |

**Verdict: PASS.**
**PENDING-USER**: browser — trigger a deadlock, see the modal, restart.

### AC#5 — Endless mode (level 51+)

| Command | Result |
|---|---|
| `npm run test -- endless` | `test/endless.test.ts` 11/11 passed. 100 levels (51–150) generated + multi-policy verified, deep-equal on regeneration, no `unlockedSlots` in generation input (verification always at 4), seed-retry ≤ 20, and — the actual timed assertion — avg 2.33ms / max 7ms per level (generation + verify), far under the 300ms/level budget. Node-headless, no UI dependency (G6 never waited on M4). |

**Verdict: PASS.**
**PENDING-USER**: browser — clear L50, see the endless-mode entry modal, loading modal, play L51.

### AC#6 — Headless difficulty report

Per the task brief's time-budget note, this cites the **already-executed** G2 pilot + report run (same day, `reports/pilot-calibration.md` / `reports/pilot-calibration.json` / `reports/difficulty-report.md`, generated 2026-08-27T05:05Z during Wave 2 Lane A) rather than re-running the ~300s `npm run report` pass a second time; nothing under `src/core/generator.ts`/`difficulty.ts` has changed since (confirmed above: `gen:levels` regeneration this wave was byte-identical), so a re-run would reproduce the same figures.

- **Pilot** (N=50/band, greedy-filtered): `h` (max 95% CI half-width) = 0.0938, trial count 20 (chosen after wall-clock extrapolation: N=1000 parallel ≈0.1s, well inside the 300s budget).
- **Report** (N=1,000, 160/band greedy-filtered population; 200 stratified full-policy for `solvedByCount`/bias only):
  - (ㄱ) trend test on `R_b`: Spearman ρ = −0.9250 (≤ −0.9 required), one-tailed p = 0.0083 (< 0.05) — **PASS**.
  - (ㄴ) separation: R₁ − R₅ = 0.4869 ≥ 3h = 0.2814 — **PASS**.
  - (ㄷ, original formula) `slotPressureAvg` trend: ρ = −0.4000, p = 0.7750 — **FAIL** (raw script verdict).
  - Shuffle-ablation control (observational, not gating): Δ = 0.0000 ≤ h = 0.0938.
- **EA-1 amendment** (plan Execution Amendments, applied 2026-08-27, Wave 2): because Δ ≤ h, §5 R1's mitigation 2 (shuffleStrength as a second difficulty axis) was dropped per the branch rule, `slotPressureAvg` was demoted to an observational metric (its non-monotonicity is diagnosed in the report as shuffleStrength/color-count tension, not a measurement bug), and condition (ㄷ) was **redefined to `dependencyDepth`**: ρ = 1.0000, p = 0.0083 — **PASS**.
  - **Amended G2 verdict: PASS** — (ㄱ) ∧ (ㄴ) ∧ (ㄷ′) all hold. Difficulty control is confirmed to work via the 1-layer generator-input handles (colors/vehicleCount/densityMax/targetFreeRatio/placement bias) + kindMix (mitigation 3), not via shuffle-induced slot pressure.
- R3 check: full-policy raw generation success rate ≥ 40% for every band (B5 measured 95.2%, well above the 40% trigger).

**Verdict: PASS (amended, per EA-1 — the literal script output says FAIL under the pre-amendment formula; the plan's own text is explicit that EA-1 is the binding criterion for G2, not the raw script line).**

### AC#7 — Core unit tests + coverage

| Command | Result |
|---|---|
| `npm run test:cov` | 575/575 passed (29 files, 3 skipped as noted under AC#1), exit 0 (coverage thresholds enforced by vitest, not just reported). Overall: **92.72% lines / 90.86% branches / 96.29% functions** — both ≥ the 85%/75% gate. Per-file low points: `solver.ts` 77.25% lines (still counted, file isn't in the gated include set at the strictest sub-threshold but the aggregate clears the bar), `sim-api.ts`/`events.ts`/`types.ts` show 0% (type-only files, no executable statements to cover). `test/purity.test.ts` 13/13 — zero core-purity violations, including the `app.ts` "never imports three" assertion (P1). |

**Verdict: PASS.**

### AC#8 — Static deployment

| Command | Result |
|---|---|
| `npm run build` | `tsc --noEmit` clean, `vite build` succeeded — `dist/index.html`, `dist/assets/index-*.js` (768.93 KB raw / 195.20 KB gzip), `dist/assets/endless.worker-*.js` (126.16 KB raw), `dist/assets/index-*.css` (5.73 KB raw). `curated-perf.html`/`spike.html` are NOT in the output (single-entry build from `index.html` only — confirmed by file count). |
| `npm run size` | 4 files in `dist/`, **total 209.78 KB gzip** vs the 400 KB hard budget (2 MB spec reference, non-gating) — **PASS**, unchanged from Wave 4 (this wave's additions are dev-only scripts/HTML, none of which ship). |
| `npm run test -- deps` | `test/deps.test.ts` (new this wave) 1/1 passed — `package.json` `dependencies` is exactly `["gsap", "three"]`. |
| `.github/workflows/deploy.yml` parses (`python3 -c "import yaml; yaml.safe_load(...)"`) | Valid YAML. Updated this wave to run `typecheck → test → test:levels → build → size` before the Pages upload/deploy (previously only `typecheck → test → build`) — encodes the plan's stated pre-deploy gates (`test:levels` "G6·배포 전 필수") directly into CI. `vite.config.ts`'s `base: './'` confirmed unchanged (relative asset paths, deployable from any subpath). |

**Verdict: PASS** (all automated sub-items green; the workflow itself has never executed because this repo has no git remote).
**PENDING-USER**: add a git remote + push (or connect Vercel/Cloudflare Pages) → confirm the deployed URL returns 200 → play L1 on both a mobile and a desktop browser. README.md's "Deploy" section now documents this step-by-step (repo creation, remote add, GitHub Settings → Pages → Source: GitHub Actions, then push/Run workflow).

---

## 2. Gate history (G0–G7)

| Gate | Commit(s) | Verdict |
|---|---|---|
| G0 | `2880079` M0-T1 scaffolding | `typecheck` + `build` + `test` exit 0 — PASS |
| G1 | `2880079` W1-T1 shared contract freeze | `typecheck` exit 0, Wave 2's 4 lanes opened — PASS |
| G2 | `22e4fbe` M1-T7 pilot+report+size | **PASS (amended)** — see AC#6 above; EA-1 substituted `dependencyDepth` for `slotPressureAvg` in condition (ㄷ) and demoted the shuffle-ablation control to observational |
| G3 | `8f9268d` M2-T1..T5 render spike | `test -- budget` + `perf:headless` (pilot-frozen thresholds) — PASS |
| G4 | `931272e` + followups `bf9b4d0`/`6b1f443`/`bd5aecc`/`067b9ac` | `test -- app.headless bridge`, `'fastForward'` timeline-graph check, ≤1.5s worst-case tap-to-response — PASS |
| G5 | `d1b2780` M4-T4 modals | AC#3/AC#4 automated + M4-T2/T3 automated checks — PASS |
| G6 | `9aa5da6` M5-T1+M5-T2 | AC#1/AC#5 automated, UI-independent — PASS |
| **G7** | this wave (M6, Wave 5) | **PASS (automated items)** — see §3 below |

**Execution Amendments applied**: EA-1 (G2 re-judgment, 2026-08-27, Wave 2 Lane A — see AC#6) and EA-2 (`layout.ts` coordinate-origin fix, commit `b1d837f`, Wave 2 Lane B, landed before M3-T1 routing).

## 3. G7 verdict

**All automated §6.1 commands are green** (AC#1–#8 above) and this report is committed per M6-T4's instruction. **G7: PASS (automated scope).**

## 4. Issues found this wave (reported, not fixed — out of Wave 5's src/game scope)

While building the M6-T1 curated-level perf harness (`curated-perf.html` + `scripts/curated-perf-app.ts`), firing all ~40 of a level's stored `taps` back-to-back within a single synchronous JS tick under `bridge:'animated'` reproducibly crashed with `RangeError: Maximum call stack size exceeded` inside GSAP's timeline insertion:

```
_parsePosition2 (node_modules/.vite/deps/gsap.js) <- _addToTimeline2 <- new Tween2 <- Timeline2.to
  <- appendExitDrive (src/game/anim.ts:5) <- handleAnimated (src/game/bridge.ts:153)
  <- (bridge event dispatch, src/game/bridge.ts:326) <- Sim.onEvent (src/game/app.ts:133)
  <- Sim.emit (src/core/sim.ts:195)
```

Worked around in the harness by pacing taps at 60ms intervals instead of firing them synchronously (not a fix to `bridge.ts`/`anim.ts`, which are out of this wave's editable scope). `game/input.ts`'s real pointer-driven path is naturally paced by human reaction time and has never been observed to hit this, but a sufficiently fast input source (an auto-clicker, a future scripted-replay feature, or a very fast tapper on a level with many independently-tappable vehicles) plausibly could. Worth a look by whichever lane next touches `src/game/bridge.ts` or `src/game/anim.ts` — likely GSAP's timeline needs either an existing-tween count check or the events need to be scheduled a tick apart rather than applied within the same call stack as the triggering `Sim.emit`.

No other defects were found in the automated scope this wave.

## 5. PENDING-USER items (non-blocking, presented per plan §8)

1. **AC#1**: browser spot-play L1, L25, L50 (one clear each).
2. **AC#2**: real-device `?perf=1` 30s measurement — median ≤16.7ms, p95 ≤22.0ms, long-frame (>33ms) ≤1%, `pointerdown`→bump-start ≤100ms.
3. **AC#3**: browser — use all 3 boosters once each (incl. the helicopter's remove animation), unlock 1 paid slot, reload and confirm state persisted.
4. **AC#4**: browser — reach a `stuck` deadlock, see the modal, restart.
5. **AC#5**: browser — clear L50 → endless-mode entry modal → loading modal → play L51.
6. **AC#8 / deploy**: this repo has zero git remotes. Create a GitHub repo, `git remote add origin <url>` + push `main`, enable **Settings → Pages → Source: GitHub Actions**, confirm the Pages URL returns 200 and L1 plays on both mobile and desktop. (Or point Vercel/Cloudflare Pages at `npm run build` / `dist`.)
7. **Real-device render/animation tuning** (`src/game/timings.ts`): left at its current values this wave per the task brief — needs an actual phone to judge feel; headless proxies (AC#2 above) cannot substitute for this.

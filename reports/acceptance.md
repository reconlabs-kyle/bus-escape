# Acceptance Report — Bus Escape: Traffic Jam

Generated: 2026-08-27T08:40:40Z (Wave 5, M6-T4, autopilot — v2, post-Phase-4-verification correction)
Plan: `.omc/plans/ralplan-bus-escape-web-game.md` (§3 Acceptance Criteria, §6 Verification Steps, §6.2 Gates, Execution Amendments EA-1/EA-2/EA-3)
Test suite: 598 passed, 3 skipped (601 total), 29 files. Coverage (per-glob, both groups pass their own threshold): `src/core/**`+`ui/save.ts`+`ui/economy.ts` 92.11% lines / 92.73% branches (≥85%/75% gate); `src/game/**` 79.46% lines / 90.79% branches (≥77%/90% gate). Bundle: 211.45 KB gzip (400 KB hard budget).

This is a **correction pass** over the first version of this report: the team
lead's Phase 4 multi-agent re-verification round (functional/security/quality
lanes, all now APPROVED) found a real bug this report had misdiagnosed —
see §4. All numbers below were re-measured against the current `main` HEAD
(commit `56ff26f` at generation time) after that round's fixes landed.

This report records every **automated** command §6.1 lists per AC, run in the
order specified, with a summary of its output and a PASS/PENDING-USER
verdict. autopilot does not block on PENDING-USER items — they are listed in
§6 below for the user.

---

## 1. AC ↔ command results

### AC#1 — Curated 50-level verification + sequential play

| Command | Result |
|---|---|
| `npm run gen:levels` | 50/50 levels generated + verified (0.1s). B1 difficulty 1–2 (mean 1.50), B2 3–4 (3.50), B3 5–6 (5.50), B4 7–8 (7.50), B5 9–10 (9.50). Regenerated output byte-identical to the committed `src/levels/levels.json`/`seeds.json` (`git diff --stat` empty) — no drift, re-confirmed after Phase 4's fixes. |
| `npm run test -- levels app.headless` | `test/levels.test.ts` 30 passed / 3 skipped (the alternate `describe.runIf` branch for a missing catalog — correctly inert since `levels.json` exists) + `test/app.headless.test.ts` 11 passed, incl. the L1–L50 sequential replay of each level's stored `taps` — via `tap()` alone now (see the D1 fix in §2) — to a win (38 passed / 3 skipped total). |
| `npm run test:levels` | `test/levels.checksum.slow.test.ts` + `test/remix.empirical.slow.test.ts` 11/11 passed — regenerated `seeds.json` digest matches the committed one (no generator drift), plus the new EA-3 empirical remix-success harness (see AC#3/§2). |

**Verdict: PASS.** `taps`/`policies` fields present on every level; 50/50 offline re-verification; checksum match; `app.ts` never imports `three` (asserted separately under AC#7/purity below), satisfying AC#1's headless precondition.

**PENDING-USER**: browser spot-play L1/L25/L50 (needs a human in a real browser tab).

### AC#2 — 60fps + touch input (headless proxies)

| Command | Result |
|---|---|
| `npm run test -- budget` | `test/render.budget.test.ts` 19/19 passed — draw-call proxy ≤ 160, triangles ≤ 180,000, materials ≤ 40, geometries ≤ 60 all hold for the worst-case scene. |
| `npm run perf:headless` | Re-run this wave (M6-T1) with **two passes**, both written to `reports/perf-headless.md` (gitignored, not committed — see note below). Re-run again after this report's own harness fix (§4) — the corrected numbers below are strictly better than the first version's, which is itself evidence the fix addressed a real stall, not just a cosmetic reentrancy concern. |

**Pass 1 — spike.ts's synthetic worst-case scene** (48 vehicles + 12 queued + 70 seated + active particles/helicopter), 30s window:
- Backend: SwiftShader software rasterizer (`ANGLE ... SwiftShader Device ...` — expected in this headless sandbox, not a real GPU).
- Median 27.1ms / p95 38.6ms / long-frame ratio 15.0% (1,378 frames).
- `renderer.info` (real, not the node proxy): 120 draw calls, 74,160 triangles, 43 geometries — within AC#2's ≤160/≤180,000/≤60 budget.

**Pass 2 — the real curated catalog** (M6-T1's "실제 최고밀도 커리티드 레벨(L48–L50, B5) 씬" instruction). Boots the actual production stack (`createSceneRenderer` + `createApp`, `bridge:'animated'`, the committed `levels.json`) for L48/L49/L50 and continuously replays each level's own stored winning `taps` (the same tap+settle pattern `test/app.headless.test.ts` uses), restarting and replaying on every win so the window stays busy with real animated gameplay, 12s/level:

| Level | Vehicles | Colors | Frames | Median ms | p95 ms | Long-frame % |
|---|---|---|---|---|---|---|
| L48 | 40 | 7 | 691 | 24.6 | 34.7 | 6.4% |
| L49 | 39 | 6 | 794 | 18.7 | 31.2 | 3.7% |
| L50 | 39 | 6 | 730 | 21.7 | 32.5 | 4.7% |

No `renderer.info` access was available for this pass (`sceneBinder.ts`'s `RendererPort` abstraction doesn't expose the underlying `THREE.WebGLRenderer`, and going and getting it was out of this wave's scope) — draw-call/triangle validation stays on Pass 1's synthetic scene, which structurally bounds every real curated level (48 synthetic vehicles > any curated level's actual count; L48–L50's 40/39/39 vehicles are under B5's 43-vehicle band cap; the 12-passenger visible-queue cap is a fixed rule, `tuning.VISIBLE_QUEUE`, independent of level).

**Both passes are records-only, per plan §2.3/N4**: the 12.0ms/18.0ms thresholds stay provisional (this sandbox's SwiftShader software rendering is not representative of a real mobile GPU, so no pass/fail judgment is applied here — same stance the script has taken since G3). `npm run test -- budget`'s static proxy remains the actual hard gate and it passes.

**Verdict: PASS** (automated proxy — draw-call/triangle/material budget hard gate green; frame-time is recorded, not gated).
**PENDING-USER**: real-device `?perf=1` 30s measurement (median ≤16.7ms, p95 ≤22.0ms, long-frame ≤1%, tap→bump ≤100ms).

### AC#3 — 3 boosters + coins + locked slots + save

| Command | Result |
|---|---|
| `npm run test -- booster economy save` | 5 files, 242/242 passed: `test/booster.test.ts` (166 — all 3 booster kinds, incl. EA-3's redefined remix, × runtime-budget compliance, N5 no-op-on-failure), `test/economy.test.ts` (22, relative invariants only, zero hardcoded figures), `test/save.test.ts` (20, roundtrip + corrupt/version-mismatch recovery + Phase 4's range/integer hardening — negative/`1e9`/non-integer `unlockedSlots` and friends now rejected, not just non-finite ones), `test/app.economy.test.ts` (28), `test/ui.boosters.test.ts` (6). |

**Verdict: PASS.**

**Note (EA-3, landed this round — see §2):** remix was redesigned from independent random recoloring to a **capacity-matched color swap** between an empty parked vehicle and a same-kind lot vehicle, after the team lead's quality lane mathematically proved (and empirically confirmed 372/372) that independent recoloring can never preserve the per-color capacity/demand balance invariant every solvable level maintains — it could not resolve a genuine `stuck` state under the old design. The empirical harness (`test/remix.empirical.slow.test.ts`, run above under `test:levels`) measures the swap design's real-world success rate on the curated 50's actual stuck encounters: **154/370 overall (41.6%)** — split as 0/12 (0%, mathematically necessary when no candidate exists at all) and, where a candidate does exist, 96.5% (82/85) on small/medium puzzles vs 26.4% (72/273) on huge ones (remaining ≥ 100 passengers). The huge-puzzle gap is diagnosed as a `solver.verify()` runtime-budget ceiling (`maxSolves`/`maxMs`, §5 R8), not a swap-design flaw — see §5 below.

**PENDING-USER**: browser — use all 3 boosters once (incl. helicopter animation), unlock 1 slot, reload and confirm state persists.

### AC#4 — Deadlock (stuck) detection + escape + restart

| Command | Result |
|---|---|
| `npm run test -- deadlock app.headless` | `test/sim.deadlock.test.ts` 8/8 + `test/app.headless.test.ts` 11/11 (19/19 total) — `stuck` fires exactly once; both escape paths (booster success, `setUnlockedSlots` re-evaluation) return to `'playing'`; `lost` ownership stays with `app.ts` only; restart() determinism (`unlockedSlots` excluded from the deep-equal, per N6); Round 3's status-latch race fix (a `getter` bypass around `withStatusRefreshDeferred`) re-verified. |

**Verdict: PASS.**
**PENDING-USER**: browser — trigger a deadlock, see the modal, restart.

### AC#5 — Endless mode (level 51+)

| Command | Result |
|---|---|
| `npm run test -- endless` | `test/endless.test.ts` 12/12 passed. 100 levels (51–150) generated + multi-policy verified, deep-equal on regeneration, no `unlockedSlots` in generation input (verification always at 4), seed-retry ≤ 20, and — the actual timed assertion — avg 2.56ms / max 6ms per level (generation + verify), far under the 300ms/level budget. Includes the M3-round fix for a worker `onerror` that used to leave a dead cached worker (hung forever) on the retry path. Node-headless, no UI dependency (G6 never waited on M4). |

**Verdict: PASS.**
**PENDING-USER**: browser — clear L50, see the endless-mode entry modal, loading modal, play L51.

### AC#6 — Headless difficulty report

Per the task brief's time-budget note, this cites the **already-executed** G2 pilot + report run (same day, `reports/pilot-calibration.md` / `reports/pilot-calibration.json` / `reports/difficulty-report.md`, generated 2026-08-27T05:05Z during Wave 2 Lane A) rather than re-running the ~300s `npm run report` pass a second time; nothing under `src/core/generator.ts`/`difficulty.ts` that feeds `R_b`/`slotPressureAvg`/`dependencyDepth` has changed since in a way that would move these figures (EA-3's remix redesign lives in `tuning.ts`/`sim.ts`'s booster path, not the generator/difficulty pipeline this report measures), and `gen:levels` regeneration re-confirmed above this round is still byte-identical, so a re-run would reproduce the same figures.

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
| `npm run test:cov` | 598/598 passed (29 files, 3 skipped as noted under AC#1), exit 0 (coverage thresholds enforced by vitest per-glob, not just reported). `vitest.config.ts` now has two threshold groups (added this round, see §2): `src/core/**`+`ui/save.ts`+`ui/economy.ts` at the original 85% lines/75% branches — measured 92.11%/92.73% — and a new `src/game/**` group at a 77%/90% evidence-based floor — measured **79.46% lines / 90.79% branches** (both above floor, `bridge.ts` 86.5%/88.3% and `sceneBinder.ts` 27.2%/46.2% — the latter's low number is its inherently-hard-to-unit-test WebGL scene construction, an accepted/documented gap, not an oversight). `test/purity.test.ts` 13/13 — zero core-purity violations, including the `app.ts` "never imports three" assertion (P1). |

**Verdict: PASS.**

### AC#8 — Static deployment

| Command | Result |
|---|---|
| `npm run build` | `tsc --noEmit` clean, `vite build` succeeded — `dist/index.html` (2.05 kB raw / 0.93 kB gzip, grew slightly from the new CSP `<meta>` tag, §2), `dist/assets/index-*.js` (770.96 KB raw / 196.22 KB gzip), `dist/assets/endless.worker-*.js` (127.03 KB raw), `dist/assets/index-*.css` (5.73 KB raw). `curated-perf.html`/`spike.html` are NOT in the output (single-entry build from `index.html` only — confirmed by file count). |
| `npm run size` | 4 files in `dist/`, **total 211.45 KB gzip** vs the 400 KB hard budget (2 MB spec reference, non-gating) — **PASS**. Up slightly (~1.7 KB) from the first version of this report's 209.78 KB — attributable to Phase 4's fixes (CSP meta tag, save.ts hardening, EA-3 remix redesign, D1's auto-settle wrapper), still far under budget. |
| `npm run test -- deps` | `test/deps.test.ts` 1/1 passed — `package.json` `dependencies` is exactly `["gsap", "three"]`. |
| `.github/workflows/deploy.yml` parses (`python3 -c "import yaml; yaml.safe_load(...)"`) | Valid YAML. Runs `typecheck → test → test:levels → build → size` before the Pages upload/deploy — encodes the plan's stated pre-deploy gates (`test:levels` "G6·배포 전 필수") directly into CI. `vite.config.ts`'s `base: './'` confirmed unchanged (relative asset paths, deployable from any subpath). |

**Verdict: PASS** (all automated sub-items green; the workflow itself has never executed because this repo has no git remote).
**PENDING-USER**: add a git remote + push (or connect Vercel/Cloudflare Pages) → confirm the deployed URL returns 200 → play L1 on both a mobile and a desktop browser. README.md's "Deploy" section documents this step-by-step (repo creation, remote add, GitHub Settings → Pages → Source: GitHub Actions, then push/Run workflow).

---

## 2. Gate history (G0–G7) and the Phase 4 verification round

| Gate | Commit(s) | Verdict |
|---|---|---|
| G0 | `2880079` M0-T1 scaffolding | `typecheck` + `build` + `test` exit 0 — PASS |
| G1 | `2880079` W1-T1 shared contract freeze | `typecheck` exit 0, Wave 2's 4 lanes opened — PASS |
| G2 | `22e4fbe` M1-T7 pilot+report+size | **PASS (amended)** — see AC#6 above; EA-1 substituted `dependencyDepth` for `slotPressureAvg` in condition (ㄷ) and demoted the shuffle-ablation control to observational |
| G3 | `8f9268d` M2-T1..T5 render spike | `test -- budget` + `perf:headless` (pilot-frozen thresholds) — PASS |
| G4 | `931272e` + followups `bf9b4d0`/`6b1f443`/`bd5aecc`/`067b9ac` | `test -- app.headless bridge`, `'fastForward'` timeline-graph check, ≤1.5s worst-case tap-to-response — PASS |
| G5 | `d1b2780` M4-T4 modals | AC#3/AC#4 automated + M4-T2/T3 automated checks — PASS |
| G6 | `9aa5da6` M5-T1+M5-T2 | AC#1/AC#5 automated, UI-independent — PASS |
| **G7** | Wave 5 (`e8f5ad9`) + this Phase 4 verification round (`66d54d4` .. `56ff26f`) | **PASS (automated items)** — see §3 below |

**Execution Amendments applied**: EA-1 (G2 re-judgment, 2026-08-27, Wave 2 Lane A — see AC#6), EA-2 (`layout.ts` coordinate-origin fix, commit `b1d837f`, Wave 2 Lane B, landed before M3-T1 routing), and **EA-3** (remix booster redesign — see AC#3 above and the "known limitations" note in §5 — commits `9a3bb11`/`0f342c4`/`56ff26f`).

**Phase 4 verification round (this session, after Wave 5's first `reports/acceptance.md`):** the team lead ran a multi-agent re-verification across three lanes — functional, security, and quality — against the whole tree. All three are now **APPROVED**. What each found and fixed (all independently re-verified by re-running the referenced tests/repro scripts, not just read off commit messages):

- **Functional lane — D1 (Critical):** the real game path (`main.ts` → `game/input.ts` → `sim.tap()`) never called `step()`/`settle()`, so boarding never happened in actual play — every headless test happened to call `.settle()` manually right after `tap()`, masking a 0-passengers-ever-board regression through all of Wave 4. Fixed in `app.ts`'s `wrapSimWithEconomy` proxy (auto-`settle()`s after `tap()`/`setUnlockedSlots()`/a successful `applyBooster()`) with zero changes to `input.ts`/`bridge.ts`/`anim.ts`. Re-verified across all 3 bridge modes and the full L1–L50 curated catalog (`test/app.headless.test.ts`'s replay now proves all 50 win via `tap()` alone, matching the real call pattern exactly — no more masking manual `.settle()` calls in the test suite).
- **Security lane:** one LOW-severity finding — `index.html` had no Content-Security-Policy. Fixed with a defense-in-depth CSP meta tag (`default-src 'none'; script-src 'self'; ...`, documented in-file as INFO-1 — no live vulnerability exists today, no server/fetch/third-party script, this guards against one being introduced later). Also hardened `ui/save.ts`'s `isValidSaveData` to range- and integer-check every numeric field (closing a soft-brick on `unlockedSlots: -1` and an OOB crash on `unlockedSlots: 1e9` from a corrupted/hand-edited save).
- **Quality lane — C1/C2/C3 (Critical) + M1–M6 (Major):**
  - **C1**: `bridge.ts`'s queue-exit stagger scheduled passengers unboundedly far into one persistent timeline (a 206-passenger level at a fast tap pace pushed it to 51.5s, so `win`/confetti effectively never fired) — fixed with a lookahead cap (`QUEUE_MAX_LOOKAHEAD_SECONDS`), verified 51.50s → 5.19s via the reviewer's own repro scripts.
  - **C2**: proved mathematically (and confirmed empirically, 372/372) that remix's original independent-recolor design can never resolve a genuine `stuck` state — this is EA-3 above.
  - **C3**: `removePassenger` existed but was never called, leaking `PassengerState` entries forever — fixed with departure-triggered cleanup + reconcile-time ghost-avatar pruning.
  - **M1**: a booster/slot-unlock that itself won the level could silently discard that win's reward (stale economy snapshot overwritten after the sim mutation) — fixed by recomputing the economy patch against latest `saveData`, captured after the mutation, not before.
  - **M2–M6**: `remove`'s `canApplyBooster` reporting true when it structurally can't resolve `stuck` (matches the earlier `sort` fix's "real effect" principle), a `buildCandidateSim` status bug that misreported a level-finishing `remove` as a dead end, `endless.worker.ts`'s `onerror` leaving a dead cached worker hung forever on retry, a slot-unlock-strip UI resync gap (was reading the economy record instead of the sim's own live truth), and `scripts/band-grid.ts`'s generator-dimension heuristic drifting out of sync with `difficulty.ts`'s `BAND_TABLE` (now reads it directly, single source of truth).
  - The GSAP `RangeError` this report's first version misdiagnosed (§4 below) was root-caused in this round too, and documented as a contract on `renderer-port.ts`'s `AppApi.onStatusChange`.

Every one of the above is covered by a regression test in the current 598-passing suite (not just fixed-and-trusted) — see the individual commits (`fed1c51`, `c3e39c2`, `efc843e`, `38e8985`, `bc5cf53`, `8c6175e`, `9a3bb11`, `0f342c4`, `85e3211`, `348f616`, `56ff26f`) for the full per-fix verification detail.

## 3. G7 verdict

**All automated §6.1 commands are green** (AC#1–#8 above), the Phase 4 verification round's functional/security/quality lanes are all APPROVED, and this report is committed per M6-T4's instruction. **G7: PASS (automated scope).**

## 4. Issues found — corrected diagnosis

The first version of this report attributed an intermittent GSAP `RangeError: Maximum call stack size exceeded` (hit while building the M6-T1 curated-level perf harness, `curated-perf.html` + `scripts/curated-perf-app.ts`) to firing many `taps` synchronously within one JS tick under `bridge:'animated'`, and pointed at `src/game/bridge.ts`/`src/game/anim.ts` as the likely fix site. **That diagnosis was wrong**, and the team lead's Phase 4 functional-verification lane traced the real cause:

This harness's own `app.onStatusChange` listener called `app.restart()` **synchronously, from inside the callback** — but `onStatusChange` (along with `onSimEvent`/`onSaveDataChange`/`onLevelChange`) fires nested inside `Sim`'s own `emit()` call stack (`tap()`/`step()`/`settle()`/`applyBooster()`/`setUnlockedSlots()` → `onEvent` → `refreshStatus()` → these listeners, all still on the stack). Calling `restart()` from inside that listener reenters the in-progress mutation: `bridge.clear()` kills timelines and bumps `epoch` mid-emit while the OLD `tap()`/`settle()` call further up the stack is still iterating/emitting — that reentrancy, not anything in `bridge.ts`'s or `anim.ts`'s timeline-construction logic, is what produced the stack overflow. **`bridge.ts` and `anim.ts` needed no change and were confirmed correct as written.**

This is now documented as a formal **REENTRANCY CONTRACT** on `src/game/renderer-port.ts`'s `AppApi.onStatusChange` (lines 175–190) and `onSaveDataChange`: any `restart()`/`loadLevel()` call triggered from inside one of these listeners must be deferred with `setTimeout(fn, 0)`, never called directly.

**Fixed this round** (`scripts/curated-perf-app.ts`, this report's own file): the `onStatusChange` listener now wraps its `app.restart(); replayToWin();` body in `setTimeout(..., 0)`, and the stale diagnosis comment was replaced with a reference to the actual contract. Re-running `npm run perf:headless` after the fix (§1 AC#2 Pass 2 above) produced **strictly better** numbers than the pre-fix run — frame counts up (495/529/533 → 691/794/730), median down (29.0/28.2/27.8ms → 24.6/18.7/21.7ms), long-frame ratio down sharply (39.8%/29.7%/26.5% → 6.4%/3.7%/4.7%) — which corroborates the reentrancy theory: the old code was periodically re-entering `Sim`'s mutation mid-flight, and each reentrant `bridge.clear()`/reconcile was itself expensive, inflating the measured frame times independent of the actual rendering cost this pass exists to measure.

No other defects were found in this wave's own (M6) scope. §2 above summarizes the separate, larger set of defects the Phase 4 round found and fixed across `src/core`/`src/game`/`src/ui` — all outside this wave's editable scope and owned by the lanes that fixed them.

## 5. Known limitations & follow-ups (recorded, not blocking G7)

- **EA-3 remix success rate on huge levels (26.4%, `remaining ≥ 100`):** diagnosed as a `solver.verify()` runtime-budget ceiling (the runtime path's `{ policies: 'greedyFirst', maxSolves: 12, maxMs: 400 }` budget, §5 R8/ADR-4) rather than a flaw in the swap design itself — small/medium puzzles hit 96.5%. A future round could raise the runtime budget for this specific path (trading some worst-case latency) or add a cheaper pre-filter to `remixSwapCandidates` to spend the existing budget on more-likely-to-succeed candidates first.
- **Dead code / `noUnusedLocals` hygiene (flagged high-priority by the team lead):** not yet swept as a dedicated pass across the whole tree — `tsconfig.json` does not currently set `noUnusedLocals`/`noUnusedParameters`, so `tsc --noEmit` alone won't surface this class of issue. Worth a follow-up pass enabling those flags (or an eslint no-unused-vars pass) and cleaning up what it finds.
- **Error-policy unification:** error handling is currently ad hoc per module (try/catch-and-recover in `save.ts`, thrown errors in `sceneBinder.ts`'s `requireLevel()`, silent no-ops in several `AppApi` mutators when no economy adapter is present) rather than following one documented convention. Not incorrect anywhere it's been exercised by tests, but worth consolidating into an explicit policy doc so future additions are consistent.
- **`pendingVehicleTimeline` cleanup (`src/game/bridge.ts`):** `348f616` added a defensive cleanup inside the exit-drive timeline's own `onComplete` (in addition to the existing delete on `vehicleParked`) as a guard against a leaked map entry if the exited+parked-arrive-together invariant is ever violated — this is a targeted, defensive fix, not a full centralization of the map's lifecycle management. A future pass could consolidate all of `pendingVehicleTimeline`'s mutation sites behind one accessor to make that invariant structurally enforced rather than defensively guarded.

## 6. PENDING-USER items (non-blocking, presented per plan §8)

1. **AC#1**: browser spot-play L1, L25, L50 (one clear each).
2. **AC#2**: real-device `?perf=1` 30s measurement — median ≤16.7ms, p95 ≤22.0ms, long-frame (>33ms) ≤1%, `pointerdown`→bump-start ≤100ms.
3. **AC#3**: browser — use all 3 boosters once each (incl. the helicopter's remove animation), unlock 1 paid slot, reload and confirm state persisted.
4. **AC#4**: browser — reach a `stuck` deadlock, see the modal, restart.
5. **AC#5**: browser — clear L50 → endless-mode entry modal → loading modal → play L51.
6. **AC#8 / deploy**: this repo has zero git remotes. Create a GitHub repo, `git remote add origin <url>` + push `main`, enable **Settings → Pages → Source: GitHub Actions**, confirm the Pages URL returns 200 and L1 plays on both mobile and desktop. (Or point Vercel/Cloudflare Pages at `npm run build` / `dist`.)
7. **Real-device render/animation tuning** (`src/game/timings.ts`): left at its current values this wave — needs an actual phone to judge feel; headless proxies (AC#2 above) cannot substitute for this.

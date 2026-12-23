# Phase 5 Engineering Report — Hardening & `schemaVersion 1` Freeze

## 1. Verdict

**v1 Theory & Automated Proof Status: READY for Owner Windows/Vega Acceptance.**

All automated hardening checks (84/84 tests across all 4 packages, CLI -> serve/GUI API -> CLI round trip, concurrency & conflict tests, 50-write Live Reload burst, resource-logic stability, 2,000-block instancing logic, golden `schemaVersion 1` fixture, and all 4 demo scripts) pass cleanly with `packages/core` untouched since Phase 1. No automated blockers remain; only physical Windows/Vega visual & GPU-memory verification and native Windows NTFS file-lock observation remain for the project owner.

## 2. Parallel Subagent Execution & Integration

Three parallel subagents audited the codebase read-only and designed the Phase 5 hardening suites; the main agent reviewed every finding, applied minimal surgical fixes, integrated all tests and docs, and executed end-to-end verification:

1. **Subagent 1 (`Round-Trip & Concurrency Auditor`):** Audited `serve.ts`, `io.ts`, `queue.ts`, `history.ts`, and `main.ts`; uncovered 3 real concurrency/ordering bugs and designed `packages/cli/tests/phase5-hardening.test.ts`.
2. **Subagent 2 (`Renderer & UI Resource Auditor`):** Audited `packages/renderer-three` and `packages/ui`; uncovered stale selection/keyframe bugs, banner-overwrite race, unsafe `innerHTML`, and missing input/pointer handlers; designed `packages/renderer-three/tests/phase5-resources.test.ts` and UI regression tests.
3. **Subagent 3 (`Schema Freeze & Docs Architect`):** Verified exact `packages/core` validation/compatibility behavior and architectural boundaries across all 4 packages; authored `docs/SCHEMA-V1.md`, `fixtures/golden-v1.scene.json`, and `packages/cli/tests/schema-v1-freeze.test.ts`.

## 3. Real Bugs Found & Fixed (With Regression Tests)

| # | Severity | Location | Root Cause | Minimal Fix Applied | Regression Test |
| --- | --- | --- | --- | --- | --- |
| 1 | High | `packages/ui/src/editor/queue.ts` | Queued ops after a `409` or external WS update read the newly updated `currentRevision` and silently overwrote the external edit. | Added monotonic `syncEpoch` captured at `enqueueOp`/`undo`/`redo`; mismatched epochs abort cleanly with `409` conflict outcome without sending a POST or resurrecting invalidated history. | `packages/ui/tests/editor.test.ts` (`cancels queued ops...`) |
| 2 | High | `packages/cli/src/serve.ts`, `packages/ui/src/editor/queue.ts`, `packages/ui/src/main.ts` | `serve.ts` broadcasts WS `source: "api"` before HTTP `200` resolves; if WS arrives first, `ownRevisions.has(rev)` was false and falsely wiped local Undo/Redo history. | Added optional `clientId` on `POST /api/ops` echoed in WS `source: "api"` broadcasts; `syncFromServer` recognizes own edits via `ownRevisions` OR matching `clientId`. | `packages/ui/tests/editor.test.ts` (`preserves undo stack via clientId...`) & `phase5-hardening.test.ts` |
| 3 | High | `packages/cli/src/serve.ts` | `processExternalFileChange()` was not serialized through `writeQueue`, and `lastWrittenRevision` tracked only one revision, risking a race under rapid API writes. | Serialized external reload callbacks through `writeQueue` and replaced single `lastWrittenRevision` with a bounded `recentWrittenRevisions` `Set<string>` (max 32). | `packages/cli/tests/phase5-hardening.test.ts` |
| 4 | High | `packages/ui/src/editor/selection.ts`, `packages/ui/src/main.ts` | Deleting or replacing a selected block via Live Reload / Undo / Redo left `selectedBoxMesh` floating around a nonexistent block and stale Inspector data. | Added pure `reconcileSelection()` and `reconcileSelectedKeyframe()` and invoked them before rendering/selection updates. | `packages/ui/tests/editor.test.ts` (`reconciles block selection...`) |
| 5 | Medium | `packages/ui/src/main.ts` | `onStateChange` unconditionally overwrote the red `"Revision Conflict (409)"` error banner with a yellow `"External Update / History Reset"` warning banner. | Guarded the warning banner with `!activeBanners.has("conflict")`. | Verified via code audit + UI build |
| 6 | Medium | `packages/ui/src/main.ts` | `onMoveKeyframe` updated `selectedKeyframe` optimistically before server confirmation, and `refreshTimelineAndInspector` reconciled `selectedKeyframe` *after* `timelineView.render()`. | Moved keyframe reconciliation before `timelineView.render()`; update `selectedKeyframe` on drag only when `enqueueOp` resolves `ok: true`. | `packages/ui/tests/editor.test.ts` |
| 7 | Low | `packages/ui/src/main.ts` | `blockSel.blockId` was interpolated via `innerHTML`; Camera FOV number input lacked `Enter` key commit; canvas lacked `pointercancel` cleanup. | Switched to safe DOM `textContent`, added `Enter` handler on `fovNum`, added `pointercancel` listener clearing `pointerDownPos`. | Verified via typecheck & build |

- **`packages/core` untouched:** Zero files modified in `packages/core`; all 37 Phase 1 tests pass verbatim.

## 4. Hardening Proof Summary

### 4.1 CLI -> Serve/GUI API -> CLI Round Trip
- Verified in `packages/cli/tests/phase5-hardening.test.ts` and `scripts/demo-phase5.mjs`.
- Creates a multi-block, multi-track scene via `mc-anim` CLI, starts `mc-anim serve --port 0`, executes block place/remove, `kf.set`, atomic `batch` keyframe move (`20 -> 40`), `kf.remove`, `camera.setDefault`, and Undo/Redo inverse sequence over `POST /api/ops`.
- Closes `serve`, validates via `mc-anim validate --json`, evaluates frames `[0, 15, 30, 40, 60, 120]` via `mc-anim eval --json`, and asserts exact parity with `core.evaluateScene` (accounting for IEEE 754 `-0 -> 0` JSON serialization).
- Verifies deterministic palette insertion order, track order, and strictly ascending keyframe order, and confirms reopening `serve` on the same file returns the exact same `revision` and `scene`.

### 4.2 Conflicts, Concurrency & Recovery
- Stale `baseRevision` after external CLI edit -> `409`, zero disk write, latest `{ revision, scene }` returned.
- Two concurrent `POST /api/ops` from the same `baseRevision` -> serialized by `writeQueue`, yielding exactly one `200` and one `409`, with valid scene JSON on disk matching the winning revision.
- Invalid op (`400`), oversized body > 1 MiB (`413`), and path traversal (`/%2e%2e/secret.txt`, `/../secret.txt`, `/%5c../secret.txt` -> `403`/`404`) -> rejected with zero disk write.
- Corrupted JSON on disk -> server stays alive, retains last valid scene on `GET /api/scene`, broadcasts WS `error`, and automatically broadcasts recovery `scene` once valid JSON is restored.
- **Linux vs. Windows atomic-write note:** POSIX `rename(2)` on Linux atomically replaces open files without failing, so Windows `EPERM`/`EBUSY`/`EACCES` retry loops in `io.ts` and `serve.ts` are not naturally triggered on Linux without synthetic fault injection.

### 4.3 50 Live Reloads & Resource-Logic Stability
- **50 consecutive external atomic writes (`phase5-hardening.test.ts`):** Debounce (`80ms`) coalesced the burst to `1/50` WS broadcast and converged to the exact final revision (`50` blocks) in **82ms** after the last write. (`demo-phase5.mjs` observed ~**90ms** convergence via HTTP polling.)
- **50 repeated Three.js scene rebuilds (`phase5-resources.test.ts` — Node.js resource-logic test, NOT GPU-memory proof):** Verified that across 50 rebuilds only `1` `InstancedMesh` exists in the scene graph at any time, `disposedGeometries === createdGeometries` and `disposedMaterials === createdMaterials` upon empty rebuild/disposal, highlight/ghost objects are reused rather than recreated, `dispose()` clears all scene children idempotently, and `instanceId -> blockPos` picking remains exact after external deletions.
- **Headless browser WebGL check:** Not captured in this Linux sandbox container because headless Chromium times out on `dbus` initialization (`Failed to connect to the bus`). No GPU memory numbers or screenshots are fabricated.

### 4.4 2,000-Block Logic Benchmark (Test-Environment CPU Timing Only)
- `packages/renderer-three/tests/phase5-resources.test.ts`: 2,000 blocks (`20 x 5 x 20`) built into `1` `THREE.InstancedMesh` (single draw-call design), picking verified at indices `0`, `1000`, and `1999`. Measured headless Three.js `InstancedMesh` logic build: **14.07 ms** (pure `buildBlockInstanceData` in `demo-phase5.mjs`: **1.80 ms**). These are Node.js CPU logic timings only, NOT Vega WebGL FPS.

### 4.5 `schemaVersion 1` Freeze & Architectural Boundaries
- Frozen specification documented in `docs/SCHEMA-V1.md` matching exact runtime behavior of `packages/core`.
- Compatibility behavior verified in `packages/cli/tests/schema-v1-freeze.test.ts` against `fixtures/golden-v1.scene.json`:
  - Unsupported/missing `schemaVersion` -> `{ path: "schemaVersion", message: "must be 1" }`.
  - Missing required fields -> field-level validation failures.
  - Extra/unknown fields -> accepted by `validateScene()`, stripped by `cloneScene()` during `applyOp()`.
- Boundaries re-verified: `packages/core` has zero runtime dependencies and zero `fs`/`DOM`/`three`; `packages/renderer-three` is stateless (`core` + `three` only); `packages/ui` has zero `fs`/local-truth writes; `serve` binds `127.0.0.1` by default with no wildcard CORS.

## 5. Verification Command Log

Environment: Linux sandbox, Node.js `v18.20.4`, npm `9.2.0`.

| Command | Result | Measured Details |
| --- | --- | --- |
| `npm ci --no-audit --no-fund` | **PASS** | Clean lockfile install (`61` packages in `2s`) |
| `npm run typecheck` | **PASS** | All 4 workspaces strict `tsc --noEmit` |
| `npm run build` | **PASS** | `core`, `renderer-three`, `ui` (`index.js` 568.63 kB / 146.25 kB gzip), `cli` |
| `npm run test` | **PASS (84/84)** | `core`: 37/37, `renderer-three`: 12/12, `cli`: 23/23 (Live Reload **83ms**, 50-write burst **82ms**), `ui`: 12/12 |
| `npm run demo` | **PASS** | CLI determinism verified (`sha256=996dca6ac166...`) |
| `node scripts/demo-serve.mjs --smoke` | **PASS** | `wsHello: true`, `uiServed: true`, `cleanExitCode: 0` |
| `npm run demo:phase4` | **PASS (9/9)** | Full GUI API workflow + `409` + Undo/Redo + CLI parity |
| `npm run demo:phase5` | **PASS (4/4)** | Golden fixture, round trip, 50 writes (~90ms), 2,000-block logic (1.80ms CPU) |

## 6. Remaining Owner Checks on Windows / Ryzen 5 3400G (Vega)

1. Run the **Manual Acceptance Checklist (Windows)** in `README.md` (block editing, orbit-vs-click, Steve/timeline drag, selection reconciliation on external CLI removal, invalid JSON recovery).
2. Run the **2,000-Block Vega Benchmark Procedure** in `README.md` and record real `FPS`, `Draw calls`, and `Geometries` before and after 50 external Live Reload writes on Vega hardware.
3. Observe Windows NTFS atomic-write behavior under concurrent editor/CLI activity (to exercise native `EPERM`/`EBUSY` retry paths not naturally triggered on Linux).

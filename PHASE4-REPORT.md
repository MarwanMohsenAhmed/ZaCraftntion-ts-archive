# Phase 4 Engineering Report — Interactive GUI Editing

## 1. Scope & Architectural Compliance

Phase 4 adds interactive browser editing (block placement/removal, Steve & Camera inspector, lightweight keyframe timeline, serialized operation queue, inverse-op Undo/Redo, and `409 Conflict` safety) strictly on top of the Phase 1–3 CLI/Core-first architecture.

- **`packages/core` untouched:** Zero edits to `packages/core`; all 37 Phase 1 tests continue to pass unchanged.
- **Server-authoritative mutations:** Every GUI edit is dispatched through `POST /api/ops` with `{ baseRevision, op }`. The server validates and applies the operation via `core.applyOp` and performs a single atomic write to disk. The UI never mutates `Scene` locally as source of truth and never writes `scene.json` directly.
- **Strictly Phase 4 scope:** No export, no Blender integration, no Minecraft world import, no textures/skins, no IK, no multi-character rigs, no publishing/GitHub, and no Phase 5 work.
- **English-only codebase & docs:** All identifiers, strings, comments, UI labels, `README.md`, and this report are written in English.

## 2. Parallel Subagent Execution & Integration

Three parallel subagents were dispatched to implement the Phase 4 modules, and the main agent integrated all contracts, resolved type/API mismatches, wrote the unified test suite and demo script, and ran full end-to-end verification:

1. **Subagent 1 (`Renderer Picking & Highlight Engineer`):** Implemented `packages/renderer-three/src/picking.ts`, extended `blocks.ts` with deterministic `entries: BlockInstanceEntry[]`, tagged Steve meshes in `steve.ts` with `userData.partId` + emissive selection highlighting, and extended `renderer.ts` with zero-allocation raycasting (`pickAtClientPoint`, `pickGroundPlane`), hover face/box indicators, Place-mode ghost preview, and wireframe selection highlight — all pre-allocated and explicitly disposed in `dispose()`.
2. **Subagent 2 (`Editor State & Undo/Redo Engineer`):** Implemented pure non-DOM modules under `packages/ui/src/editor/`: `validation.ts`, `inverse.ts`, `history.ts`, and `queue.ts` (serialized single-queue HTTP client, `ownRevisions` tracking, `409 Conflict` handling, and capped 100-entry `UndoRedoStack` with peek/commit separation).
3. **Subagent 3 (`Timeline, Tests & Demo Engineer`):** Designed `timelineModel.ts`, `timelineView.ts`, and initial test/demo blueprints. During main-agent integration, `packages/ui/tests/editor.test.ts` and `scripts/demo-phase4.mjs` were aligned directly against the canonical `@minecraft-animation-engine/core` (`applyOp`, `scene.world.storage.blocks`, `EvaluatedPart.localRotationDeg`) and `packages/ui/src/editor/*` exports.

## 3. Key UX & Technical Decisions

- **Deterministic `InstancedMesh` Picking without per-block Meshes:** `buildBlockInstanceData(scene)` emits parallel `matrices`, `colors`, and `entries` arrays in a single pass. Raycasting against the single `THREE.InstancedMesh` maps `hit.instanceId -> entries[instanceId]` in O(1), snaps the face normal via `snapFaceNormal`, and computes `adjacentPos = blockPos + faceNormal` for placement.
- **Orbit vs. Click Disambiguation:** Pointer-down coordinates are captured on the canvas; edits only fire on pointer-up if Euclidean travel is `<= 5px` (`isClickWithinThreshold`), preventing accidental block edits during camera orbiting.
- **Quick Remove without Breaking OrbitControls:** `Alt+Click` removes a clicked block in any tool mode without hijacking right-click pan/context behavior.
- **Inspector Commit Discipline & Mode Clarity:** Sliders (`-180..180` for rotation) and numeric inputs (which allow finite out-of-range values) commit on `change`/`Enter` rather than on every input tick, avoiding `POST /api/ops` flooding. The inspector explicitly distinguishes **Base Default** edits (`camera.setDefault`) from **Keyframe @ frame N** edits (`kf.set` / `kf.remove`) and exposes canonical `TrackTargetPath` labels.
- **Atomic Keyframe Move:** Dragging a keyframe diamond horizontally builds an atomic `batch` (`kf.remove` at `fromFrame` + `kf.set` at `toFrame` via `buildMoveKeyframeOp`). Dropping onto an already-occupied frame or out-of-range frame is rejected locally with a clear banner message and zero network write.
- **Undo/Redo & Live Reload Interaction:**
  - `EditorOperationClient` executes one `POST /api/ops` at a time via a promise chain (`pendingCount` drives the UI badge).
  - Own successful revisions are recorded in `ownRevisions`. When the WebSocket echoes that revision (`source === "api"`), the undo/redo stack is preserved.
  - Genuine external revisions (`source === "external"`, e.g. CLI edits) or `409 Conflict` responses update the UI to the server's latest `{ revision, scene }`, invalidate/clear the undo/redo stacks with an explicit reason banner, and never auto-retry or silently overwrite external changes.
  - Undo/Redo uses peek-before-POST and commits the stack transition only on HTTP `200`, so a failed or conflicted Undo never corrupts local history state.

## 4. Local Verification Results (Measured in Sandbox)

All verification commands were executed end-to-end after final integration:

| Command | Result | Details |
| --- | --- | --- |
| `npm run typecheck` | **PASS** | All 4 workspaces (`core`, `renderer-three`, `cli`, `ui`) strict `tsc --noEmit` |
| `npm run build` | **PASS** | `core` + `renderer-three` + `ui` (Vite prod bundle: `index.html` 7.90 kB, CSS 11.80 kB, JS 566.55 kB / 145.83 kB gzip) + `cli` |
| `npm run test` | **PASS (70/70)** | `core`: 37/37, `renderer-three`: 9/9, `cli`: 15/15 (Live Reload latency measured **82ms** with 80ms debounce), `ui`: 9/9 |
| `node scripts/demo-phase4.mjs` | **PASS (9/9 steps)** | Live `mc-anim serve --port 0`: block place/remove, keyframe create + atomic move (`f10 -> f20`), `409` stale revision check (verified zero disk write), camera default edit, undo/redo inverse sequence, same-origin UI check, CLI `validate` + `eval --frame 20` parity |
| `node scripts/demo-serve.mjs --smoke` | **PASS** | `wsHello: true`, `uiServed: true`, `cleanExitCode: 0` |
| `npm run demo` | **PASS** | CLI end-to-end determinism SHA-256 verified |

## 5. Limitations & Remaining Owner Verification (Windows / Ryzen 5 3400G Vega)

- **Headless Browser Screenshot Not Captured:** As observed in Phase 3, headless Chromium in this Linux container times out on `dbus` initialization (`Failed to connect to the bus`). No fabricated screenshots or simulated FPS numbers are claimed.
- **Owner Local Visual & Vega GPU Checks Still Needed:**
  1. Run `npm run build && npm run demo:serve` and `node packages/cli/dist/bin.js serve demo-serve.scene.json` on Windows.
  2. Walk through the **5-Second Manual Acceptance Checklist** in `README.md` (place/undo block, orbit without accidental edit, click Steve limb & drag timeline keyframe, external CLI Live Reload invalidating undo).
  3. Confirm on the 2,000-block benchmark scene that `FPS` remains smooth on integrated Vega graphics and HUD `Geometries` stays constant across repeated block edits and Live Reloads.

# Phase 3 Engineering Report (`serve` + `packages/renderer-three` + `packages/ui` + Live Reload)

## 1. Scope & Strict Boundaries

Phase 3 delivers the local Live Reload server, stateless Three.js viewport adapter, and read-only browser UI:

- **`mc-anim serve <file> [--port <n>] [--host <host>] [--json]`** (`packages/cli/src/serve.ts` + CLI wiring).
- **`@minecraft-animation-engine/renderer-three`** (`packages/renderer-three`): stateless Three.js adapter depending only on `@minecraft-animation-engine/core` and `three`.
- **`@minecraft-animation-engine/ui`** (`packages/ui`): Vite + Vanilla TypeScript read-only viewport served directly from the same origin by `mc-anim serve`.
- **No Phase 4 / v1.1 scope creep:** zero mouse block editing, zero editable keyframe timeline, zero Undo/Redo, zero video export, and zero GitHub/npm publishing.
- **`packages/core` untouched:** zero changes were required in `packages/core`; it remains zero-runtime-dependency and pure TypeScript.

## 2. Subagent Execution & Integration Audit

Three parallel subagents were dispatched and executed in this session:

1. **Subagent 1 (Serve Server & Live Reload Engineer):** Authored `packages/cli/src/serve.ts` (HTTP `/api/health`, `/api/scene`, `/api/ops`, `/ws` WebSocket, parent-directory `fs.watch` with 80ms debounce, self-write suppression, path traversal guard, and clean shutdown).
2. **Subagent 2 (Three.js Renderer Architect):** Authored `packages/renderer-three/src/{blocks,steve,renderer,index}.ts` and non-WebGL unit tests.
3. **Subagent 3 (UI, Serve Tests & Demo Engineer):** Authored `packages/ui/{vite.config.ts,index.html,src/style.css,src/main.ts}`, `packages/cli/tests/serve.test.ts`, and `scripts/demo-serve.mjs`.

**Critical Main-Agent Integration Fixes Caught Before Verification:**
- **`validateScene` contract alignment (`packages/cli/src/serve.ts`):** Subagent 1 assumed `{ ok, scene }` return shape; reconciled to real `@minecraft-animation-engine/core` return shape `{ valid: boolean; issues: ValidationIssue[] }` and normalized error broadcast `details` to `string[]`.
- **Sparse palette block extraction (`packages/renderer-three/src/blocks.ts`):** Subagent 2 assumed `scene.blocks`; reconciled to real core schema `scene.world.palette` + `scene.world.storage.blocks` (`[x, y, z, paletteIndex]`), skipping `paletteIndex === 0` (`minecraft:air`).
- **Steve rig box dimensions (`packages/renderer-three/src/steve.ts`):** Subagent 2 used unit `BoxGeometry(1, 1, 1)` assuming scale was in `meshWorldMatrix`. In `packages/core`, `meshWorldMatrix` is a pure rigid transform (rotation + translation, no scale). Fixed `createSteveGroup()` to build each of the 6 meshes directly from canonical `STEVE_V1_PARTS` dimensions (`torso`, `head`, `leftArm`, `rightArm`, `leftLeg`, `rightLeg`) and verified parity in `renderer.test.ts`.
- **Canonical track target paths (`scripts/demo-serve.mjs`):** Fixed `rig.*` track paths to canonical `steve.*` paths (`steve.root.pos`, `steve.rightArm.rot`, `steve.leftLeg.rot`, `steve.rightLeg.rot`, `steve.head.rot`) caught immediately by `demo-serve.mjs --smoke`.
- **Pre-build typecheck (`tsconfig.typecheck.json`):** Added `tsconfig.typecheck.json` to `packages/renderer-three` and `packages/ui` so `npm ci && npm run typecheck` passes cleanly before `npm run build`.

## 3. Architecture Highlights

### `mc-anim serve` (`packages/cli/src/serve.ts`)
- Validates `<file>` via `readSceneFile()` before opening any socket; missing or invalid files exit non-zero with a clear `CliError`.
- Defaults to `127.0.0.1:4173`; supports `--port 0` for OS-assigned ephemeral ports and prints the actual bound URL immediately.
- No wide CORS headers (same-origin by default); strict path traversal rejection (`..`, `%2e%2e`, `\`, null bytes, and `path.relative` root containment check).
- `POST /api/ops`: 1 MiB body size cap (`413`), serialized write queue, optimistic concurrency via `baseRevision` (`409` Conflict returning latest `{ revision, scene }` without writing), `applyOp` validation (`400` without writing), atomic disk write (`writeSceneFileAtomic`), self-write suppression (`lastWrittenRevision` recorded prior to disk write), and WebSocket broadcast (`source: "api"`).
- External file watcher: watches `dirname(resolvedFile)` (resilient across atomic `rename` on Windows and Linux) with 80ms debounce, transient read retries, non-fatal `error` broadcasts on corrupted JSON/schema while retaining `lastValidScene`, and `hasExternalError` tracking so restoring identical previous valid bytes still broadcasts a recovery `scene` event.

### `packages/renderer-three` (Tuned for Ryzen 5 3400G / Vega iGPU)
- Default `maxPixelRatio: 1.5`, `renderer.shadowMap.enabled = false`, single `THREE.InstancedMesh` for all world blocks with deterministic sRGB colors (known `minecraft:*` map + FNV-1a HSL fallback).
- Integer block `(x, y, z)` centered at `(x + 0.5, y + 0.5, z + 0.5)` so `y = -1` floor blocks have their top face flush at `y = 0` beneath Steve's feet.
- Steve 6-box rig and Scene Camera driven strictly by `evaluateScene(scene, frame)` matrices (`matrixAutoUpdate = false`). Lightweight camera frustum indicator shown only in Editor mode.
- Live Reload disposes the previous `InstancedMesh` geometry & material cleanly without recreating `WebGLRenderer`.
- Degenerate crossing camera frames emit a non-fatal `onWarning` callback while retaining the last valid rendered state.

### `packages/ui` (Read-Only Viewport)
- Compact dark viewport-first layout: top bar (filename, connection status pill, short revision, Live Reload flash indicator), top-left performance HUD (`FPS`, `Blocks`, `Draw calls`, `Geometries`), dismissible non-fatal error/disconnect/warning banner, bottom playback bar (Play/Pause, frame scrubber, frame/seconds readout, Editor/Scene camera toggle), WebSocket auto-reconnect with capped backoff (500ms–3000ms), and Vite dev proxy for `/api` and `/ws`.

## 4. Verification Results (Executed Live)

Environment: Linux sandbox, Node `v18.20.4`, npm `9.2.0`.

| Check | Command | Result |
| --- | --- | --- |
| Clean install | `npm install --no-audit --no-fund` | PASS (`added 61 packages in 4s`) |
| Pre-build typecheck (all 4 packages) | `npm run typecheck` | PASS (0 errors) |
| Full monorepo build (tsc + Vite) | `npm run build` | PASS (UI bundle built in `2.67s`) |
| `packages/core` tests | `npm --workspace=@minecraft-animation-engine/core run test` | PASS (`37/37` passed) |
| `packages/renderer-three` tests | `npm --workspace=@minecraft-animation-engine/renderer-three run test` | PASS (`5/5` passed, including 2,000-block instancing & Steve rig parity) |
| `packages/cli` tests | `npm --workspace=@minecraft-animation-engine/cli run test` | PASS (`15/15` passed: `10` CLI + `5` Serve/Live Reload) |
| **Total automated tests** | `npm run test` | **PASS (`57/57`)** |
| **Measured Live Reload latency** | `packages/cli/tests/serve.test.ts` | **`83ms`** (80ms debounce; target `< 300ms`) |
| Phase 3 serve smoke test | `node scripts/demo-serve.mjs --smoke` | PASS (`blocks: 87`, `tracks: 6`, `/api/health`, `/api/scene`, `/`, `/ws` hello, `cleanExitCode: 0`) |
| Phase 2 CLI demo regression | `npm run demo` | PASS (determinism SHA-256 verified) |

## 5. Honest Limitations & What Must Be Verified Locally on Windows (Vega iGPU)

- **Headless WebGL screenshot unavailable in sandbox:** `/usr/bin/chromium` is present in the container, but headless Chromium timed out waiting on container `dbus`/GPU initialization, so no screenshot was captured or included.
- **Items for local Windows (Ryzen 5 3400G / Vega) verification:**
  1. Visual inspection of Steve rig proportions/facing (`+Z`), block alignment (`y = -1` floor flush at `y = 0`), and Scene Camera frustum indicator in Chrome/Edge.
  2. Real Vega iGPU FPS and draw-call count on the 2,000-block benchmark scene, plus confirming `Geometries` count stays constant across repeated Live Reloads.
  3. Windows `fs.watch` + atomic rename Live Reload behavior when running `mc-anim` CLI commands in a second PowerShell/CMD terminal.

<p align="center">
  <img src="assets/zacraftntion-logo.jpg" alt="ZaCraftntion Logo" width="760" />
</p>

# ZaCraftntion

A standalone, data-driven Minecraft-style 3D animation engine built from scratch around a CLI/Core-first architecture.

## Status: v1 Complete & Frozen (Phase 5 Hardening + `schemaVersion 1` Freeze)

- **Phase 1 (`packages/core`):** Zero-runtime-dependency strict TypeScript ESM core library (Schema v1, Steve v1 FK rig, strict validator, pure immutable `applyOp`, easing, column-major 4x4 matrix & Look-At camera math, and deterministic `evaluateScene`). **Untouched since Phase 1.**
- **Phase 2 (`packages/cli`):** Strict CLI (`mc-anim`) with atomic file writes, full `--json` support, and real-subprocess integration tests.
- **Phase 3 (`serve` + `packages/renderer-three` + `packages/ui`):** Local HTTP/WebSocket server (`mc-anim serve`, `127.0.0.1` default, no wildcard CORS), thin stateless Three.js instanced renderer tuned for integrated Vega GPUs (default `devicePixelRatio` cap `1.5`, no shadow maps, single `InstancedMesh`, explicit GPU disposal), and browser viewport with Live Reload.
- **Phase 4 (`Interactive GUI Editing`):** Browser editor layered strictly on `POST /api/ops` + `baseRevision`: Select/Place/Remove block tools, palette + validated custom `namespace:id`, hover face highlight & Place ghost preview, deterministic `InstancedMesh` picking, Steve & Camera inspector (Base Default vs Keyframe mode), lightweight keyframe timeline with atomic drag-to-move, serialized operation queue, inverse-op Undo/Redo, and `409 Conflict` safety.
- **Phase 5 (`Hardening + schemaVersion 1 Freeze`):** Frozen `docs/SCHEMA-V1.md` + `fixtures/golden-v1.scene.json`, CLI -> serve/GUI API -> CLI round-trip verification, concurrency/conflict/recovery tests, 50-write Live Reload coalescing & resource-logic tests, 2,000-block instancing logic check, and regression fixes (`syncEpoch` stale-queue cancellation, `clientId` WS/HTTP ordering, `recentWrittenRevisions` watcher set, selection & keyframe reconciliation after reload).

### v1 Scope Boundaries & Deferred to v1.1+

- **Included in v1:** Deterministic core schema & evaluator, CLI authoring & validation, local single-origin Live Reload server, interactive browser block/rig/camera/timeline editing, Undo/Redo, and conflict safety.
- **Deferred to v1.1+ (Not Implemented in v1):** Video/PNG sequence export, Blender export/integration, Minecraft world/schematic import, textures/skins/resource packs, inverse kinematics (IK), multi-character rigs, Rust rewrite, and package/GitHub publishing.

## Workspace Layout

- `packages/core`: Pure TypeScript core engine (zero runtime dependencies, no `fs`/`DOM`/`three`).
- `packages/cli`: `mc-anim` CLI + `serve` HTTP/WebSocket Live Reload server (`ws` runtime dependency).
- `packages/renderer-three`: Thin stateless Three.js adapter (`three` + `@minecraft-animation-engine/core` only).
- `packages/ui`: Interactive Vite + Vanilla TypeScript browser editor served directly by `mc-anim serve`.
- `docs/V1-SPEC.md`: Locked v1 specification and phased roadmap.
- `docs/SCHEMA-V1.md`: Frozen `schemaVersion 1` specification and compatibility rules.
- `fixtures/golden-v1.scene.json`: Deterministic golden scene fixture for v1 regression & parity checks.
- `scripts/demo-cli.mjs`, `scripts/demo-serve.mjs`, `scripts/demo-phase4.mjs`, `scripts/demo-phase5.mjs`: Automated verification & demo scripts.
- `PHASE1-REPORT.md` through `PHASE5-REPORT.md`: Detailed phase engineering reports.

## Requirements

- Node.js 18+
- npm 9+

## Quick Verification

```bash
npm ci
npm run typecheck
npm run build
npm run test
npm run demo
node scripts/demo-serve.mjs --smoke
npm run demo:phase4
npm run demo:phase5
```

## Running the Interactive Editor Locally

### Single-Origin Production Mode (Recommended)

```bash
# 1. Build all packages (including packages/ui/dist)
npm run build

# 2. Generate the demo scene
npm run demo:serve

# 3. Terminal 1: Start the local server & editor (default http://127.0.0.1:4173)
node packages/cli/dist/bin.js serve demo-serve.scene.json
```

Open `http://127.0.0.1:4173` in your browser. In **Terminal 2**, test external CLI Live Reload:

```bash
node packages/cli/dist/bin.js block set demo-serve.scene.json 0 0 2 minecraft:emerald_block
node packages/cli/dist/bin.js kf set demo-serve.scene.json steve.head.rot --frame 24 --value 0,35,0 --easing easeInOut
```

### Vite Dev Server with Proxy

Run `mc-anim serve demo-serve.scene.json` on port `4173`, then run `npm run dev:ui` and open `http://127.0.0.1:5173`.

## Keyboard Shortcuts & Mouse Controls

| Input | Action |
| --- | --- |
| `1` / `2` / `3` | Switch between **Select** / **Place** / **Remove** tools |
| `Alt + Click` | Quick-remove clicked block in any tool mode (preserves right-click orbit/pan) |
| Left-drag / Right-drag / Scroll | Orbit / Pan / Zoom viewport (drags > `5px` never trigger accidental edits) |
| `Space` | Play / Pause timeline playback |
| `Ctrl+Z` / `Cmd+Z` | Undo last GUI edit (via inverse `POST /api/ops`) |
| `Ctrl+Shift+Z` / `Cmd+Shift+Z` / `Ctrl+Y` | Redo undone GUI edit (via forward `POST /api/ops`) |
| `Delete` / `Backspace` | Delete selected keyframe on timeline (when focus is not inside an input) |

## Manual Acceptance Checklist (Windows)

1. **Block Editing & Undo/Redo:** Press `2`, hover a block face (verify green ghost preview), click to place, press `Ctrl+Z` (block disappears) and `Ctrl+Y` (block returns). Press `Alt+Click` on a block to quick-remove.
2. **Orbit vs. Click:** In **Place** mode (`2`), click-drag to orbit across blocks — verify no block is placed.
3. **Steve & Timeline Editing:** Press `1`, click Steve's head (highlights & opens Inspector), scrub to frame `20`, adjust `Y` rotation, press `Enter` or click **Set Keyframe**, drag the diamond horizontally to frame `35`, then drag onto an occupied frame and confirm the warning banner rejects it without overwriting.
4. **Selection Reconciliation on External Reload:** Select a block in the browser, then remove that exact block from Terminal 2 via `mc-anim block remove ...` — verify the selection box disappears and the Inspector clears cleanly.
5. **External Edit & Undo Safety:** Make a GUI edit (confirm Undo enabled), then run a CLI edit in Terminal 2 — verify the browser updates immediately and Undo clears with an external-update notice.
6. **Invalid JSON Recovery:** Temporarily corrupt `demo-serve.scene.json` (e.g. truncate it) — verify the browser shows an error banner while retaining the last valid scene, then restore valid JSON and confirm automatic Live Reload recovery.

## Local Integrated GPU (Ryzen 5 3400G / Vega) Benchmark Procedure

1. Generate and serve a 2,000-block benchmark scene:
   ```bash
   node packages/cli/dist/bin.js scene init bench-2000.scene.json --fps 24 --duration-frames 120 --force
   node packages/cli/dist/bin.js block fill bench-2000.scene.json -10 -5 -10 9 -1 9 minecraft:stone_bricks
   node packages/cli/dist/bin.js serve bench-2000.scene.json
   ```
2. Open `http://127.0.0.1:4173` and record initial HUD values (`FPS`, `Blocks: 2000`, `Draw calls`, `Geometries`).
3. Orbit continuously, scrub the timeline, and place/remove 5 blocks — record steady-state `FPS`, `Draw calls`, and `Geometries`.
4. Trigger 50 external CLI edits in Terminal 2 (e.g. a small PowerShell loop calling `mc-anim block set bench-2000.scene.json <x> 0 0 minecraft:emerald_block` for `0..49`), wait for Live Reload to settle, and record final `FPS`, `Draw calls`, and `Geometries` to verify zero WebGL geometry/material leak on real Vega hardware.

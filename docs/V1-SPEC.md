# minecraft-animation-engine — Locked v1 Specification

## 1. Locked Architectural Decisions

- **v1/v1.1 Stack:** TypeScript (strict, ESM) + Three.js + Node.js + Local Browser GUI (Vite). Zero Rust in v1/v1.1; Rust is deferred to v2+ when triggered by full Minecraft world imports (Anvil `.mca` / chunks / greedy meshing) or native headless rendering.
- **Source of Truth:** `packages/core` and `packages/cli` are the primary source of truth. All mutations flow through a unified `Operation` model (`applyOp`). The GUI is a client over the same operations.
- **Live Reload:** `serve <file>` watches `scene.json` and pushes updates over WebSocket to the GUI, with atomic writes and `baseRevision` optimistic concurrency.
- **v1 Scene Scope:** Small voxel world (sparse storage with namespaced `minecraft:*` palette and unbounded signed integer coordinates), single `steve_v1` 6-part FK rig, animated Steve and camera (`position + target + vertical fov`) via keyframe tracks.
- **Geometric & Timing Conventions:** Right-handed Y-up, `1 unit = 1 block = 1 meter (16px)`, Euler rotations in degrees with intrinsic `YXZ` order (`Ry * Rx * Rz`), column-major `Mat4` (`number[16]`), integer keyframe indices (`frame`) with fixed `fps`.
- **Deferred Scope:** Video/PNG export in v1.1; Blender export (glTF/USD/Python) and full Minecraft world import/chunks in v2+.

## 2. Monorepo Package Boundaries

1. `packages/core`: Pure TypeScript, zero runtime dependencies, zero imports from `three`, `fs`, Node built-ins, or DOM APIs.
2. `packages/cli` (Phase 2): Depends only on `core`. File I/O (atomic write), CLI commands, and local `serve` daemon.
3. `packages/renderer-three` (Phase 3): Depends on `core` and `three`. Stateless viewport adapter (`InstancedMesh`, Steve rig boxes, Editor/Scene camera toggle, raycast-to-op translation).
4. `packages/ui` (Phase 3–4): Local browser editor (Vite) hosting viewport, custom timeline, inspector, block picker, and undo/redo via operations.

## 3. Phased Plan

- **Phase 1 (Complete):** `packages/core` + adversarial unit & boundary test suite.
- **Phase 2:** `packages/cli` standalone commands (`init`, `meta`, `block`, `kf`, `camera`, `apply`, `validate`, `eval`).
- **Phase 3:** `serve` daemon + `packages/renderer-three` + read-only viewport & Live Reload.
- **Phase 4:** Full interactive GUI editing via unified operations + custom timeline + undo/redo.
- **Phase 5:** Round-trip hardening, WebGL memory leak verification, and `schemaVersion: 1` freeze for v1.1 export.

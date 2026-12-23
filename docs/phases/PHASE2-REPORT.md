# ZaCraftntion — Phase 2 Report (Streaming Procedural Terrain)

**Date:** 2026-12-23
**Status:** PASS (Node logic & build gates green; owner Windows/Vega browser checks pending)
**Archive:** `zacraftntion-phase2-streaming-terrain.zip`
- **Files:** 176
- **Bytes:** 1,028,752
- **SHA-256:** `d5107e39d8990c5a61e1f4d32092bf63dcc226ab55762b095d17708bbb52a9df`

## 1. What Was Built
- **`packages/core/src/world/terrainGen.ts`:**
  - Pure deterministic seeded terrain generator (`xoshiro`/hash-based 2D FBM & 3D value noise, zero DOM/Three.js/Node dependencies).
  - 5 biomes (`plains`, `forest`, `desert`, `taiga`, `mountains`) selected from temperature/moisture/elevation noise.
  - Sea level `SEA_LEVEL = 62`, bedrock floor at `y = -64` (layered `-64..-61`), stone/dirt/sand/sandstone/snow strata.
  - 3D cave carving below topsoil and depth-banded ore veins (`coal_ore`, `iron_ore`, `gold_ore`, `diamond_ore`).
  - Order-independent trees strictly bounded to interior chunk coordinates (`lx, lz ∈ [2..13]`).
- **`packages/core/src/world/chunkStreamer.ts`:**
  - Budgeted chunk streaming manager (`UNLOADED → LIGHT_PENDING → ACTIVE → UNLOADING`) supporting render distances `2 | 4 | 6` with `+1` hysteresis band.
  - Preserves dirty player-modified chunks across unload sweeps.
- **`packages/core/src/world/chunk.ts`:** Added `ChunkStore.deleteChunk(cx, cz)`.
- **`packages/core/tests/phase2-terrain.test.ts`:** 4 tests covering order-independent determinism, all-5-biome reachability, bedrock/sea-level invariants, and simulated travel soak.

## 2. Verification Commands & Exact Counts
Command: `pnpm run verify` (`typecheck && build && test`)
- **Typecheck:** All 4 packages PASS.
- **Build:** All 4 packages PASS (Vite build `4.00s`).
- **Tests:** **480 / 480 passed across 43 test files**
  - `core`: **164 / 164** (9 files, includes `phase2-terrain.test.ts` 4/4)
  - `renderer-three`: **191 / 191** (15 files)
  - `cli`: **46 / 46** (7 files)
  - `ui`: **79 / 79** (12 files)

## 3. Acceptance-Gate Evidence
- Generating `(0,0)` then `(1,0)` vs. `(1,0)` then `(0,0)` yields **identical** `computeWorldStateHash`.
- All 5 biomes verified reachable across a deterministic scan.
- Bedrock verified at `y = -64`; `SEA_LEVEL = 62`.
- Travel soak (`rd = 2`, 80 updates / 160 blocks East) kept active chunk count `<= 52` while preserving pinned modified chunk `(0, 0)`.

## 4. Rust-Portability Notes
- All noise, biome, height, cave, ore, and tree math uses pure 32-bit integer hashes and IEEE-754 arithmetic with zero platform RNG calls.
- Order-independent chunk generation maps cleanly to parallel Rayon worker threads in a future Rust rewrite.

## 5. Known Limitations & Pending Owner Checks
- Real browser/Vega streaming frame-time measurements remain pending owner testing on Windows/Vega.
- MIT `LICENSE` remains flagged for owner review before any future push.
- No publishing or GitHub push performed.

# ZaCraftntion Phase 0 Report — Contracts, Hygiene & Lighting Core

**Status:** PASS (Phase 0 Hard Acceptance Gate Verified)

**Zip Archive:** `zacraftntion-phase0-contracts-lighting.zip`

**Zip Size:** 998,387 bytes (162 files)

**Zip SHA-256:** `2897c57502f11c61c519f62c0e9c6c218694c08a1f6b12639bb079453bc576d1`

**Owner Review Flag:** Added an MIT `LICENSE` file (`Copyright (c) 2026 Marwan Mohsen Ahmed`) as locked for Phase 0. Please review before any future GitHub push.

## 1. What Was Built

* **Repository Hygiene & pnpm Migration:**

  * Migrated from `npm` (`package-lock.json` removed) to `pnpm@9.15.9` with `pnpm-workspace.yaml` and `pnpm-lock.yaml`.

  * Updated all internal workspace dependencies in `packages/cli`, `packages/renderer-three`, and `packages/ui` to `workspace:*`.

  * Added `.github/workflows/ci.yml` running `pnpm install --frozen-lockfile`, `typecheck`, `build`, and `test`.

  * Added MIT `LICENSE`.

* **World Height & Chunk Storage (`packages/core/src/world/chunk.ts`):**

  * Locked `y = -64 .. 191` (`WORLD_HEIGHT = 256`, `SECTION_COUNT = 16`), YZX layout `idx = (y << 8) | (z << 4) | x`.

  * Flat `Uint16Array(4096)` per non-empty section with automatic collapse to `null` (`EMPTY_SECTION`).

  * Lazy 4-bit nibble arrays (`Uint8Array(2048)`) for sky and block light with 1-byte uniform sentinels (`0..15`), plus light-preserving collapse on empty sections.

  * `heightmapMotion` and `heightmapLight` (`Int16Array(256)`), `biomes: Uint8Array(256)`, sparse `blockEntities`, cached cardinal neighbor pointers (`north`/`south`/`east`/`west`), chunk lifecycle enum, and transferable `18×18×18` `SectionMeshInput` builder.

* **Unified SoA `BlockRegistry` (`packages/core/src/world/blockRegistry.ts`):**

  * Single source of truth indexed by session `u16` `BlockStateId` (`0 = minecraft:air`, normalizing `cave_air`/`void_air`/`""` to `0`).

  * Fixed the legacy `blockAtlas.ts` + `voxelLighting.ts` opaque bug: torches, lanterns, slabs, stairs, doors, trapdoors, fences, walls, flowers, glass, and all `*_leaves` / ice variants now carry accurate `stateOpacity`, 6-bit `stateLightFaceMask`, `stateEmission`, `stateRenderLayer`, `stateFlags`, `stateHardness`, `stateToolTag`, and `stateShapeId`.

  * Fixed the `jack_o_lantern` substring trap (emission `15`, not `14`) and state-dependent `redstone_lamp[lit=true|false]` (`15` vs `0`).

* **Incremental Sky & Block Light Engine (`packages/core/src/world/lighting.ts`):**

  * Zero-GC dual-queue incremental BFS using pre-allocated `Int32Array` ring buffers (`blockAddQueue`, `blockRemoveQueue`, `skyAddQueue`, `skyRemoveQueue`).

  * Directional face occlusion mask enforcement for slabs/stairs, vertical sky fast-path above `heightmapLight`, horizontal side-spill seeding under overhangs, cross-chunk border propagation, and optional `flush(budgetMs)` cap.

* **PRNG, Tick, Replay & Adapter Contracts:**

  * `rng.ts`: isolated seeded `xoshiro128**` streams (`terrain`, `weather`, `randomTick`, `spawn`, `mob`, `particle`) + `StateHasher`.

  * `tickContract.ts`: 20 TPS `InputFrame`, `CosmeticEventBuffer`, deterministic `ScheduledTickQueue` min-heap, `computeWorldStateHash`.

  * `replayContract.ts`: `.zcrep` v1 wire constants (`ZCRP`, version `1`, 20-tick block batches, 100-tick checkpoints, reversible block diff types, exact 256-bin angle quantization).

  * `sceneAdapter.ts`: `sceneToChunkWorld` / `chunkWorldToScene` preserving v1 compatibility (`samples/village.scene.json` round-trip verified).

## 2. Subagents Used (Parallel Audit)

1. **Core Block Audit Engineer** — Cataloged every block ID, state property, opaque-lighting bug, and door/stair/`_stem`/`jack_o_lantern` edge case across `collisionShapes.ts`, `blockShapes.ts`, `blockAtlas.ts`, and `voxelLighting.ts`.

2. **Renderer UI Architect Reviewer** — Verified pnpm/Vite build order, `voxelMaterial.ts` vertex attributes (`aLight`, `aShade`, `aTint`), and `serve.ts` MIME rules (`.js` OK, `.mjs`/`.wasm` unmapped with `nosniff`).

3. **Adversarial Hygiene Reviewer** — Caught `workspace:*` requirement for pnpm v9, missing `pnpm-lock.yaml`, and `scripts/demo-serve.mjs` `require("ws")` isolation risk.

## 3. Verification Commands & Exact Counts

```
pnpm install
pnpm run verify   # typecheck + build + test

```

* **Typecheck (`pnpm run typecheck`):** PASS (all 4 packages, strict TypeScript).

* **Build (`pnpm run build`):** PASS (`core`, `renderer-three`, `ui` Vite production build in 4.01s, `cli`).

* **Tests (`pnpm run test`):** **468 / 468 passed across 40 test files**

  * `@minecraft-animation-engine/core`: **155 passed** (7 files, incl. 15 new Phase 0 tests in `tests/world-lighting.test.ts` and `tests/boundaries.test.ts` zero-dependency check)

  * `@minecraft-animation-engine/renderer-three`: **188 passed** (14 files; 10k single-block update median **1.05 ms**)

  * `@minecraft-animation-engine/cli`: **46 passed** (7 files)

  * `@minecraft-animation-engine/ui`: **79 passed** (12 files)

## 4. Acceptance-Gate Evidence

* All Phase 0 lighting fixtures pass in Node: open sky (`15`), enclosed cave (`0/0`), 3-block overhang (`15 -> 14 -> 13`), 3-layer oak & spruce leaf canopies (`14 -> 13 -> 12`), water (`13 -> 11 -> 9`), glass roof (`15`), torch add/remove next to surviving lantern (`14 -> 11`), cross-chunk-border torch & roof add/remove, and bottom slab directional occlusion.

* `samples/village.scene.json` (1,757 blocks) imports and round-trips through `SceneImportAdapter`.

* Deterministic `computeWorldStateHash` produces identical hashes across repeated runs.

* Two initial test failures were caught and fixed before passing: (1) open-sky horizontal side-spill seeding under overhangs in `lighting.ts`, and (2) `256`-bin angle quantization in `replayContract.ts`.

## 5. Known Limitations & Pending Owner Checks

* **Pending Owner Review:** MIT `LICENSE` file should be reviewed before any future GitHub push.

* **Measured vs Pending:** All Phase 0 verification is Node.js pure-logic/build testing; no Vega/browser GPU benchmarks were run in Phase 0.

* `scripts/demo-serve.mjs` note: root `require("ws")` under strict pnpm is tracked for cleanup.
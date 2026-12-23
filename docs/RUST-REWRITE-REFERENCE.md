# ZaCraftntion — Rust Rewrite Reference Specification

This document summarizes the verified TypeScript reference contracts implemented in `packages/core/src/world/` (Phases 0–7) so a future clean Rust rewrite can match behavior bit-for-bit.

## 1. World & Chunk Memory Layout
- **Height:** `y = -64..191` (`256` blocks, `SECTION_COUNT = 16`, `SECTION_SIZE = 16`).
- **Index Order:** YZX (`localIndex(lx, ly, lz) = (ly << 8) | (lz << 4) | lx`).
- **Section Arrays:** `Uint16Array(4096)` block state IDs; lazy `Uint8Array(2048)` nibble arrays for sky light and block light (with `uniformSky` / `uniformBlock` fast path).
- **Determinism:** All world generation, ticks, and hashes use numeric IDs and typed arrays; zero DOM, Three.js, or Node dependencies in `packages/core`.

## 2. Authoritative 20 TPS Tick Order
1. Apply player input (`stepPlayerController`): strict `Y -> X -> Z` collision order, **post-move** gravity (`-0.08`) and vertical drag (`0.98`) yielding Java's ~`1.2522`-block jump height, sneak hitbox `1.5` / eye `1.27` / ledge clamping, `minY - 64` void guard, **NO coyote time**.
2. Creative/Survival block interactions (`pickChunkVoxel` DDA, creative reach `5.0`, survival reach `4.5`, entity reach `3.0`).
3. Scheduled tick queue (`ScheduledTickQueue` min-heap).
4. Incremental lighting flush (`ChunkLightEngine` dual-queue ring-buffer BFS with stale `blockAdd` guard).
5. Drain cosmetic cues separately (`CosmeticEventBuffer`).
6. Commit reversible replay diffs + 100-tick (5s) checkpoints.

## 3. Canonical State Hashing (`computeWorldStateHash`)
- FNV-1a/mix over tick, dayTime, quantized player position/velocity, sorted chunk columns `(cx, cz)`, section block bytes, and canonical light layers (`hashCanonicalLight` collapses any uniform `Uint8Array(2048)` to its uniform tag so lazy allocation never affects the hash).

## 4. `.zcrep` v1 Binary Replay Container
```
[4B magic "ZCRP"] [2B u16 LE version=1] [4B u32 LE payloadLen] [payload bytes]
[4B footer "ZIDX"] [4B u32 LE checkpointCount] [4B u32 LE IEEE CRC32]
```
- Palette string remapping decouples archived IDs from runtime registry order.
- Reversible diffs (`oldStateId`, `newStateId`) enable instant backward single-tick scrubs (`revertTickDelta`).
- Random seek jumps to nearest preceding 100-tick checkpoint and replays forward (`seek_p95 = 0.20–0.26 ms` measured in Node on 60s / 1,200-tick fixture).

## 5. Key Simulation Constants
- **Terrain (`terrainGen.ts`):** `SEA_LEVEL = 62`, bedrock at `y = -64..-61`, 5 biomes (`plains`, `forest`, `desert`, `taiga`, `mountains`), order-independent trees strictly inside `lx, lz ∈ [2..13]`.
- **Fluids (`liveSim.ts`):** water delay `5` ticks (spread `7`), lava delay `30` ticks (spread `3`), obsidian/cobblestone/stone reactions, infinite water source rule.
- **Redstone/TNT (`liveSim.ts`):** torch burnout `8` toggles / `60` ticks, piston push limit `12` + sticky pull, live TNT fuse `80` ticks (20 TPS) preserving bedrock.
- **Entities (`entities.ts`):** `MAX_ASTAR_NODES = 128`, `MAX_PATHFINDS_PER_TICK = 4`, 8 mobs across 6a/6b/6c (`pig`, `cow`, `chicken`, `zombie`, `spider`, `skeleton`, `creeper`, `enderman`).
- **Measured 25-mob Node bench:** `0.0316 ms/tick`.

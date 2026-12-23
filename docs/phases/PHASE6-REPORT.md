# ZaCraftntion — Phase 6 Report (Entities & Mobs: 6a / 6b / 6c)

**Date:** 2026-12-23
**Status:** PASS (Node logic, behavior fixtures, 25-mob bench & build gates green; owner Windows/Vega checks pending)
**Archive:** `zacraftntion-phase6-entities-mobs.zip`
- **Files:** 187
- **Bytes:** 1,049,669
- **SHA-256:** `b0480aa41bd8d8a8d52ed85874631345cb3a21e8f05a68356a1d30518c6b2d4c`

## 1. What Was Built
- **`packages/core/src/world/entities.ts`:**
  - `SpatialHashGrid` for O(1) cell insertion and bounded radius queries.
  - Budgeted A* pathfinder (`findPathAStar`, capped at `MAX_ASTAR_NODES = 128`, `MAX_PATHFINDS_PER_TICK = 4`).
  - Light-based spawning eligibility (`canSpawnMobAtLight`).
  - **6a Passive:** `pig`, `cow`, `chicken` (wander, flee on hit, food/item drops, XP).
  - **6b Melee Hostile:** `zombie` (daylight burn, melee chase), `spider` (bright-light neutrality).
  - **6c Ranged/Special:** `skeleton` (arrow projectile), `creeper` (30-tick fuse explosion), `enderman` (short-range teleport on hit).
  - Combat (`damageMob`) with knockback and hurt-immunity frames.
- **`packages/core/tests/phase6-entities.test.ts`:** Per-family behavior fixtures, spatial hash + A* wall routing, and 25-mob tick benchmark.

## 2. Verification Commands & Exact Counts
Command: `pnpm run verify` (`typecheck && build && test`)
- **Typecheck:** All 4 packages PASS.
- **Build:** All 4 packages PASS (Vite build `3.64s`).
- **Tests:** **493 / 493 passed across 48 test files**
  - `core`: **175 / 175** (13 files, includes `phase6-entities.test.ts` 3/3)
  - `renderer-three`: **191 / 191** (15 files)
  - `cli`: **46 / 46** (7 files)
  - `ui`: **81 / 81** (13 files)

## 3. Acceptance-Gate Evidence
- **Measured 25-mob tick benchmark (100 ticks in Node):** **`0.0316 ms/tick`** (budget `< 2.0 ms/tick`).
- All 6a/6b/6c mob behaviors, spatial hash queries, and A* obstacle routing verified deterministically.

## 4. Known Limitations & Pending Owner Checks
- Real-time 3D mob rendering integration onto `GameApp` (reusing `mobRigs.ts`) and Vega GPU frame-time verification remain pending owner Windows/Vega testing.
- MIT `LICENSE` flagged for owner review before any future push.

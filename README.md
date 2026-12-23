# ZaCraftntion

A TypeScript/Three.js voxel animation engine and playable sandbox (`y = -64..191`, 256 blocks tall, 16 sections per column) with deterministic simulation, `.zcrep` v1 replay recording/seeking, and a pure-TypeScript core designed as a reference implementation for a future Rust rewrite.

## Package Structure (`pnpm` Workspace)
- `packages/core` — Pure TypeScript (zero DOM/Three.js/Node imports): world/chunks, unified SoA `BlockRegistry`, incremental sky/block lighting BFS, Java-order player controller, DDA picker, procedural terrain + streaming, survival loop, `.zcrep` v1 binary codec, live fluids/redstone/pistons/TNT/falling blocks, and entities/mobs (6a/6b/6c).
- `packages/renderer-three` — Procedural 256-tile block atlas (`blockAtlas256.ts`), stateless transferable section mesher (`sectionMesher.ts`), legacy v1/v2 renderer frozen behind `SceneImportAdapter`.
- `packages/ui` — Original procedural Minecraft Java Edition-inspired GUI (`mcTheme.css`, `mc/mcIcons.ts`, `mc/mcComponents.ts`, `mc/titleScreen.ts`: full-screen Title Menu, dirt Loading Screen, GUI Scale `Auto/1/2/3/4`), app router (`appShell.ts`: Title / Play / Editor / Replay Studio), standalone Creative/Survival `GameApp` + `PlayRuntime`, Web Worker meshing (`meshWorker.ts`), GPU upload budget manager (`chunkGpuManager.ts`), `ReplayStudioApp` + 3D `ReplayViewport` (deterministic seeded terrain + lighting + ordered-diff reconstruction on load/seek/scrub (`rd = 2/4/6`), `worldEpoch` dirty-section sync, spline camera, real PNG-ZIP frame capture & tick-advancing `MediaRecorder` WebM export with CLI `ffmpeg` fallback), IndexedDB storage adapter (`worldStorage.ts`), procedural Web Audio SFX (`audioEngine.ts`), and settings/keybinds (`gameSettings.ts`).
- `packages/cli` — Headless `mc-anim` CLI, schematic `.schem`/`.nbt` importer, live-reload server, and offline `ffmpeg` MP4 export helper.

## Verification & Development
```bash
pnpm install
pnpm run verify   # typecheck + build + full test suite across all 4 packages
```

## Implementation Status (Phases 0–7)
- **Phase 0:** `pnpm` migration, MIT `LICENSE` (owner review before any push), CI workflow, world/chunk/block-registry/lighting/replay/tick contracts.
- **Phase 1:** Creative `GameApp`, DDA picker, Java-order player controller (no coyote time), worker meshing, live recorder, canonical light hashing.
- **Phase 2:** Seeded procedural terrain (`plains`/`forest`/`desert`/`taiga`/`mountains`, `SEA_LEVEL = 62`, caves/ores, order-independent trees) + chunk streaming (`rd = 2/4/6`).
- **Phase 3:** Survival loop (tool tiers, harvest rules, real 27+9 slot `Inventory` w/ left/right/shift-click + cursor stack, armor/offhand + damage reduction, real 2×2/3×3 crafting grids, dropped items, vitals/death/respawn, 27-slot Chest & live Furnace, searchable/categorized Creative Palette).
- **Phase 4:** `.zcrep` v1 binary codec with IEEE CRC32 footer, palette remapping, checkpoints, backward scrub, deterministic seeded terrain + lighting + ordered block-diff reconstruction on load/seek/scrub (`rd = 2/4/6`, zero stale edits), 3D `ReplayViewport` with `worldEpoch` dirty-section sync, Catmull-Rom camera director, real PNG-ZIP frame capture + `replay-manifest.json`, and tick-advancing `MediaRecorder` WebM export with unsupported-browser CLI `ffmpeg` fallback.
- **Phase 5:** Live fluid reactions, infinite water, torch burnout, piston push limit `12` + sticky pull, falling blocks, primed TNT craters.
- **Phase 6:** Spatial hash grid, budgeted A* (`<= 128` nodes), light-based spawning, and 8 mob types (`pig`, `cow`, `chicken`, `zombie`, `spider`, `skeleton`, `creeper`, `enderman`).
- **Phase 7:** Storage adapter + quota helper, procedural Web Audio SFX, key rebinding/settings, and `docs/RUST-REWRITE-REFERENCE.md`.

## Pending Owner Checks
- Real browser/Windows/Vega GPU measurements (FPS, pointer lock, 2-worker meshing latency, GPU memory disposal, live `ReplayViewport` canvas PNG/WebM capture) have **not** been run on owner hardware.
- Review MIT `LICENSE` before any future repository push.
- Procedural default assets only; no Mojang assets included.

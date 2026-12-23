<p align="center">
  <img src="assets/zacraftntion-logo.jpg" alt="ZaCraftntion Logo" width="760" />
</p>

# ZaCraftntion

A standalone, data-driven Minecraft-style 3D animation engine built from scratch around a CLI/Core-first architecture.

## Status: v1 Complete & Frozen + Minecraft Parity Phases 1–8 Complete

- **Phase 1 (`packages/core`):** Zero-runtime-dependency strict TypeScript ESM core library (Schema v1, Steve v1 FK rig, strict validator, pure immutable `applyOp`, easing, column-major 4x4 matrix & Look-At camera math, deterministic `evaluateScene`, and `evaluateValidatedScene` fast path). Extended during hardening with safe-integer validation and documented `world.meta.originOffset` reserved metadata.
- **Phase 2 (`packages/cli`):** Strict CLI (`mc-anim`) with atomic file writes, full `--json` support, block-state props (`block set/fill --props '<json>'`), and real-subprocess integration tests.
- **Phase 3 (`serve` + `packages/renderer-three` + `packages/ui`):** Local HTTP/WebSocket server (`mc-anim serve`, `127.0.0.1` default, no wildcard CORS), stateless Three.js renderer tuned for integrated GPUs (default `devicePixelRatio` cap `1.5`, no shadow maps, 1–4 layered `InstancedMesh`es depending on block texture/props layers, explicit GPU disposal), and browser viewport with Live Reload.
- **Phase 4 (`Interactive GUI Editing`):** Browser editor layered strictly on `POST /api/ops` + `baseRevision`: Select/Place/Remove block tools, palette + validated custom `namespace:id` and custom block-state props form, hover face highlight & Place ghost preview, props-aware deterministic render tint and `InstancedMesh` picking, Steve & Camera inspector (Base Default vs Keyframe mode), lightweight keyframe timeline with atomic drag-to-move, serialized operation queue, inverse-op Undo/Redo, and `409 Conflict` safety.
- **Phase 5 (`Hardening + schemaVersion 1 Freeze`):** Frozen `docs/SCHEMA-V1.md` + `fixtures/golden-v1.scene.json`, CLI -> serve/GUI API -> CLI round-trip verification, concurrency/conflict/recovery tests, 50-write Live Reload coalescing & resource-logic tests, 2,000-block layered instancing logic check, and regression fixes (`syncEpoch` stale-queue cancellation, `clientId` WS/HTTP ordering, selection & keyframe reconciliation after reload).
- **Post-Phase-5 Hardening:** End-to-end block-state props, safe-integer validation, server Host/Origin/POST hardening and pre-op disk reconciliation, renderer validate-once `setScene` fast path, incremental timeline playheads/inspector frame updates, multi-segment walk generator with shortest-arc yaw unwrap, WebM export (WebCodecs VP8/VP9 + seekable muxer, MediaRecorder fallback), and an opt-in headless-browser smoke test.
- **Minecraft Parity Phases 1–8 (Complete):** Chunked face-culled voxel rendering with shape-aware blocks, dual sky/block lighting, DDA picking and incremental dirty-chunk updates; layered character skins, Alex slim arms, legacy skin upgrade, capes/elytra, mob rigs, and a multi-entity `schemaVersion 2` with CLI support; deterministic physics, fluid and redstone simulators with CLI and UI controls; cinematic point-light pool, focused shadows, contact shadows, refined water and instanced particles; Sponge `.schem`/structure `.nbt` import, biome tint presets, timeline audio, PNG-sequence ZIP and CLI MP4 export; and built-in/custom resource packs with animated `.mcmeta` textures and live hot-swap. See the parity sections below and `docs/PARITY-REPORT.md`.

### Scope Boundaries

- **Included:** Everything in v1 (deterministic core schema & evaluator, CLI authoring & validation, single-origin Live Reload server, interactive browser editing, Undo/Redo, conflict safety, procedural textures/skins, expressions, held items, atmosphere presets, Fast/Cinematic render modes, PNG/WebM export, walk animator) plus all parity phases 1–8 documented below: chunked voxel meshing & block shapes, dual light BFS & lightmaps, incremental chunk updates, shape-aware DDA picking, character outer layers/slim arms/legacy skins/capes/elytra, mob companions, `schemaVersion 2` entities (core/CLI), physics/fluids/redstone simulation (core/CLI/UI), cinematic point lights/contact shadows/water shader/particles, schematic import, biome tints, timeline audio, PNG sequence ZIP and MP4 export, and resource packs with presets + zip/folder hot-swap.
- **Deferred (Not Implemented):** Blender export/integration (glTF/USD/Python), full blockstate/model JSON interpreted as geometry (pack model/blockstate JSON is preserved and listed by helper only), Java resource-pack entity rendering (entity textures are preserved/queryable but mobs/Steve still use the engine's own rigs/textures), audio inside exported video/audio export (WebM/MP4 are video-only; MP3 export is not implemented), inverse kinematics (IK), `schemaVersion 2` rendering in the browser viewport (v2 is validated/evaluated in core and CLI; the browser renderer consumes v1 scenes and previews mobs only as client-side companions), Anvil/chunk world import & greedy meshing, Rust rewrite, and package/GitHub publishing.

## Workspace Layout

- `packages/core`: Pure TypeScript core engine (zero runtime dependencies, no `fs`/`DOM`/`three`).
- `packages/cli`: `mc-anim` CLI + `serve` HTTP/WebSocket Live Reload server (`ws` runtime dependency).
- `packages/renderer-three`: Thin stateless Three.js adapter (`three` + `@minecraft-animation-engine/core` only).
- `packages/ui`: Interactive Vite + Vanilla TypeScript browser editor served directly by `mc-anim serve`.
- `docs/V1-SPEC.md`: Locked v1 specification and phased roadmap.
- `docs/SCHEMA-V1.md`: Frozen `schemaVersion 1` specification and compatibility rules.
- `docs/SCHEMA-V2.md`: `schemaVersion 2` multi-entity schema, validation/evaluation semantics, and entity CLI reference.
- `docs/PARITY-REPORT.md`: Engineering report for the completed Minecraft parity phases 1–8 (APIs, conventions, verification, limitations).
- `fixtures/golden-v1.scene.json`: Deterministic golden scene fixture for v1 regression & parity checks.
- `scripts/demo-cli.mjs`, `scripts/demo-serve.mjs`, `scripts/demo-phase4.mjs`, `scripts/demo-phase5.mjs`: Automated verification & demo scripts.
- `PHASE1-REPORT.md` through `PHASE5-REPORT.md`: Detailed phase engineering reports (`PHASE5-REPORT.md` includes a post-Phase-5 addendum; parity phases are covered in `docs/PARITY-REPORT.md`).

## Requirements

- Node.js 18+
- npm 9+

## Quick Verification

```bash
npm ci
npm run verify          # typecheck + build + test
npm run test            # workspace unit/integration tests only (no build)
npm run demo
node scripts/demo-serve.mjs --smoke
npm run demo:phase4
npm run demo:phase5
```

Current `npm run test` totals: **450 tests across 38 files** — core 140 (6 files), renderer-three 188 (14 files), cli 46 (7 files), ui 76 (11 files). The voxel incremental-update test logs a timing measurement and asserts a `< 2 ms` median; it is host-load dependent (observed ~1.6 ms in a clean run).

### Opt-in Browser Smoke Test

```bash
npm run build
npm run test:browser
```

Requires built artifacts (`npm run build`) and a local Chrome/Chromium (auto-detected, or set `CHROME_PATH`). `ffprobe`/`ffmpeg` are optional: when present they verify codec/frame/duration and full decode of the exported WebM; when absent those assertions are skipped with a note. If no browser is found the smoke test reports `SKIPPED` instead of failing. It drives the real WebGL UI (load, playback/scrub DOM identity, timeline keyframe drag, WebM export cancel, real WebM export) and is not part of `npm run test`. The parity UI controls (resource packs, weather/biome/cape selects, audio track, PNG sequence, physics/simulation buttons, mob companions) exist in the built UI but are not yet exercised by the automated browser smoke test.

## Scene Authoring Notes

- **Block-state props:** `mc-anim block set <file> <x> <y> <z> <blockId> --props '{"axis":"x"}'` and `block fill ... --props '<json>'` (JSON object with all-string values). Distinct `(id, props)` pairs occupy distinct palette entries. The browser editor has a custom block ID + props form; the renderer tints/picks deterministically per palette entry.
- **Safe integers:** Integer fields (`fps`, `durationFrames`, block coordinates, `paletteIndex`, keyframe `frame`, `world.meta.originOffset`) must satisfy `Number.isSafeInteger` (`|n| <= 9007199254740991`). Previously accepted unsafe integers are now rejected; valid v1 scenes remain compatible. See `docs/SCHEMA-V1.md`.
- **`world.meta.originOffset`:** Reserved/frozen v1 metadata. Validated as a safe-integer `[x, y, z]` triple and preserved through validation, `applyOp`, and `cloneScene`, but it has **no runtime transform semantics** (evaluation does not apply it).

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

Run `mc-anim serve demo-serve.scene.json` on port `4173`, then run `npm run dev:ui` and open `http://127.0.0.1:5173`. The Vite proxy rewrites the `Origin` header of proxied `/api` and `/ws` requests to the backend origin (`MC_ANIM_SERVER_URL` overrides `http://127.0.0.1:4173`) so same-origin checks pass from the `5173` dev page.

### Server Security & Behavior (`mc-anim serve`)

- **Bind interface:** `--host` (default `127.0.0.1`), `--port` (default `4173`, `0` = ephemeral).
- **Host/Origin validation (HTTP and WebSocket):** Requests must carry a `Host` header matching loopback names (`localhost`, `127.0.0.1`, `::1`), any IP literal, or the explicitly bound host. Arbitrary DNS names are rejected — in particular, a wildcard bind like `0.0.0.0` only accepts loopback/IP-literal/explicit-host Host headers. If an `Origin` header is present, it must be exactly same-origin with `Host` (scheme/port included; `Origin: null` rejected). Non-browser clients that omit `Origin` are unaffected.
- **POST content type & size:** `POST /api/ops` requires `Content-Type: application/json` (otherwise `400`). Request bodies are capped at 1 MiB; oversized bodies get `413` with `Connection: close` and the remaining body is drained before closing.
- **Pre-operation disk reconciliation:** Before applying each `POST /api/ops`, the server reads and hashes the scene file. If the disk holds an external write not yet processed by the watcher, it is adopted and the POST is rejected with `409` (no overwrite). If the disk file is invalid JSON or unreadable, the POST returns `409` until the file is fixed; the server retains its last valid scene and never overwrites the bad file.
- **External revert:** Reverting the file externally to an earlier API revision is detected as an external change (not ignored as a self-write) and triggers a reload.
- **Self-write ignore:** Only self-writes matching the current revision are ignored; there is no multi-revision "recent writes" set.
- **Atomic writes & recovery:** Corrupted JSON keeps the server alive and the last valid scene served/broadcast; restoring valid JSON triggers automatic Live Reload recovery.

## Features

- **Viewport & rendering:** Chunked 16×16×16 face-culled voxel mesher (opaque/cutout/translucent/emissive layers), shape-aware blocks, dual sky/block light BFS (0..15), smooth AO + directional shading + diagonal flip, day/sunset/night/studio lightmap presets, DDA + shape-aware picking, and incremental dirty-chunk meshing. Layered 1–4 `InstancedMesh` block rendering remains available for logic tests; the live viewport uses shared per-layer shader materials. See [Rendering](#rendering-chunked-voxel-pipeline).
- **Block editing:** Select/Place/Remove, palette + custom `namespace:id`, custom block-state props, hover face highlight, Place ghost preview, props/shape-aware picking.
- **Characters:** Steve/Alex/Zombie/Skeleton/Creeper procedural skins, outer 3D overlay layer, Alex slim arms, legacy 64×32 skin upgrade, custom PNG skin upload, face expressions, held items, capes/elytra with damped sway, companion character (Steve skins and mob rigs: creeper, villager, enderman, spider, pig, cow, chicken). See [Characters](#characters-schema-v2-and-mob-rigs).
- **Animation:** Inspector (Base Default vs Keyframe), lightweight keyframe timeline with drag-to-move, multi-segment Walk Animator (waypoint picking, auto-face shortest-arc yaw unwrap, action poses, speed min 0.1 blocks/s). Walk corner turns occur over the first frame after the corner.
- **Deterministic simulation:** Physics (20 TPS, gravity, jump, AABB collision, step-up, water, knockback, walk baking), fluids (water/lava spread, falling, downhill search, infinite water, reactions), and redstone (power 0..15, wire decay/climb, torch/repeater/piston/TNT) with core APIs, CLI commands, and UI controls. See [Deterministic Simulation](#deterministic-simulation).
- **Cinematic renderer:** Point-light pool (nearest 8 emissive blocks), focused PCF shadows, contact shadows, refined water (depth tint + Fresnel + ripple), instanced particles (torch flame/smoke, atlas-sampled block-break debris, rain/snow, explosion puff/ember, water splash), weather/biome/cape UI selects. See [Cinematic Renderer & Particles](#cinematic-renderer--particles).
- **World, audio & export:** Sponge `.schem` v2/v3 and structure `.nbt` import, biome tint presets (Plains/Desert/Taiga/Cherry Grove/Swamp), timeline audio import (WAV/MP3) with waveform and playback sync, PNG sequence ZIP export, and CLI `export mp4` via ffmpeg. See [World Import, Audio & Export](#world-import-audio--export).
- **Resource packs:** 5 built-in presets, zip/folder import, 16/32/64 px tiles with nearest resampling, `.mcmeta` animated strips cycled at runtime, legacy `terrain.png` fallback, entity/model query helpers, and live atlas hot-swap with zero scene reload. See [Resource Packs](#resource-packs).
- **Export:** PNG (current frame), PNG sequence ZIP (store-only, `frame_0000.png`), WebM video (full `durationFrames`; WebCodecs VP8/VP9 plus custom muxer with Cues, cancel; MediaRecorder fallback), and CLI H.264 MP4 stitching via ffmpeg.
- **Live Reload:** WebSocket updates with atomic writes and `baseRevision` optimistic concurrency.

---

## Minecraft Parity Phases 1–8 (Implemented)

Detailed engineering notes, API lists, conventions and verification results are in `docs/PARITY-REPORT.md`. `schemaVersion 2` is specified in `docs/SCHEMA-V2.md`.

### Rendering: Chunked Voxel Pipeline

- **Mesher:** Pure, WebGL-free `VoxelWorldMesher` partitions sparse blocks into 16×16×16 chunks, emits only exposed faces, and classifies blocks into **opaque**, **cutout**, **translucent** and **emissive** layers. Faces between same-layer translucent/cutout blocks are culled; opaque/cutout boundaries are kept. A 10,000-block solid cube meshes to **5,600 triangles / 2,800 quads** across 8 chunk-layer meshes (down from the old 21,072-triangle baseline).
- **Incremental updates:** `updateScene(scene)` rebuilds only chunks whose blocks changed (plus the adjacent chunk for boundary edits), preserves untouched mesh identities, and skips work when nothing changed. A single-block edit in a 10k-block world measures ~1.1 ms median in the reference environment (test threshold `< 2 ms`, host-load dependent; observed 1.6–2.3 ms on this workstation).
- **Block shapes:** Declarative shape registry covers cubes, slabs (bottom/top/double), stairs (facing/half/shape inner/outer), fences and walls (neighbor-connected), doors and trapdoors (open/hinge/facing), torches and lanterns (floor/wall/hanging), double-sided cross plants, directional logs/furnaces with prop-driven front faces, and water with per-level surface heights. Shapes can contribute box lists and cross quads; unknown blocks fall back to a full cube.
- **Lighting:** Deterministic dense-grid dual **sky + block light BFS** with levels 0..15. Sky columns + 6-neighbor BFS, attenuation through leaves (1), water (2) and glass (0); emitters include glowstone/lava/sea lantern/shroomlight (15), lit redstone lamps (15), and torches/lanterns (14). Directional face shading, smooth per-vertex AO, AO-based quad diagonal flip, and **day / sunset / night / studio** lightmap presets are sampled per vertex.
- **Picking:** Amanatides–Woo **DDA** ray marching plus `pickShapeVoxel`, which intersects each cell's declarative shape boxes (slabs, stairs, thin panels, torches, etc.); cross plants and empty-box shapes fall back to a full-cell target. Both pure functions are exported for tests/tools.
- **Renderer integration:** Chunks are uploaded as per-chunk `BufferGeometry` sharing one `ShaderMaterial` per layer; geometry/material/atlas resources are disposed explicitly. Block highlight and Place ghost remain reusable meshes.

### Characters, Schema v2 and Mob Rigs

- **Steve layers:** 64×64 skins split into base and **outer overlay** faces; the outer layer is rendered as inflated overlay meshes (`OVERLAY_INFLATE = 0.0625`). `setSteveSkinTexture` updates base + overlay materials.
- **Variants:** Classic (0.25-wide arms) vs **slim/Alex** (0.1875-wide arms); `setSteveVariant` swaps arm geometry and overlay widths, and UVs are remapped for slim arms. `Alex` defaults to slim.
- **Legacy skins:** `detectLegacySkin(64, 32)` and `upgradeLegacySkinPixels` copy the top half and mirror right limbs into the modern left-limb regions (standard 64×32 → 64×64 upgrade).
- **Capes / elytra:** `setCapeMode("none" | "cape" | "elytra")` creates/swaps/removes a textured cape or elytra; `updateSteveCapeSway` applies deterministic damped sway driven by movement speed and relaxes back to rest.
- **Mob rigs:** `createEntityGroup` / `updateEntityGroupFromEvaluated` render rig parts for **creeper, villager, enderman, spider (8 legs), pig, cow, chicken** plus Steve/Alex, with procedural textures and face details. The UI **Companion** selector previews any mob kind (with position/yaw controls) alongside the existing Steve presets; **Cape** selector exposes none/cape/elytra.
- **Schema v2 (multi-entity):** `packages/core` adds `SceneV2`, `EntityDef`, entity rigs, entity/camera tracks, strict `validateSceneV2`, `evaluateSceneV2` / `evaluateValidatedSceneV2`, and `upgradeSceneV1ToV2`. CLI adds `scene upgrade-v2` and `entity add/list/remove/kf set`; `validate`/`eval` accept v1 or v2. See `docs/SCHEMA-V2.md`.
- **UI scope:** The browser viewport still renders `schemaVersion 1` scenes; schema v2 is fully supported in core/CLI and mobs appear in the UI as client-side companion previews, not serialized scene entities.

### Deterministic Simulation

- **Physics (`packages/core/src/physics.ts`):** Fixed **20 TPS** (`dt = 1/20`), gravity **-32 blocks/s²**, jump velocity **8.4**, player AABB **0.6 × 1.8 × 0.6** (half-width 0.3), max step-up **0.6**, air drag 0.98, ground friction 0.6, ice friction 0.98, walk 4.317 / sprint 5.612 / sneak 1.3 blocks/s. Swept AABB collision with axis-separated slide, shape-aware collision boxes (`getBlockCollisionBoxes` for slabs/stairs/doors/trapdoors/fences/walls/fluids/plants), water gravity/drag + swim-up + enter/splash/exit events, knockback impulses, and `bakePhysicsToKeyframes` (waypoint walks, input spans, jump ticks, yaw, knockback) that produces valid `steve.*` keyframes + landing bob.
- **Fluids (`packages/core/src/fluids.ts`):** **Water updates every 5 game ticks; lava every 30**. Spread distance **7** for water and for lava in the Nether; lava **3** in the Overworld. Falling columns keep the level above and don't spread while unsupported. Downhill searching restricts flow to the shortest drop within **4 cells** when one exists. New water cells with 2 adjacent sources over a solid block become sources (infinite water; never lava). Reactions: lava source + water → obsidian, flowing lava + water → cobblestone, water source under falling lava → stone. Emits snapshots, `flow`/`infinite_source`/`reaction` events, entity effects and flow vectors; `applySnapshot(i)` reconstructs tick i deterministically.
- **Redstone (`packages/core/src/redstone.ts`):** 10 redstone ticks/s (0.1 s), default 40 ticks. Power **0..15**; wires inject at 15 from strong sources/torches/powered repeater fronts and decay by 1 per wire step (horizontal ± diagonal up/down climb); solid opaque blocks cut wire propagation. Sources: redstone block, lever/button/pressure plate (15), lit torch (15). Torch is an inverter with **1-tick** delay and burnout after **> 8 toggles within 20 ticks** for **20 ticks**. Repeater is a directional diode with prop `delay` clamped **1..4** redstone ticks. Lamps/doors/trapdoors react immediately in-tick; pistons extend/retract after **1 tick**, push at most **12** blocks, and sticky pistons pull one block back. TNT ignites on power (block removed, `tnt_ignited`) and emits `tnt_exploded` after **40 ticks** (radius 4, no block destruction). Button auto-release **10 ticks**. Snapshots hold sorted block ops with `applySnapshot(i)`.
- **CLI:** `mc-anim physics bake <file> --start <x,y,z> [--start-velocity] [--start-yaw] [--start-frame] [--duration-ticks] [--waypoint ...] [--jump-tick ...] [--knockback tick:x,y,z] [--walk-speed] [--sprint-speed] [--json]` bakes a path; `mc-anim fluid simulate <file> [--max-ticks] [--dimension overworld|nether] [--apply] [--json]`; `mc-anim redstone simulate <file> [--max-ticks] [--input <tick:x,y,z:toggle|press|release>]... [--apply] [--json]`. Without `--apply`, simulate commands leave the scene file untouched.
- **UI:** Inspector **Physics & Simulation** section provides **Bake Physics Walk** (reuses Walk Animator From/To/Speed/Start Frame), **Apply Fluid Sim** (1–200 game ticks), and **Apply Redstone Sim** (1–100 redstone ticks), each enqueued as a single atomic batch operation with a summary note.

### Cinematic Renderer & Particles

- **Point lights:** `collectEmissiveBlocks` detects emissive blocks (glowstone, lava, sea lantern, shroomlight, lit redstone lamps, torches/lanterns at level 14 with warm/soul colors); `createPointLightPool` maintains **8** nearest to the camera (distance 9, decay 2) with deterministic torch flicker.
- **Shadows:** Cinematic directional shadow map is 1024² PCF-soft, with `computeShadowFocusSpan(cameraDistance)` clamped to **14..28** blocks (`distance * 0.75 + 6`) so shadows stay tight. **Contact shadows** use a procedural radial-alpha texture under characters.
- **Water:** Voxel fragment shader adds depth-based shallow/deep tint, Fresnel sky reflection, alpha variation, and animated ripple normal perturbation (`uTime`, `uWaterRipple`).
- **Particles:** Pure deterministic `ParticleSystem` (Mulberry32 seed, default pool 512) with kinds `flame`, `smoke`, `debris`, `rain`, `snow`, `puff`, `ember`, `splash`. Torches emit flame/smoke; `spawnBlockBreak` samples atlas tile colors for debris; weather `clear|rain|snow` spawns around the camera; `spawnExplosion` emits puff/ember; `spawnWaterSplash` emits splash. Rendering uses an instanced particle pool.
- **UI selects:** **Weather** (clear/rain/snow), **Biome** (Plains/Desert/Taiga/Cherry Grove/Swamp), and **Cape** (none/cape/elytra).
- **Renderer API additions:** `setWeather`/`getWeather`, `setBiome`/`getBiome`, `setCapeMode`, `setCompanion` (mobs + skins), `spawnBlockBreak`, `spawnExplosion`, `spawnWaterSplash`, resource-pack methods (below). Pure helpers exported from `@minecraft-animation-engine/renderer-three`: `collectEmissiveBlocks`, `selectNearestEmissiveBlocks`, `createPointLightPool`, `getTorchFlicker`, `createContactShadowPixels`, `computeShadowFocusSpan`, `createCinematicPipeline`, `ParticleSystem`, `createParticlePool`, biome helpers (`BIOME_PRESET_LIST`, `getBiomeTint`, `getBlockBiomeTint`, `applyBiomeTintToColor`), and voxel/shape/lighting/picking helpers.

### World Import, Audio & Export

- **Schematic import:** `mc-anim import <schematic-file> <out-scene> [--origin <x,y,z>] [--fps <int>] [--duration-frames <int>] [--force] [--json]` parses gzipped or raw NBT for **Sponge `.schem` v2/v3** (palette + `BlockData`, palette property strings) and vanilla **structure `.nbt`** (size + palette + blocks with `Properties`). Sparse blocks are emitted with palette props; `minecraft:air` is skipped. Limits: NBT depth ≤ **512**, each axis ≤ **4096**, volume ≤ **1,000,000**, structure block count ≤ **1,000,000**; malformed/truncated data and duplicate/malformed properties are rejected without writing output; existing output requires `--force`.
- **Biome tints:** Five presets — **Plains, Desert, Taiga, Cherry Grove, Swamp** — multiply grass (`grass_block`/`grass_path`), `*_leaves`, and `water` colors in the mesher; switching biome re-tints without changing geometry semantics.
- **Timeline audio:** The UI can import a WAV/MP3 track via Web Audio `decodeAudioData`, draws waveform peaks on a canvas, and syncs playback position to `frame / fps` (play/pause/loop/scrub); audio is client-side only (not persisted in the scene, not included in WebM/MP4 export).
- **PNG sequence ZIP:** The UI exports all `durationFrames` as cinematic-rendered PNGs packed into a **store-only (uncompressed) ZIP** with entry names `frame_0000.png` … (`createZipStore`; supports ≤ 65,535 entries and < 4 GiB). Export is cancellable.
- **MP4 export:** `mc-anim export mp4 --frames <dir> --fps <num> --out <file> [--pattern <printf-pattern>] [--crf <0..51>] [--ffmpeg <path>] [--json]` verifies frame 0 exists, then runs `ffmpeg -framerate <fps> -i <pattern> -c:v libx264 -pix_fmt yuv420p -crf 18 ...`. Default pattern `frame_%04d.png`, default CRF 18. Requires `ffmpeg` on PATH or `--ffmpeg`.
- **Browser smoke:** `npm run test:browser` still covers the original load / playback / scrub DOM identity / timeline drag / WebM export checks only; the newer parity controls are present in the UI but are not automatically exercised by that script.

### Resource Packs

- **Built-in presets:** `default`, `faithful32`, `barebones`, `medieval`, `retro_alpha` (generated deterministically as a 128×128 8×8 tile atlas or nearest-upscaled 32/64 tile atlas; transparency preserved).
- **Zip/folder import:** `parseResourcePackZip` (fflate `unzipSync`) and `parseResourcePackFiles` accept a pack with `pack.mcmeta`, `pack.txt`, or a legacy `terrain.png`; wrapper directories are stripped, `assets/minecraft/textures/block/<name>.png` is mapped to logical atlas tiles by candidate block names, and unsupported/malformed packs fail with clear errors.
- **Resampling:** Supported block texture widths are **16, 32, 64** (square or vertical animation strip). The atlas tile size follows the first matched texture; other textures are nearest-resampled into that tile size. Default tiles are nearest-upscaled for larger tile sizes.
- **Animations:** Vertical strips with a `<texture>.png.mcmeta` animation object (or plain strips without mcmeta) are decoded into per-frame buffers; `frametime` is converted at 50 ms/tick (default 100 ms) and `frames` index lists are honored. The renderer cycles the runtime atlas every 50 ms into the existing texture buffer.
- **Legacy fallback:** When no modern `textures/block` textures exist but legacy `terrain.png` (16×16 grid) is present, a best-effort index mapping fills compatible tiles and keeps defaults for the rest.
- **Entity/model helpers:** `getResourcePackEntityTexture(pack, name)` retrieves preserved entity PNG bytes; `getResourcePackBlockModelOverrides(pack)` lists preserved blockstate/model JSON paths. Neither is interpreted by the renderer.
- **Live UI hot-swap:** A **Resource Pack** dropdown plus zip/folder import buttons swap the runtime atlas and material uniforms in place with **zero scene reload**; the select label shows matched tiles / pack source. Errors surface in the banner without breaking the scene.
- **Limitations:** Adam7-interlaced PNGs are rejected; per-frame `mcmeta` `time` overrides are ignored (global `frametime` only); blockstate/model JSON is not interpreted geometrically; entity textures are preserved for lookup but not rendered (mobs/Steve keep engine textures); unsupported tile widths or non-square/non-strip dimensions are rejected.

### CLI Quick Reference (v2 / Parity Additions)

```bash
mc-anim scene upgrade-v2 <file> [--json]
mc-anim entity add <file> --id <id> --kind <kind> [--pos <x,y,z>] [--skin <skin>] [--held-item <item>] [--expression <expr>] [--cape <none|cape|elytra>] [--variant <classic|slim>] [--json]
mc-anim entity list <file> [--json]
mc-anim entity remove <file> --id <id> [--json]
mc-anim entity kf set <file> --id <id> --part <partId> <pos|rot> --frame <n> --value <x,y,z> [--easing <mode>] [--json]
mc-anim physics bake <file> --start <x,y,z> [--duration-ticks <int>] [--waypoint <x,y,z>]... [--jump-tick <int>]... [--knockback <tick:x,y,z>]... [--json]
mc-anim fluid simulate <file> [--max-ticks <int>] [--dimension <overworld|nether>] [--apply] [--json]
mc-anim redstone simulate <file> [--max-ticks <int>] [--input <tick:x,y,z:toggle|press|release>]... [--apply] [--json]
mc-anim import <schematic-file> <out-scene> [--origin <x,y,z>] [--fps <int>] [--duration-frames <int>] [--force] [--json]
mc-anim export mp4 --frames <dir> --fps <num> --out <file> [--pattern <printf-pattern>] [--crf <0..51>] [--ffmpeg <path>] [--json]
```

`schemaVersion 2` scenes accept `validate` and `eval`; v1-only mutating commands (`block`, `kf`, `camera`, `apply`, `serve` edits) reject v2 files with a clear error, and `entity`/`scene upgrade-v2` require v2 (use `scene upgrade-v2` first). See `docs/SCHEMA-V2.md`.

## Known Tradeoffs & Limitations

- `mc-anim serve` reads and hashes the scene file on every `POST /api/ops` for pre-op reconciliation (simple and safe, O(file size) per edit).
- Invalid or unreadable disk files cause `409` responses until fixed; the server does not silently overwrite them.
- `world.meta.originOffset` is reserved/frozen v1 metadata with no runtime transform effect.
- WebCodecs export is GPU-dependent in wall-clock speed; output is video-only (no audio) with no SeekHead (Cues seek index only). The MediaRecorder fallback is real-time and non-deterministic. In both cases the encoded video has the configured logical frame count/duration.
- The renderer validates the full scene once per `setScene`; per-frame evaluation uses `evaluateValidatedScene` to skip re-validation.
- Multi-segment walk yaw turns happen over 1 frame immediately after each corner.
- `npm run test:browser` requires a built UI and local Chrome/Chromium; WebM codec/frame assertions additionally need `ffprobe`/`ffmpeg`. New parity controls are not yet covered by the automated browser smoke test.
- **Partial shapes:** faces of shape blocks (slabs, stairs, fences, walls, doors, etc.) are not mutually culled against neighboring partial shapes — only full-cube face culling is applied, so hidden internal faces may still be emitted.
- **Interior lighting approximation:** sky/block light is a padded dense-grid BFS around occupied blocks; fully enclosed dark volumes and very large worlds may differ from Minecraft's chunk-column light engine.
- **Picking fallback:** cross plants and shapes with no boxes are picked as full cells; thin wall-mounted shapes use their boxes but ray precision is limited to the cell grid.
- **Voxel/lighting/picking, physics/fluids/redstone, mob rigs and particle simulation are tested in Node.js (pure logic) rather than headless WebGL**; real GPU rendering, shader compilation and FPS remain manual browser checks on target hardware.
- **MP4 export requires ffmpeg** on PATH (or `--ffmpeg`); the real-encode test is skipped when ffmpeg is absent. Exported WebM/MP4 are video-only.
- **Schema v2 is not rendered by the browser UI:** renderer/UI continue to consume v1 scenes; mob companions are client-side previews only.
- **Resource packs:** Adam7 PNG is rejected; per-frame `mcmeta` `time` is ignored; blockstate/model JSON is not interpreted geometrically; entity textures are preserved/queryable but not rendered; only block texture names known to the logical atlas are mapped.
- **Schematic import:** capped at 1,000,000 volume/blocks and 4096 per axis; only Sponge `.schem` v2/v3 and structure `.nbt` formats are supported (no Anvil/world import).
- **Simulation determinism is tick-based and simplified:** fluids and redstone use the engine's documented simplified rules (e.g. no block-entity order/random ticks, TNT explosion does not destroy blocks, redstone has no strong-power-through-block chain). See `docs/PARITY-REPORT.md` and source headers.
- **Audio is client-side only:** imported audio plays in the browser timeline and is not persisted, exported, or included in WebM/MP4; MP3 export is not implemented.
- **Single-block incremental update timing** is host-dependent (test asserts median `< 2 ms`; the reference measurement is ~1.1 ms).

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

## New Parity UI Controls

The built editor now also exposes: **Weather** (clear/rain/snow), **Biome**, **Resource Pack** (presets + zip/folder import), **Cape**, **Companion** mob presets, timeline **Import Audio** with waveform, **PNG Sequence** ZIP export, and the Inspector **Physics & Simulation** section (Bake Physics Walk / Apply Fluid Sim / Apply Redstone Sim). These controls are manual-check items; the automated `test:browser` smoke only covers the older v1 flow.

## Manual Acceptance Checklist (Windows)

1. **Block Editing & Undo/Redo:** Press `2`, hover a block face (verify green ghost preview), click to place, press `Ctrl+Z` (block disappears) and `Ctrl+Y` (block returns). Press `Alt+Click` on a block to quick-remove.
2. **Orbit vs. Click:** In **Place** mode (`2`), click-drag to orbit across blocks — verify no block is placed.
3. **Steve & Timeline Editing:** Press `1`, click Steve's head (highlights & opens Inspector), scrub to frame `20`, adjust `Y` rotation, press `Enter` or click **Set Keyframe**, drag the diamond horizontally to frame `35`, then drag onto an occupied frame and confirm the warning banner rejects it without overwriting.
4. **Selection Reconciliation on External Reload:** Select a block in the browser, then remove that exact block from Terminal 2 via `mc-anim block remove ...` — verify the selection box disappears and the Inspector clears cleanly.
5. **External Edit & Undo Safety:** Make a GUI edit (confirm Undo enabled), then run a CLI edit in Terminal 2 — verify the browser updates immediately and Undo clears with an external-update notice.
6. **Invalid JSON Recovery:** Temporarily corrupt `demo-serve.scene.json` (e.g. truncate it) — verify the browser shows an error banner while retaining the last valid scene; API POSTs return `409` without overwriting the file. Restore valid JSON and confirm automatic Live Reload recovery.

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

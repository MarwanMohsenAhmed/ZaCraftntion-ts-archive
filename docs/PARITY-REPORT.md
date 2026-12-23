# Minecraft Parity Phases 1–8 — Implementation Report

Status: all eight parity phases are implemented on top of the frozen v1 engine. This report summarizes the phases, the main files/APIs added, the verification observed during this documentation pass, the design conventions that matter for future work, and the remaining limitations. `docs/SCHEMA-V2.md` covers the v2 schema in detail; `README.md` is the user-facing feature guide.

## 1. Phase-by-Phase Summary

| Phase | Area | Outcome |
| --- | --- | --- |
| 1 | Chunked voxel rendering | Pure `VoxelWorldMesher` (16×16×16 chunks, face culling, opaque/cutout/translucent/emissive layers, shared per-layer shader materials). 10k solid block cube meshes to 5,600 triangles / 2,800 quads across 8 chunk-layer meshes. |
| 2 | Block shapes, lighting, picking, incremental updates | Declarative shape registry (slabs, stairs, fences, walls, doors, trapdoors, torches, lanterns, cross plants, directional blocks, water heights); dual sky/block light BFS 0..15 with AO/directional shade/lightmap presets; DDA + shape-aware picking; dirty-chunk incremental `updateScene` with mesh identity preservation. |
| 3 | Characters, mob rigs, `schemaVersion 2` | 64×64 skin base + outer overlay layer, Alex slim arms, legacy 64×32 upgrade, capes/elytra with damped sway, mob rigs (creeper/villager/enderman/spider/pig/cow/chicken), strict v2 multi-entity core schema/evaluator + `scene upgrade-v2` / `entity` CLI, UI mob companions and cape selector. |
| 4 | Deterministic simulation core | Physics stepper + collision shapes + walk baker; water/lava fluid cellular automaton with reactions and snapshots; redstone power/inverter/repeater/piston/TNT simulator with snapshots and events. |
| 5 | Simulation CLI & UI | `physics bake`, `fluid simulate`, `redstone simulate`; Inspector Physics & Simulation section (Bake Physics Walk, Apply Fluid Sim, Apply Redstone Sim) enqueued as atomic batch ops. |
| 6 (6A/6B) | Cinematic renderer & particles | 8-light nearest emissive point-light pool, 1024² PCF shadow with tight focus span, procedural contact shadows, water depth tint/Fresnel/ripple, deterministic instanced particles (flame/smoke/debris/rain/snow/puff/ember/splash), weather/biome/cape UI selects. |
| 7 | World import, biomes, audio, export | Sponge `.schem` v2/v3 + structure `.nbt` import (limits/indexing), 5 biome tint presets, timeline audio import (WAV/MP3) + waveform + playback sync, PNG sequence store-only ZIP (`frame_0000.png`), CLI `export mp4` via ffmpeg. |
| 8 | Resource packs | 5 built-in presets; zip/folder import; 16/32/64 tile resampling; `.mcmeta` animated strips cycled at runtime; legacy `terrain.png` fallback; entity/model query helpers; live atlas hot-swap with zero scene reload; UI dropdown + zip/folder import. |

## 2. Files and Public APIs Added

### `packages/core` (zero runtime dependencies retained)

- `collisionShapes.ts`: `getBlockCollisionBoxes`, `CollisionBox` — slab/stair/door/trapdoor/fence/wall/plant/fluid-aware collision boxes.
- `physics.ts`: `PHYSICS_TICK_RATE`, `PHYSICS_GRAVITY`, `PHYSICS_JUMP_SPEED`, `PHYSICS_STEP_HEIGHT`, `PLAYER_WIDTH/HEIGHT/HALF_WIDTH`, drag/friction/speed constants, `createPhysicsWorld`, `createPhysicsWorldFromLookup`, `stepPhysics`, `applyKnockback`, `bakePhysicsToKeyframes`, `PhysicsWorld`, `PlayerState`, `PhysicsEvent`.
- `fluids.ts`: `simulateFluids`, `extractFluidGrid`, `getFluidEntityEffects`, `getFluidFlowVector`, `fluidKey`, tick/interval/spread constants, `FluidSimulationResult`, `FluidSnapshot`, `FluidEvent`.
- `redstone.ts`: `computeRedstonePower`, `createRedstonePowerState`, `simulateRedstone`, `getRedstoneComponentKind`, `redstoneKey`, timing constants, `RedstoneSimulationResult`, `RedstoneSnapshot`, `RedstoneEvent`.
- `entityRigs.ts`: `ENTITY_KINDS`, `ENTITY_SKIN_PRESETS`, `ENTITY_VARIANTS`, `ENTITY_CAPES`, `RIG_TYPES`, `createEntityRig`, `cloneEntityRig`.
- `v2.ts`: `SceneV2`, `EntityDef`, `validateSceneV2`, `evaluateSceneV2`, `evaluateValidatedSceneV2`, `createDefaultSceneV2`, `cloneSceneV2`, `upgradeSceneV1ToV2`, `getEntityTargetPaths`.

### `packages/renderer-three`

- `voxelMesher.ts`: `VOXEL_CHUNK_SIZE`, `VoxelWorldMesher`, `buildChunkedVoxelMesh`, `buildVoxelLookup`, `isOpaqueVoxel`, `voxelKey`; per-chunk `positions/normals/uvs/lights/shades/tints/indices`.
- `blockShapes.ts`: `ShapeKind`, `getBlockShapeKind`, `getBlockShapeModel`, `isShapeBlock`, `ShapeBox`, `ShapeCrossQuad`, `NeighborQuery`.
- `voxelLighting.ts`: `computeWorldLighting`, `computeVertexAO`, `getFaceDirectionalShade`, `shouldFlipQuadDiagonal`, `getLightmapRgb`, `LightPreset`.
- `voxelPicker.ts`: `pickVoxel` (DDA), `pickShapeVoxel` (shape boxes, full-cell fallback).
- `voxelMaterial.ts`: shared per-layer shader material with lightmap uniforms, water depth/Fresnel/ripple, `createChunkGeometry`.
- `steveSkin.ts` / `steve.ts`: overlay UV rects, `setSteveVariant`, `detectLegacySkin`, `upgradeLegacySkinPixels`, `setSteveCapeMode`, `updateSteveCapeSway`, `createSteveGroup` options.
- `characterSkins.ts`, `mobRigs.ts`: `CHARACTER_SKIN_LIST`, `createEntityGroup`, `updateEntityGroupFromEvaluated`, `disposeEntityGroup`, `MOB_KIND_LIST`, `isMobKind`, `isEntityKind`.
- `pointLights.ts`: `collectEmissiveBlocks`, `selectNearestEmissiveBlocks`, `createPointLightPool`, `getTorchFlicker`, `createContactShadowPixels`.
- `cinematic.ts`: `createCinematicPipeline`, `computeShadowFocusSpan`, `SHADOW_FOCUS_SPAN_MIN/MAX`, `MINECRAFT_GRADE_SHADER`.
- `particles.ts`: `ParticleSystem`, `createParticlePool`, `ParticleKind`, `WeatherMode`.
- `biomes.ts`: `BIOME_PRESET_LIST`, `BIOME_PRESET_LABELS`, `getBiomeTint`, `getBlockBiomeTint`, `applyBiomeTintToColor`.
- `resourcePack.ts`: `RESOURCE_PACK_PRESET_LIST`, `RESOURCE_PACK_PRESET_LABELS`, `generatePresetAtlas`, `parseResourcePackZip`, `parseResourcePackFiles`, `buildAtlasFromResourcePack`, `applyAtlasAnimations`, `getAtlasAnimationFramePixels`, `getResourcePackEntityTexture`, `getResourcePackBlockModelOverrides`.
- `png.ts`: pure PNG decoder (`decodePng`, non-interlaced, all five filters, 8-bit color types/palette+tRNS).
- `renderer.ts`: `createRuntimeAtlasTexture`; `SceneRenderer` additions — `setWeather/getWeather`, `setBiome/getBiome`, `setResourcePackPreset`, `setResourcePackZip`, `setResourcePackFiles`, `getResourcePackInfo`, `spawnBlockBreak`, `spawnExplosion`, `spawnWaterSplash`, mob-capable `setCompanion`.

### `packages/cli`

- `schematic.ts`: pure NBT reader, `parseNbt`, Sponge `.schem` v2/v3 and vanilla structure `.nbt` conversion (`parseSchematic` / `ImportedSchematic`).
- `videoExport.ts`: `buildFfmpegArgs`, `parseFramePattern`, `runFfmpeg` (H.264/yuv420p, `shell: false`).
- `commands.ts` / `help.ts` / `parser.ts`: `scene upgrade-v2`, `entity add/list/remove/kf set`, `physics bake`, `fluid simulate`, `redstone simulate`, `import`, `export mp4`; `validate`/`eval` auto-detect schema version; clear v1/v2 version guards.

### `packages/ui`

- Inspector Physics & Simulation section and simulation model helpers (`parseSimulationTicks`, `formatBakeSummary`, `formatSimSummary`, `summarizeRedstoneEvents`).
- Timeline audio track (`audioWaveform.ts`: `computeWaveformPeaks`, `frameToAudioOffsetSeconds`, `formatAudioTime`) wired to Web Audio decode/playback.
- PNG sequence ZIP export (`zipStore.ts`: store-only ZIP, CRC32, entry/4 GiB guards, `frame_0000.png` naming).
- Resource pack dropdown + zip/folder file inputs with live hot-swap and status labels (`resourcePackModel.ts`).
- Companion mob/Steve preview selector, cape selector, weather/biome selects.

## 3. Verification Observed

Environment: Windows 10 x64, Node.js/npm workspaces, vitest 2.1.9.

| Command | Result | Details |
| --- | --- | --- |
| `npm --workspace=@minecraft-animation-engine/core run test` | PASS | 140/140 tests (6 files): boundaries 2, core 43, v2 18, fluids 16, physics 29, redstone 32 |
| `npm --workspace=@minecraft-animation-engine/renderer-three run test` | PASS (rerun) | 188/188 tests (14 files); see timing note below |
| `npm --workspace=@minecraft-animation-engine/cli run test` | PASS | 46/46 tests (7 files) including schematic import, MP4 arg/encode, simulation commands, v2 CLI, serve/hardening/freeze |
| `npm --workspace=@minecraft-animation-engine/ui run test` | PASS | 76/76 tests (11 files) including simulation model, audio waveform, ZIP store, resource-pack model, editor/model suites |
| **Total** | **450/450 tests across 38 files** | core 140 (6), renderer-three 188 (14), cli 46 (7), ui 76 (11) |

**Timing note:** the first `npm run test` invocation failed one renderer-three test — `updates a single block in a 10k-block world quickly` logged median **2.26 ms** against its `< 2 ms` assertion (root script stops at the first failing workspace). An immediate rerun of renderer-three passed **188/188** with median **1.58 ms** (min 1.54, max 2.33), and a subsequent full root `npm run test` passed all four workspaces (450/450). The test is a wall-clock timing guard and is host-load dependent; the reference measurement quoted in the feature docs is ~1.1 ms.

Measured test log metrics:
- 10k solid block cube: **5,600 triangles, 2,800 quads across 8 chunk-layer meshes** (old baseline 21,072 triangles).
- Single-block incremental update in the 10k world: **median 1.58 ms** on the passing run (threshold `< 2 ms`; reference ~1.1 ms).
- 2,000-block layered `InstancedMesh` logic build (Node.js, **not** GPU-memory proof): **10.14 ms** in this run.

Not run by this documentation pass (per scope): `npm run build` and `npm run test:browser`. The browser smoke script is opt-in, requires a built UI + local Chrome/Chromium, and continues to exercise the original v1 flow (load, playback/scrub DOM identity, timeline keyframe drag, WebM export cancel/real export); the new parity UI controls are present but not automated there.

## 4. Design Conventions

### Voxel meshing and lighting

- Chunk grid **16×16×16**; faces emitted only when the neighbor cannot hide them. Render layers: `opaque`, `cutout`, `translucent`, `emissive`; opaque/emissive occlude neighbors and block light, cutout/translucent do not. Same-layer cutout/translucent internal faces are culled; opaque↔cutout boundaries are kept.
- Vertex attributes carry position, normal, UV (half-texel inset), sky/block light (`lights`), AO/shading (`shades`) and tint (`tints`); quads flip diagonal based on AO sums (`shouldFlipQuadDiagonal`).
- Lighting grid is dense around all non-air blocks padded by 1 cell. Sky light starts at 15 in open columns, attenuates through leaves (1) and water (2), not glass; block emitters: glowstone/lava/sea lantern/shroomlight/lit redstone lamp = 15, torches/lanterns = 14. Both propagate via 6-neighbor BFS, levels 0..15.
- Incremental updates rebuild only chunks touched by changed block coordinates (including adjacent chunk on a boundary) and do a full rebuild when a palette entry's render layer or lighting signature changes; untouched chunks keep object identity. Lighting is reused when the lighting signature (all block lighting properties) is unchanged.
- Shape registry local space is `[0,1]^3`, `+X = east, +Y = up, +Z = south/front`; Minecraft facing north = `-Z`, south = `+Z`, east = `+X`, west = `-X`. Water surface recedes to 0.875 at full level and scales with level.
- Picking uses Amanatides–Woo DDA on the occupied grid; `pickShapeVoxel` additionally tests shape boxes and falls back to the full cell for cross/empty-box shapes.

### Simulation timings

- **Physics:** fixed 20 TPS (`dt = 0.05 s`), gravity `-32` blocks/s², jump `8.4`, air drag `0.98`, ground friction `0.6`, ice friction `0.98`, walk/sprint/sneak `4.317 / 5.612 / 1.3` blocks/s, player AABB `0.6 × 1.8 × 0.6`, step height `0.6`. Swept AABB solver, axis-separated sliding, water gravity reduction + drag + swim-up + enter/splash/exit events, impulse knockback. Walk baking emits `steve.root.pos` + limb `steve.*.rot` keyframes with landing bob.
- **Fluids (20 game ticks/s):** water updates every **5** ticks, lava every **30**. Spread distance **7** for water; lava **3** in Overworld, **7** in Nether. Level 0 = source, 1..7 = distance (serialized as `level` prop on flowing cells, `falling: "true"` on falling cells; sources carry no `level`). Falling columns keep the level above and do not spread while the cell below is empty/falling. Downhill BFS searches up to **4** cells and restricts spread to shortest drops when found. Infinite water: flowing water over solid with 2 adjacent sources becomes a source (never lava). Reactions (stable neighbor scan order: above, ±X, ±Z, below): lava source + water → obsidian; flowing lava + water → cobblestone; water source under falling lava → stone (lava cell kept). Snapshots hold sorted diff ops; `applySnapshot(i)` applies snapshots `0..i-1` to a fresh clone.
- **Redstone (10 redstone ticks/s, 0.1 s each; default 40 ticks):** power 0..15; strong sources/wires inject at 15; wire decays 1 per step and connects 4-neighbor plus diagonal up/down when climbing/stepping on support; solid opaque blocks cut wire propagation. Torch inverter delay **1 tick**; burnout after **> 8 toggles within 20 ticks**, forced unlit **20 ticks**. Repeater is a diode (outputs only to `pos + facing`), delay prop clamped **1..4** ticks. Lamp/door/trapdoor react immediately in-tick. Piston delay **1 tick**, max **12** pushed blocks, sticky pull-back of the nearest pushable block. Button auto-release **10 ticks**. TNT fuse **40 ticks**, blast radius 4, no block destruction. Inputs are ordered by `(tick, pos, action)`; snapshots store sorted block ops and `applySnapshot(i)` follows the fluid convention.

### Resource pack pixel orientation

- The atlas is an **8×8 logical tile grid** (64 tiles). Tile `rowFromTop = r` occupies data rows `(rows - 1 - r) * tileSize` .. `(rows - r) * tileSize - 1`. Within a tile, image row 0 (visual top) is stored at the **highest** data row of that tile because the runtime `DataTexture` is sampled with WebGL `flipY = false` (and `createRuntimeAtlasTexture` sets `flipY = false`, nearest filtering, no mipmaps, sRGB).
- `png.ts` decodes PNGs to standard top-down RGBA (`y = 0` = image top); `resourcePack.ts` converts into the bottom-up atlas orientation when writing tiles and animation frames. `AtlasAnimation.frames` each use the same per-tile orientation (frame row 0 = bottom image row), so a frame copies row-for-row into its tile region.
- Supported tile widths: **16, 32, 64**; height must equal width or a multiple (vertical strip). The atlas `tileSize` follows the first matched block texture; other textures are nearest-resampled to that size. Default/preset atlases are 16 px or nearest-upscaled to the tile size.
- Animation timing: `mcmeta.animation.frametime` is in Minecraft ticks (× 50 ms, default 2 ticks = 100 ms); `frames` entries may be integers or `{ "index": n }` (per-frame `time` is ignored). The renderer calls `applyAtlasAnimations(atlas, timeMs)` at most every 50 ms into the existing texture buffer.
- Legacy `terrain.png` fallback maps a subset of classic 16×16 grid indices into logical tiles; unmapped tiles keep default pixels.

### Determinism

- All simulation loops use fixed tick schedules and stable sort/scan orders; fluids/redstone emit sorted diff ops and deterministic event ordering.
- Particles use a seeded Mulberry32 PRNG (`DEFAULT_SEED = 0x9e3779b9`, pool default 512) and fixed emission rates.
- Emissive block collection is deduplicated and sorted by coordinate; point-light selection is by squared distance with coordinate tie-breaks.

## 5. Limitations

- Partial-shape faces are not mutually culled against neighboring partial shapes (full-cube face culling only).
- Interior lighting is a padded dense-grid BFS approximation, not Minecraft's chunk-column light engine; large/enclosed worlds may differ.
- Cross plants and box-less shapes pick as full cells.
- Node.js tests cover pure logic (mesher, lighting, shapes, picking, physics/fluids/redstone, rigs, particles, packs, ZIP); **no automated headless WebGL** proof of shader/GPU rendering or FPS. Real GPU behavior remains a manual browser check.
- Schema v2 is core/CLI only; the browser renderer/UI consume v1 scenes, and mob companions are client-side previews. `applyOp` remains v1-only.
- Schematic import is limited to Sponge `.schem` v2/v3 and structure `.nbt`, ≤ 1,000,000 volume/blocks and ≤ 4096 per axis; no Anvil/world import or greedy meshing.
- `export mp4` requires ffmpeg on PATH or `--ffmpeg`; real-encode tests skip when ffmpeg is absent. WebM/MP4 are video-only; audio is client-side and MP3 export is not implemented.
- Resource packs reject Adam7-interlaced PNGs, ignore per-frame `mcmeta` `time`, do not interpret blockstate/model JSON geometrically, and preserve/query entity textures without rendering them.
- Simulation models are simplified and deterministic by design: no random ticks, no block-entity ordering, no strong-power-through-block redstone chain, TNT does not destroy blocks, fluid/lava mechanics follow the documented engine rules rather than full Java edition behavior.
- Browser smoke (`npm run test:browser`) covers the older v1 flow only; new parity controls are not yet automated there.
- Single-block incremental update timing is host-load dependent (asserted `< 2 ms`; reference ~1.1 ms; observed 1.58 ms and one 2.26 ms flake on this workstation).

## 6. Cross-References

- `README.md` — user-facing feature overview, CLI quick reference, limitations.
- `docs/SCHEMA-V1.md` — frozen schemaVersion 1 contract.
- `docs/SCHEMA-V2.md` — schemaVersion 2 structure, validation, evaluation and entity CLI.
- `docs/V1-SPEC.md` — locked v1 architectural decisions + parity status pointer.
- `PHASE5-REPORT.md` — historical Phase 5 hardening report (with post-Phase-5 addendum).

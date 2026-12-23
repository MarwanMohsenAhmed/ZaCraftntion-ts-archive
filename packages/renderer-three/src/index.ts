// packages/renderer-three/src/index.ts
// Public API exports for @minecraft-animation-engine/renderer-three.

export {
  BLOCK_CENTER_OFFSET,
  KNOWN_BLOCK_COLORS,
  buildBlockInstanceData,
  getBlockColorHex,
  getBlockTextureTint,
  type BlockInstanceData,
} from "./blocks.js";

export {
  getTargetPathsForStevePart,
  isClickWithinThreshold,
  isSteveBodyPartId,
  resolveBlockInstanceHit,
  snapFaceNormal,
  type BlockInstanceEntry,
  type BlockPickHit,
  type EditorSelection,
  type PickResult,
  type SteveBodyPartId,
  type StevePickHit,
} from "./picking.js";

export {
  STEVE_MESH_PART_IDS,
  createSteveGroup,
  disposeSteveGroup,
  isSlimSkinPreset,
  setSteveCapeMode,
  setSteveExpression,
  setSteveHeldItem,
  setSteveSelectionHighlight,
  setSteveSkinPreset,
  setSteveSkinTexture,
  setSteveVariant,
  updateSteveCapeSway,
  updateSteveFromEvaluated,
  type CapeMode,
  type SteveCapeSwayOptions,
  type SteveGroupOptions,
  type SteveMeshPartId,
  type SteveModelVariant,
} from "./steve.js";

export {
  MOB_KIND_LIST,
  createEntityGroup,
  disposeEntityGroup,
  isEntityKind,
  isMobKind,
  updateEntityGroupFromEvaluated,
  type EntityGroupOptions,
  type MobKind,
} from "./mobRigs.js";

export {
  ATMOSPHERE_PRESETS,
  ATMOSPHERE_PRESET_LIST,
  applyAtmosphere,
  createCelestialMesh,
  type AtmosphereConfig,
  type AtmospherePreset,
} from "./atmosphere.js";

export {
  CHARACTER_SKIN_LIST,
  createCharacterSkinTexture,
  generateCharacterSkinPixels,
  type CharacterSkinPreset,
} from "./characterSkins.js";

export {
  FACE_EXPRESSION_LIST,
  HELD_ITEM_LIST,
  createExpressionOverlayTexture,
  createHeldItemGroup,
  disposeHeldItemGroup,
  type FaceExpression,
  type HeldItemId,
} from "./steveProps.js";

export {
  BLOCK_ATLAS_COLS,
  BLOCK_ATLAS_HEIGHT,
  BLOCK_ATLAS_ROWS,
  BLOCK_ATLAS_WIDTH,
  BLOCK_TILE_MAP,
  BLOCK_TILE_SIZE,
  FALLBACK_BLOCK_TILE_INDEX,
  configureBlockAtlasMaterial,
  createBlockAtlasTexture,
  generateBlockAtlasPixels,
  getBlockRenderLayer,
  getBlockTileMapping,
  hasBlockTexture,
  type BlockRenderLayer,
  type BlockTileMapping,
} from "./blockAtlas.js";

export {
  LEGACY_SKIN_HEIGHT,
  LEGACY_SKIN_WIDTH,
  STEVE_SKIN_FACE_RECTS,
  STEVE_SKIN_OVERLAY_FACE_RECTS,
  STEVE_SKIN_SIZE,
  applySteveSkinUVs,
  createDefaultSteveSkinTexture,
  detectLegacySkin,
  generateDefaultSteveSkinPixels,
  upgradeLegacySkinPixels,
  type SteveSkinLayer,
  type SteveSkinPartId,
} from "./steveSkin.js";

export {
  MINECRAFT_GRADE_SHADER,
  SHADOW_FOCUS_SPAN_MAX,
  SHADOW_FOCUS_SPAN_MIN,
  computeShadowFocusSpan,
  createCinematicPipeline,
  type CinematicGradeUniforms,
  type CinematicPipeline,
  type RenderQualityMode,
} from "./cinematic.js";

export {
  collectEmissiveBlocks,
  createContactShadowPixels,
  createPointLightPool,
  getTorchFlicker,
  selectNearestEmissiveBlocks,
  type EmissiveBlock,
  type PointLightPool,
} from "./pointLights.js";


export {
  getBlockShapeKind,
  getBlockShapeModel,
  isShapeBlock,
  type BlockFacing,
  type BlockShapeModel,
  type FrontFace,
  type NeighborBlock,
  type NeighborQuery,
  type ShapeBox,
  type ShapeCrossQuad,
  type ShapeKind,
  type ShapeTileMap,
} from "./blockShapes.js";

export {
  BIOME_PRESET_LABELS,
  BIOME_PRESET_LIST,
  applyBiomeTintToColor,
  getBiomeTint,
  getBlockBiomeTint,
  type BiomePreset,
  type BiomeTint,
} from "./biomes.js";

export {
  VOXEL_CHUNK_SIZE,
  VoxelWorldMesher,
  buildChunkedVoxelMesh,
  buildVoxelLookup,
  isOpaqueVoxel,
  voxelKey,
  type ChunkMeshData,
  type VoxelBlockInfo,
  type VoxelMeshResult,
  type VoxelSceneUpdate,
} from "./voxelMesher.js";

export {
  pickShapeVoxel,
  pickVoxel,
  type VoxelPickResult,
} from "./voxelPicker.js";

export {
  applyLightmapToMaterial,
  createChunkGeometry,
  createVoxelMaterial,
  getVoxelMaterialUniforms,
  type VoxelMaterialUniforms,
} from "./voxelMaterial.js";

export {
  ParticleSystem,
  createParticlePool,
  type Particle,
  type ParticleAccumulators,
  type ParticleKind,
  type ParticlePool,
  type ParticleSystemOptions,
  type WeatherMode,
} from "./particles.js";

export {
  computeVertexAO,
  computeWorldLighting,
  getFaceDirectionalShade,
  getLightmapRgb,
  type LightPreset,
  type WorldLighting,
} from "./voxelLighting.js";

export {
  createRuntimeAtlasTexture,
  createSceneRenderer,
  type CameraMode,
  type CompanionOptions,
  type HoverPreviewOptions,
  type LivePlayerPose,
  type RendererStats,
  type ResourcePackInfo,
  type SceneRenderer,
  type SceneRendererOptions,
} from "./renderer.js";

export {
  PNG_MAX_DIMENSION,
  decodePng,
  type DecodedPng,
} from "./png.js";

export {
  RESOURCE_PACK_PRESET_LABELS,
  RESOURCE_PACK_PRESET_LIST,
  applyAtlasAnimations,
  buildAtlasFromResourcePack,
  generatePresetAtlas,
  getAtlasAnimationFramePixels,
  getResourcePackBlockModelOverrides,
  getResourcePackEntityTexture,
  parseResourcePackFiles,
  parseResourcePackZip,
  type AtlasAnimation,
  type ResourcePackData,
  type ResourcePackPreset,
  type RuntimeAtlas,
} from "./resourcePack.js";

export {
  ATLAS256_CAPACITY,
  ATLAS256_COLS,
  ATLAS256_HEIGHT,
  ATLAS256_ROWS,
  ATLAS256_TILE_SIZE,
  ATLAS256_WIDTH,
  EXTENDED_TILE_MAP,
  generateBlockAtlas256Pixels,
  getAtlas256TileUv,
} from "./blockAtlas256.js";

export {
  MeshScheduler,
  meshSection,
  type MeshJob,
  type SectionLayerMeshBuffers,
  type SectionMeshOutput,
} from "./sectionMesher.js";

export * as THREE from "three";

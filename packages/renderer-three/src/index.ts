// packages/renderer-three/src/index.ts
// Public API exports for @minecraft-animation-engine/renderer-three.

export {
  BLOCK_CENTER_OFFSET,
  KNOWN_BLOCK_COLORS,
  buildBlockInstanceData,
  getBlockColorHex,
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
  setSteveExpression,
  setSteveHeldItem,
  setSteveSelectionHighlight,
  setSteveSkinPreset,
  setSteveSkinTexture,
  updateSteveFromEvaluated,
  type SteveMeshPartId,
} from "./steve.js";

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
  STEVE_SKIN_FACE_RECTS,
  STEVE_SKIN_SIZE,
  applySteveSkinUVs,
  createDefaultSteveSkinTexture,
  generateDefaultSteveSkinPixels,
  type SteveSkinPartId,
} from "./steveSkin.js";

export {
  createSceneRenderer,
  type CameraMode,
  type CompanionOptions,
  type HoverPreviewOptions,
  type RendererStats,
  type SceneRenderer,
  type SceneRendererOptions,
} from "./renderer.js";

// packages/renderer-three/src/renderer.ts
// Thin Three.js viewport adapter tuned for integrated Vega GPUs (AMD Ryzen 5
// 3400G): pixelRatio cap, chunked voxel meshes with shared per-layer shader
// materials and block shapes, shape-aware DDA picking, reusable highlight/ghost
// meshes, and explicit disposal.

import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import {
  evaluateScene,
  evaluateValidatedScene,
  validateScene,
  type EntityKind,
  type Scene,
  type Vec3,
} from "@minecraft-animation-engine/core";
import { BLOCK_CENTER_OFFSET } from "./blocks.js";
import type { BlockRenderLayer } from "./blockAtlas.js";
import {
  getTargetPathsForStevePart,
  isSteveBodyPartId,
  type BlockPickHit,
  type EditorSelection,
  type PickResult,
  type StevePickHit,
} from "./picking.js";
import {
  createSteveGroup,
  disposeSteveGroup,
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
} from "./steve.js";
import {
  createEntityGroup,
  disposeEntityGroup,
  isMobKind,
} from "./mobRigs.js";
import {
  ATMOSPHERE_PRESETS,
  applyAtmosphere,
  createCelestialMesh,
  type AtmospherePreset,
} from "./atmosphere.js";
import {
  VoxelWorldMesher,
  buildVoxelLookup,
  type ChunkMeshData,
  type VoxelBlockInfo,
  type VoxelMeshResult,
} from "./voxelMesher.js";
import { pickShapeVoxel } from "./voxelPicker.js";
import {
  BIOME_PRESET_LIST,
  type BiomePreset,
} from "./biomes.js";
import {
  applyLightmapToMaterial,
  createChunkGeometry,
  createVoxelMaterial,
  getVoxelMaterialUniforms,
} from "./voxelMaterial.js";
import type { CharacterSkinPreset } from "./characterSkins.js";
import type { FaceExpression, HeldItemId } from "./steveProps.js";
import {
  createCinematicPipeline,
  type RenderQualityMode,
} from "./cinematic.js";
import {
  collectEmissiveBlocks,
  createContactShadowPixels,
  createPointLightPool,
  type EmissiveBlock,
} from "./pointLights.js";
import {
  ParticleSystem,
  createParticlePool,
  type WeatherMode,
} from "./particles.js";
import {
  RESOURCE_PACK_PRESET_LIST,
  applyAtlasAnimations,
  buildAtlasFromResourcePack,
  generatePresetAtlas,
  parseResourcePackFiles,
  parseResourcePackZip,
  type ResourcePackPreset,
  type RuntimeAtlas,
} from "./resourcePack.js";

export interface CompanionOptions {
  /** Entity kind to render. Defaults to Steve when omitted. */
  kind?: EntityKind;
  /** Steve/Alex skin preset. Defaults to the skin matching `kind` ("steve" or "alex"). */
  skin?: CharacterSkinPreset;
  pos: Vec3;
  yawDeg: number;
  heldItem?: HeldItemId;
  variant?: "classic" | "slim";
}

export type CameraMode = "editor" | "scene";

export interface RendererStats {
  fps: number;
  blockCount: number;
  drawCalls: number;
  geometries: number;
  triangles: number;
  cameraMode: CameraMode;
}

export interface HoverPreviewOptions {
  hit: BlockPickHit | null;
  showGhost: boolean;
  ghostPos?: Vec3 | null;
  ghostColorHex?: number;
}

export interface SceneRendererOptions {
  /** Maximum devicePixelRatio cap. Defaults to 1.5 for Vega iGPU headroom. */
  maxPixelRatio?: number;
  /** Called with a warning string when `evaluateScene` throws, or `null` when cleared. */
  onWarning?: (message: string | null) => void;
  /** Periodic renderer performance stats callback (throttled ~2 Hz). */
  onStats?: (stats: RendererStats) => void;
}

export interface ResourcePackInfo {
  /** Atlas source identifier, e.g. `preset:default`, `pack:<name>`, or `legacy-terrain`. */
  source: string;
  /** Built-in preset name, or `null` for a loaded zip/folder pack. */
  preset: ResourcePackPreset | null;
  tileSize: number;
  width: number;
  height: number;
  packFormat?: number;
  matchedTiles: number;
  animationCount: number;
}

export interface LivePlayerPose {
  pos: Vec3;
  yawDeg: number;
  pitchDeg: number;
  eyeHeight: number;
  view: "firstPerson" | "thirdPerson";
  legSwingDeg: number;
  armSwingDeg: number;
  headPitchDeg: number;
}

export interface SceneRenderer {
  setScene(scene: Scene): void;
  setFrame(frame: number): void;
  setCameraMode(mode: CameraMode): void;
  setLivePlayerPose(pose: LivePlayerPose | null): void;
  pickAtClientPoint(clientX: number, clientY: number): PickResult;
  pickGroundPlane(clientX: number, clientY: number): Vec3 | null;
  setHoverPreview(options: HoverPreviewOptions): void;
  setSelection(selection: EditorSelection): void;
  setAtmosphere(preset: AtmospherePreset): void;
  setRenderMode(mode: RenderQualityMode): void;
  getRenderMode(): RenderQualityMode;
  setCharacterSkin(preset: CharacterSkinPreset): void;
  setCapeMode(mode: CapeMode): void;
  setCustomSkinSource(source: HTMLImageElement | HTMLCanvasElement | ImageBitmap): void;
  setExpression(expression: FaceExpression): void;
  setHeldItem(itemId: HeldItemId): void;
  setCompanion(options: CompanionOptions | null): void;
  setWalkWaypoints(points: readonly Vec3[]): void;
  setWeather(mode: WeatherMode): void;
  getWeather(): WeatherMode;
  setBiome(preset: BiomePreset): void;
  getBiome(): BiomePreset;
  /** Swaps the voxel atlas to a built-in preset without rebuilding scene geometry. */
  setResourcePackPreset(preset: ResourcePackPreset): void;
  /** Loads a resource pack zip archive and swaps the voxel atlas live. */
  setResourcePackZip(zipBytes: Uint8Array): Promise<void>;
  /** Loads a folder-style resource pack and swaps the voxel atlas live. */
  setResourcePackFiles(
    files: Record<string, Uint8Array> | Map<string, Uint8Array>,
  ): Promise<void>;
  /** Describes the currently active voxel atlas / resource pack. */
  getResourcePackInfo(): ResourcePackInfo;
  spawnBlockBreak(
    pos: Vec3,
    blockId: string,
    props?: Readonly<Record<string, string>>,
  ): void;
  spawnExplosion(pos: Vec3, radius?: number): void;
  spawnWaterSplash(pos: Vec3, impactSpeed?: number): void;
  renderNow(): void;
  getDomElement(): HTMLCanvasElement;
  resize(): void;
  getStats(): RendererStats;
  dispose(): void;
}

const DEFAULT_MAX_PIXEL_RATIO = 1.5;
const STATS_INTERVAL_MS = 500;
const FACE_HIGHLIGHT_OFFSET = 0.506;
const ATLAS_ANIMATION_INTERVAL_MS = 50;

/**
 * Creates a crisp nearest-filtered DataTexture from a runtime atlas. The texture
 * shares the atlas pixel buffer, matching the legacy block atlas orientation
 * (`flipY = false`, sRGB output).
 */
export function createRuntimeAtlasTexture(atlas: RuntimeAtlas): THREE.DataTexture {
  const texture = new THREE.DataTexture(
    atlas.pixels,
    atlas.width,
    atlas.height,
    THREE.RGBAFormat,
  );
  texture.name = `runtimeAtlas:${atlas.source}`;
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.flipY = false;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return texture;
}

function createCameraIndicator(): THREE.Group {
  const indicator = new THREE.Group();
  indicator.name = "sceneCameraIndicator";
  indicator.matrixAutoUpdate = false;

  const bodyGeo = new THREE.BoxGeometry(0.28, 0.2, 0.36);
  const bodyMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b });
  const body = new THREE.Mesh(bodyGeo, bodyMat);
  body.position.set(0, 0, 0.18);
  indicator.add(body);

  const w = 0.55;
  const h = 0.34;
  const d = -1.0;
  const vertices = new Float32Array([
    0, 0, 0, -w, -h, d,
    0, 0, 0, w, -h, d,
    0, 0, 0, w, h, d,
    0, 0, 0, -w, h, d,
    -w, -h, d, w, -h, d,
    w, -h, d, w, h, d,
    w, h, d, -w, h, d,
    -w, h, d, -w, -h, d,
  ]);
  const frustumGeo = new THREE.BufferGeometry();
  frustumGeo.setAttribute("position", new THREE.BufferAttribute(vertices, 3));
  const frustumMat = new THREE.LineBasicMaterial({ color: 0xfbbf24 });
  const frustum = new THREE.LineSegments(frustumGeo, frustumMat);
  indicator.add(frustum);

  const axes = new THREE.AxesHelper(0.6);
  indicator.add(axes);

  return indicator;
}

function disposeObjectResources(obj: THREE.Object3D): void {
  obj.traverse((child) => {
    if (
      child instanceof THREE.Mesh ||
      child instanceof THREE.LineSegments ||
      child instanceof THREE.Line
    ) {
      child.geometry.dispose();
      if (Array.isArray(child.material)) {
        for (const mat of child.material) {
          mat.dispose();
        }
      } else {
        child.material.dispose();
      }
    }
  });
}

function applyFaceRotation(rotation: THREE.Euler, normal: Vec3): void {
  const [nx, ny, nz] = normal;
  if (ny > 0) {
    rotation.set(-Math.PI / 2, 0, 0);
  } else if (ny < 0) {
    rotation.set(Math.PI / 2, 0, 0);
  } else if (nx > 0) {
    rotation.set(0, Math.PI / 2, 0);
  } else if (nx < 0) {
    rotation.set(0, -Math.PI / 2, 0);
  } else if (nz < 0) {
    rotation.set(0, Math.PI, 0);
  } else {
    rotation.set(0, 0, 0);
  }
}

export function createSceneRenderer(
  container: HTMLElement,
  options: SceneRendererOptions = {},
): SceneRenderer {
  const maxPixelRatio = options.maxPixelRatio ?? DEFAULT_MAX_PIXEL_RATIO;
  const onWarning = options.onWarning;
  const onStats = options.onStats;

  const initialWidth = Math.max(1, container.clientWidth);
  const initialHeight = Math.max(1, container.clientHeight);
  const initialAspect = initialWidth / initialHeight;

  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    powerPreference: "default",
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxPixelRatio));
  renderer.setSize(initialWidth, initialHeight);
  renderer.shadowMap.enabled = false;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  container.appendChild(renderer.domElement);

  const threeScene = new THREE.Scene();
  threeScene.background = new THREE.Color(0x1b222c);

  const gridHelper = new THREE.GridHelper(32, 32, 0x4b5563, 0x2d3748);
  gridHelper.position.y = 0.001;
  threeScene.add(gridHelper);

  const ambientLight = new THREE.AmbientLight(0xffffff, 0.72);
  threeScene.add(ambientLight);

  const directionalLight = new THREE.DirectionalLight(0xfff4e0, 0.9);
  directionalLight.position.set(12, 24, 14);
  directionalLight.castShadow = false;
  threeScene.add(directionalLight);

  const editorCamera = new THREE.PerspectiveCamera(50, initialAspect, 0.1, 500);
  editorCamera.position.set(12, 9, 16);
  editorCamera.lookAt(0, 1.5, -1);

  const controls = new OrbitControls(editorCamera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.target.set(0, 1.5, -1);
  controls.update();

  const sceneCamera = new THREE.PerspectiveCamera(50, initialAspect, 0.1, 500);
  sceneCamera.matrixAutoUpdate = false;

  const cameraIndicator = createCameraIndicator();
  cameraIndicator.visible = true;
  threeScene.add(cameraIndicator);

  const steveGroup = createSteveGroup();
  threeScene.add(steveGroup);

  const celestialMesh = createCelestialMesh();
  threeScene.add(celestialMesh);

  // Default to crisp Minecraft daytime sky with subtle horizon fog
  applyAtmosphere(
    "day",
    threeScene,
    ambientLight,
    directionalLight,
    gridHelper,
    celestialMesh,
  );

  // Optional 2nd character / mob companion for multi-character scenes
  let companionGroup: THREE.Group | null = null;
  let companionKind: EntityKind | null = null;
  let companionSkin: CharacterSkinPreset | null = null;
  let companionHeld: HeldItemId | null = null;
  let companionVariant: "classic" | "slim" | null = null;

  // Walk path waypoint preview group (cubes + connecting line)
  const waypointGroup = new THREE.Group();
  waypointGroup.name = "walkWaypoints";
  threeScene.add(waypointGroup);

  let currentAtlas: RuntimeAtlas = generatePresetAtlas("default");
  let atlasTexture: THREE.DataTexture = createRuntimeAtlasTexture(currentAtlas);
  let lastAtlasAnimMs: number | null = null;
  const voxelMaterials: Record<BlockRenderLayer, THREE.ShaderMaterial> = {
    opaque: createVoxelMaterial({ layer: "opaque", atlasTexture }),
    cutout: createVoxelMaterial({ layer: "cutout", atlasTexture }),
    translucent: createVoxelMaterial({
      layer: "translucent",
      atlasTexture,
    }),
    emissive: createVoxelMaterial({
      layer: "emissive",
      atlasTexture,
    }),
  };
  let currentAtmospherePreset: AtmospherePreset = "day";

  const VOXEL_LAYERS = ["opaque", "cutout", "translucent", "emissive"] as const;

  /**
   * Live-swaps the shared voxel atlas texture. Existing chunk meshes keep their
   * geometry; each shared material's `uAtlas` uniform points at the new texture.
   */
  function applyRuntimeAtlas(atlas: RuntimeAtlas): void {
    if (disposed) return;
    const nextTexture = createRuntimeAtlasTexture(atlas);
    const previousTexture = atlasTexture;
    atlasTexture = nextTexture;
    currentAtlas = atlas;
    lastAtlasAnimMs = null;
    for (const layer of VOXEL_LAYERS) {
      getVoxelMaterialUniforms(voxelMaterials[layer]).uAtlas.value = nextTexture;
    }
    previousTexture.dispose();
  }

  function updateAtlasAnimations(nowMs: number): void {
    if (currentAtlas.animations.length === 0) return;
    if (
      lastAtlasAnimMs !== null &&
      nowMs - lastAtlasAnimMs < ATLAS_ANIMATION_INTERVAL_MS
    ) {
      return;
    }
    lastAtlasAnimMs = nowMs;
    const image = atlasTexture.image;
    if (!(image.data instanceof Uint8Array)) return;
    const currentPixels = image.data;
    const updated = applyAtlasAnimations(currentAtlas, nowMs, currentPixels);
    if (updated !== currentPixels) {
      image.data = updated;
    }
    atlasTexture.needsUpdate = true;
  }

  function setResourcePackPreset(preset: ResourcePackPreset): void {
    if (disposed) return;
    if (!RESOURCE_PACK_PRESET_LIST.includes(preset)) {
      throw new Error(`Unknown resource pack preset: ${String(preset)}`);
    }
    applyRuntimeAtlas(generatePresetAtlas(preset));
  }

  async function setResourcePackZip(zipBytes: Uint8Array): Promise<void> {
    if (disposed) return;
    let atlas: RuntimeAtlas;
    try {
      const pack = parseResourcePackZip(zipBytes);
      atlas = buildAtlasFromResourcePack(pack);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to load resource pack zip: ${message}`);
    }
    applyRuntimeAtlas(atlas);
  }

  async function setResourcePackFiles(
    files: Record<string, Uint8Array> | Map<string, Uint8Array>,
  ): Promise<void> {
    if (disposed) return;
    let atlas: RuntimeAtlas;
    try {
      const pack = parseResourcePackFiles(files);
      atlas = buildAtlasFromResourcePack(pack);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to load resource pack files: ${message}`);
    }
    applyRuntimeAtlas(atlas);
  }

  function getResourcePackInfo(): ResourcePackInfo {
    return {
      source: currentAtlas.source,
      preset: currentAtlas.preset ?? null,
      tileSize: currentAtlas.tileSize,
      width: currentAtlas.width,
      height: currentAtlas.height,
      ...(currentAtlas.packFormat !== undefined
        ? { packFormat: currentAtlas.packFormat }
        : {}),
      matchedTiles: currentAtlas.matchedTiles,
      animationCount: currentAtlas.animations.length,
    };
  }

  function applyVoxelAtmosphere(preset: AtmospherePreset): void {
    const cfg = ATMOSPHERE_PRESETS[preset];
    const hasFog = cfg.fogHex !== null;
    const fogHex = hasFog ? cfg.fogHex! : cfg.backgroundHex;
    for (const layer of ["opaque", "cutout", "translucent", "emissive"] as const) {
      const material = voxelMaterials[layer];
      applyLightmapToMaterial(material, preset);
      const uniforms = getVoxelMaterialUniforms(material);
      uniforms.uFogColor.value.setHex(fogHex);
      uniforms.uFogNear.value = hasFog ? cfg.fogNear : 9999;
      uniforms.uFogFar.value = hasFog ? cfg.fogFar : 9999;
    }
  }
  applyVoxelAtmosphere(currentAtmospherePreset);

  function updateVoxelTime(seconds: number): void {
    for (const layer of ["opaque", "cutout", "translucent", "emissive"] as const) {
      getVoxelMaterialUniforms(voxelMaterials[layer]).uTime.value = seconds;
    }
  }

  let renderMode: RenderQualityMode = "fast";
  let cameraMode: CameraMode = "editor";
  const cinematic = createCinematicPipeline(
    renderer,
    threeScene,
    getActiveCamera,
    directionalLight,
    initialWidth,
    initialHeight,
  );

  // Auto point-light pool for emissive blocks (cinematic mode only)
  let emissiveBlocks: EmissiveBlock[] = [];
  const pointLightPool = createPointLightPool(threeScene, 8);

  const particleSystem = new ParticleSystem({ maxParticles: 512 });
  const particlePool = createParticlePool(threeScene, 512);
  const particleCameraPos: Vec3 = [0, 0, 0];
  const cameraPositionScratch = new THREE.Vector3();

  // Latest camera transform used to focus the shadow frustum and point lights
  const currentCameraTarget = new THREE.Vector3().copy(controls.target);
  const currentSceneCameraPosition = new THREE.Vector3().copy(
    editorCamera.position,
  );
  const shadowFocusScratch = new THREE.Vector3();
  const shadowCameraScratch = new THREE.Vector3();
  const cameraPosTuple: Vec3 = [0, 0, 0];
  const DEFAULT_STEVE_ROOT: Vec3 = [0, 0.75, 0];

  // Shared radial contact-shadow blob for ground contact under characters
  const contactShadowSize = 64;
  const contactShadowTexture = new THREE.DataTexture(
    createContactShadowPixels(contactShadowSize),
    contactShadowSize,
    contactShadowSize,
    THREE.RGBAFormat,
  );
  contactShadowTexture.magFilter = THREE.LinearFilter;
  contactShadowTexture.minFilter = THREE.LinearFilter;
  contactShadowTexture.generateMipmaps = false;
  contactShadowTexture.needsUpdate = true;
  const contactShadowGeo = new THREE.PlaneGeometry(1, 1);
  contactShadowGeo.rotateX(-Math.PI / 2);
  const contactShadowMat = new THREE.MeshBasicMaterial({
    color: 0x000000,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
    map: contactShadowTexture,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const steveContactShadow = new THREE.Mesh(contactShadowGeo, contactShadowMat);
  steveContactShadow.name = "steveContactShadow";
  steveContactShadow.visible = false;
  steveContactShadow.renderOrder = 1;
  steveContactShadow.castShadow = false;
  steveContactShadow.receiveShadow = false;
  threeScene.add(steveContactShadow);
  const companionContactShadow = new THREE.Mesh(
    contactShadowGeo,
    contactShadowMat,
  );
  companionContactShadow.name = "companionContactShadow";
  companionContactShadow.visible = false;
  companionContactShadow.renderOrder = 1;
  companionContactShadow.castShadow = false;
  companionContactShadow.receiveShadow = false;
  threeScene.add(companionContactShadow);

  function updateSteveContactShadow(rootPos: Vec3): void {
    const visible = renderMode === "cinematic" && currentScene !== null;
    steveContactShadow.visible = visible;
    if (!visible) return;
    steveContactShadow.position.set(
      rootPos[0],
      rootPos[1] - 0.75 + 0.015,
      rootPos[2],
    );
    steveContactShadow.scale.set(0.9, 1, 0.9);
    steveContactShadow.updateMatrix();
  }

  function updateCompanionContactShadow(): void {
    const visible = renderMode === "cinematic" && companionGroup !== null;
    companionContactShadow.visible = visible;
    if (!visible || companionGroup === null) return;
    const isMob = companionKind !== null && isMobKind(companionKind);
    const scale = isMob ? 1.25 : 0.9;
    companionContactShadow.position.set(
      companionGroup.position.x,
      companionGroup.position.y + 0.015,
      companionGroup.position.z,
    );
    companionContactShadow.scale.set(scale, 1, scale);
    companionContactShadow.updateMatrix();
  }

  function updateCinematicEffects(timeSeconds: number): void {
    const enabled = renderMode === "cinematic";
    if (cameraMode === "scene") {
      shadowFocusScratch.copy(currentCameraTarget);
      shadowCameraScratch.copy(currentSceneCameraPosition);
    } else {
      shadowFocusScratch.copy(controls.target);
      shadowCameraScratch.copy(editorCamera.position);
    }
    cameraPosTuple[0] = shadowCameraScratch.x;
    cameraPosTuple[1] = shadowCameraScratch.y;
    cameraPosTuple[2] = shadowCameraScratch.z;
    pointLightPool.update(
      emissiveBlocks,
      cameraPosTuple,
      timeSeconds,
      enabled,
    );
    if (!enabled) return;
    cinematic.updateShadowFocus(shadowFocusScratch, shadowCameraScratch);
    updateSteveContactShadow(prevRootWorldPos ?? DEFAULT_STEVE_ROOT);
    updateCompanionContactShadow();
  }

  function syncShadowFlags(): void {
    const useShadows = renderMode === "cinematic";
    for (const { mesh, data } of chunkMeshes.values()) {
      const isTranslucent = data.layer === "translucent";
      const isEmissive = data.layer === "emissive";
      mesh.castShadow = useShadows && !isTranslucent && !isEmissive;
      mesh.receiveShadow = useShadows && !isEmissive;
    }
    steveGroup.traverse((child) => {
      if (child instanceof THREE.Mesh && child.name !== "expressionOverlay") {
        child.castShadow = useShadows;
        child.receiveShadow = useShadows;
      }
    });
    if (companionGroup) {
      companionGroup.traverse((child) => {
        if (child instanceof THREE.Mesh && child.name !== "expressionOverlay") {
          child.castShadow = useShadows;
          child.receiveShadow = useShadows;
        }
      });
    }
  }

  // Pre-allocated highlight & ghost meshes (reused on hover/selection with zero per-frame allocations)
  const hoverBaseGeo = new THREE.BoxGeometry(1.012, 1.012, 1.012);
  const hoverEdgesGeo = new THREE.EdgesGeometry(hoverBaseGeo);
  hoverBaseGeo.dispose();
  const hoverBoxMat = new THREE.LineBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.85,
  });
  const hoverBoxMesh = new THREE.LineSegments(hoverEdgesGeo, hoverBoxMat);
  hoverBoxMesh.visible = false;
  threeScene.add(hoverBoxMesh);

  const hoverFaceGeo = new THREE.PlaneGeometry(1.004, 1.004);
  const hoverFaceMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.3,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const hoverFaceMesh = new THREE.Mesh(hoverFaceGeo, hoverFaceMat);
  hoverFaceMesh.visible = false;
  threeScene.add(hoverFaceMesh);

  const ghostBoxGeo = new THREE.BoxGeometry(1, 1, 1);
  const ghostBoxMat = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
    roughness: 0.8,
  });
  const ghostBoxMesh = new THREE.Mesh(ghostBoxGeo, ghostBoxMat);
  ghostBoxMesh.visible = false;
  threeScene.add(ghostBoxMesh);

  const selectedBaseGeo = new THREE.BoxGeometry(1.028, 1.028, 1.028);
  const selectedEdgesGeo = new THREE.EdgesGeometry(selectedBaseGeo);
  selectedBaseGeo.dispose();
  const selectedBoxMat = new THREE.LineBasicMaterial({
    color: 0x22d3ee,
  });
  const selectedBoxMesh = new THREE.LineSegments(selectedEdgesGeo, selectedBoxMat);
  selectedBoxMesh.visible = false;
  threeScene.add(selectedBoxMesh);

  // Scratch objects reused during picking & scene updates (zero per-frame allocations)
  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();
  const scratchPoint = new THREE.Vector3();
  const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const raycastHits: THREE.Intersection[] = [];

  const chunkMeshes = new Map<
    string,
    { mesh: THREE.Mesh; data: ChunkMeshData }
  >();
  let mesher: VoxelWorldMesher | null = null;
  let voxelLookup: Map<string, VoxelBlockInfo> | null = null;
  let blockCount = 0;
  let currentScene: Scene | null = null;
  let currentSceneIsValid = false;
  let currentFrame = 0;
  let livePlayerActive = false;
  let disposed = false;
  let currentBiome: BiomePreset = "plains";

  let prevRootWorldPos: Vec3 | null = null;
  let prevCapeFrame: number | null = null;

  let rafId = 0;
  let framesSinceSample = 0;
  let lastSampleTime = performance.now();
  let currentFps = 0;
  let lastParticleFrameTime: number | null = null;
  let previousSceneBlocks: Map<
    string,
    { x: number; y: number; z: number; blockId: string; props?: Readonly<Record<string, string>> }
  > | null = null;

  function disposeChunkMeshes(): void {
    for (const entry of chunkMeshes.values()) {
      threeScene.remove(entry.mesh);
      entry.mesh.geometry.dispose();
    }
    chunkMeshes.clear();
  }

  function updatePointerNdc(clientX: number, clientY: number): boolean {
    const rect = renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return false;
    }
    pointerNdc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    return true;
  }

  function getActiveCamera(): THREE.PerspectiveCamera {
    return cameraMode === "scene" ? sceneCamera : editorCamera;
  }

  function getActiveCameraWorldPosition(out: Vec3): void {
    const camera = getActiveCamera();
    if (camera === sceneCamera) {
      sceneCamera.updateMatrixWorld(true);
    } else {
      editorCamera.updateMatrixWorld();
    }
    cameraPositionScratch.setFromMatrixPosition(camera.matrixWorld);
    out[0] = cameraPositionScratch.x;
    out[1] = cameraPositionScratch.y;
    out[2] = cameraPositionScratch.z;
  }

  function evaluateAndApply(frame: number): void {
    if (currentScene === null) {
      return;
    }

    try {
      const evaluated = currentSceneIsValid
        ? evaluateValidatedScene(currentScene, frame)
        : evaluateScene(currentScene, frame);
      updateSteveFromEvaluated(steveGroup, evaluated.rig);

      const rootPos = evaluated.rig.root.pivotWorldPosition;
      const capeFps = 60;
      const timeSeconds = frame / capeFps;
      let dtSeconds = 1 / capeFps;
      if (prevCapeFrame !== null) {
        const deltaFrames = Math.abs(frame - prevCapeFrame);
        if (deltaFrames > 0) {
          dtSeconds = Math.min(Math.max(deltaFrames / capeFps, 1 / 240), 0.25);
        }
      }
      let speed = 0;
      let verticalSpeed = 0;
      if (prevRootWorldPos !== null && dtSeconds > 0) {
        const dx = rootPos[0] - prevRootWorldPos[0];
        const dy = rootPos[1] - prevRootWorldPos[1];
        const dz = rootPos[2] - prevRootWorldPos[2];
        speed = Math.hypot(dx, dy, dz) / dtSeconds;
        verticalSpeed = dy / dtSeconds;
      }
      updateSteveCapeSway(steveGroup, {
        speed,
        verticalSpeed,
        timeSeconds,
        dtSeconds,
      });
      prevRootWorldPos = [rootPos[0], rootPos[1], rootPos[2]];
      prevCapeFrame = frame;
      updateSteveContactShadow(rootPos);

      const aspect =
        Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight);
      sceneCamera.fov = evaluated.camera.fov;
      sceneCamera.aspect = aspect;
      sceneCamera.updateProjectionMatrix();
      sceneCamera.matrix.fromArray(evaluated.camera.worldMatrix);
      sceneCamera.matrixWorldNeedsUpdate = true;

      const camTarget = evaluated.camera.target;
      currentCameraTarget.set(camTarget[0], camTarget[1], camTarget[2]);
      const camPos = evaluated.camera.pos;
      currentSceneCameraPosition.set(camPos[0], camPos[1], camPos[2]);

      cameraIndicator.matrix.fromArray(evaluated.camera.worldMatrix);
      cameraIndicator.matrixWorldNeedsUpdate = true;

      onWarning?.(null);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      onWarning?.(message);
    }
  }

  function syncChunkMeshes(result: VoxelMeshResult): void {
    const seen = new Set<string>();
    for (const data of result.chunks) {
      const key = `${data.chunkKey}|${data.layer}`;
      seen.add(key);
      const existing = chunkMeshes.get(key);
      if (existing !== undefined && existing.data === data) {
        continue;
      }
      if (existing !== undefined) {
        threeScene.remove(existing.mesh);
        existing.mesh.geometry.dispose();
      }
      const geometry = createChunkGeometry(data);
      const mesh = new THREE.Mesh(geometry, voxelMaterials[data.layer]);
      mesh.name = `chunk_${data.chunkKey}_${data.layer}`;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      if (data.layer === "translucent") {
        mesh.renderOrder = 2;
      }
      threeScene.add(mesh);
      chunkMeshes.set(key, { mesh, data });
    }

    for (const [key, entry] of [...chunkMeshes.entries()]) {
      if (seen.has(key)) continue;
      threeScene.remove(entry.mesh);
      entry.mesh.geometry.dispose();
      chunkMeshes.delete(key);
    }

    blockCount = result.blockCount;
  }

  function setScene(scene: Scene): void {
    if (disposed) {
      return;
    }

    currentScene = scene;
    currentSceneIsValid = validateScene(scene).valid;

    let result: VoxelMeshResult;
    if (mesher === null) {
      mesher = new VoxelWorldMesher(scene, currentBiome);
      result = mesher.getResult();
    } else {
      result = mesher.updateScene(scene).result;
    }

    syncChunkMeshes(result);
    voxelLookup = buildVoxelLookup(scene);
    emissiveBlocks = collectEmissiveBlocks(scene);

    // Auto-emit debris when blocks disappear from the scene (UI edits/undo).
    const currentBlocks = new Map<
      string,
      { x: number; y: number; z: number; blockId: string; props?: Readonly<Record<string, string>> }
    >();
    const palette = scene.world.palette;
    for (const tuple of scene.world.storage.blocks) {
      if (tuple === undefined) continue;
      const [x, y, z, paletteIndex] = tuple;
      if (
        paletteIndex <= 0 ||
        paletteIndex >= palette.length ||
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        !Number.isFinite(z)
      ) {
        continue;
      }
      const entry = palette[paletteIndex];
      if (entry === undefined) continue;
      currentBlocks.set(`${x},${y},${z}`, {
        x,
        y,
        z,
        blockId: entry.id,
        props: entry.props,
      });
    }
    if (previousSceneBlocks !== null) {
      const removed: Array<{
        x: number;
        y: number;
        z: number;
        blockId: string;
        props?: Readonly<Record<string, string>>;
      }> = [];
      for (const [key, entry] of previousSceneBlocks) {
        if (!currentBlocks.has(key)) removed.push(entry);
      }
      if (removed.length > 0 && removed.length <= 32) {
        for (const entry of removed) {
          particleSystem.emitBlockBreak(
            [entry.x, entry.y, entry.z],
            entry.blockId,
            entry.props,
          );
        }
      }
    }
    previousSceneBlocks = currentBlocks;

    syncShadowFlags();
    evaluateAndApply(currentFrame);
  }

  function setFrame(frame: number): void {
    if (disposed) {
      return;
    }
    currentFrame = frame;
    evaluateAndApply(frame);
  }

  function setCameraMode(mode: CameraMode): void {
    cameraMode = mode;
    cameraIndicator.visible = mode === "editor";
  }

  function pickAtClientPoint(clientX: number, clientY: number): PickResult {
    if (disposed || !updatePointerNdc(clientX, clientY)) {
      return null;
    }

    threeScene.updateMatrixWorld(false);
    raycaster.setFromCamera(pointerNdc, getActiveCamera());

    // Steve body raycast first (direct part meshes only, excluding overlays).
    raycastHits.length = 0;
    raycaster.intersectObjects(steveGroup.children, false, raycastHits);
    let steveHit: StevePickHit | null = null;
    let steveDistance = Infinity;
    for (let i = 0; i < raycastHits.length; i++) {
      const hit = raycastHits[i];
      if (hit === undefined) continue;
      const partId = hit.object.userData["partId"];
      if (isSteveBodyPartId(partId)) {
        steveHit = {
          kind: "steve",
          partId,
          targetPaths: getTargetPathsForStevePart(partId),
        };
        steveDistance = hit.distance;
        break;
      }
    }

    let blockHit: BlockPickHit | null = null;
    let blockDistance = Infinity;
    if (voxelLookup !== null) {
      const origin: Vec3 = [
        raycaster.ray.origin.x,
        raycaster.ray.origin.y,
        raycaster.ray.origin.z,
      ];
      const direction: Vec3 = [
        raycaster.ray.direction.x,
        raycaster.ray.direction.y,
        raycaster.ray.direction.z,
      ];
      const hit = pickShapeVoxel(voxelLookup, origin, direction, 128);
      if (hit !== null) {
        blockDistance = hit.distance;
        blockHit = {
          kind: "block",
          instanceId: 0,
          blockPos: hit.blockPos,
          adjacentPos: hit.adjacentPos,
          faceNormal: hit.faceNormal,
          blockId: hit.blockId,
          ...(hit.props !== undefined ? { props: hit.props } : {}),
        };
      }
    }

    if (steveHit !== null && steveDistance <= blockDistance) {
      return steveHit;
    }
    if (blockHit !== null) {
      return blockHit;
    }
    return null;
  }

  function pickGroundPlane(clientX: number, clientY: number): Vec3 | null {
    if (disposed || !updatePointerNdc(clientX, clientY)) {
      return null;
    }
    raycaster.setFromCamera(pointerNdc, getActiveCamera());
    const intersected = raycaster.ray.intersectPlane(groundPlane, scratchPoint);
    if (intersected === null) {
      return null;
    }
    if (!Number.isFinite(scratchPoint.x) || !Number.isFinite(scratchPoint.z)) {
      return null;
    }
    // Limit stray far-horizon clicks on ground plane
    if (Math.abs(scratchPoint.x) > 64 || Math.abs(scratchPoint.z) > 64) {
      return null;
    }
    return [Math.floor(scratchPoint.x), 0, Math.floor(scratchPoint.z)];
  }

  function setHoverPreview(preview: HoverPreviewOptions): void {
    if (disposed) {
      return;
    }

    if (preview.hit !== null) {
      const [bx, by, bz] = preview.hit.blockPos;
      const cx = bx + BLOCK_CENTER_OFFSET;
      const cy = by + BLOCK_CENTER_OFFSET;
      const cz = bz + BLOCK_CENTER_OFFSET;

      hoverBoxMesh.position.set(cx, cy, cz);
      hoverBoxMesh.visible = true;

      const [nx, ny, nz] = preview.hit.faceNormal;
      hoverFaceMesh.position.set(
        cx + nx * FACE_HIGHLIGHT_OFFSET,
        cy + ny * FACE_HIGHLIGHT_OFFSET,
        cz + nz * FACE_HIGHLIGHT_OFFSET,
      );
      applyFaceRotation(hoverFaceMesh.rotation, preview.hit.faceNormal);
      hoverFaceMesh.visible = true;
    } else {
      hoverBoxMesh.visible = false;
      hoverFaceMesh.visible = false;
    }

    const ghostPos = preview.ghostPos ?? preview.hit?.adjacentPos ?? null;
    if (preview.showGhost && ghostPos !== null) {
      ghostBoxMesh.position.set(
        ghostPos[0] + BLOCK_CENTER_OFFSET,
        ghostPos[1] + BLOCK_CENTER_OFFSET,
        ghostPos[2] + BLOCK_CENTER_OFFSET,
      );
      if (preview.ghostColorHex !== undefined) {
        ghostBoxMat.color.setHex(preview.ghostColorHex);
      }
      ghostBoxMesh.visible = true;
    } else {
      ghostBoxMesh.visible = false;
    }
  }

  function setSelection(selection: EditorSelection): void {
    if (disposed) {
      return;
    }

    if (selection !== null && selection.kind === "block") {
      selectedBoxMesh.position.set(
        selection.pos[0] + BLOCK_CENTER_OFFSET,
        selection.pos[1] + BLOCK_CENTER_OFFSET,
        selection.pos[2] + BLOCK_CENTER_OFFSET,
      );
      selectedBoxMesh.visible = true;
      setSteveSelectionHighlight(steveGroup, null);
    } else if (selection !== null && selection.kind === "steve") {
      selectedBoxMesh.visible = false;
      setSteveSelectionHighlight(steveGroup, selection.partId);
    } else {
      selectedBoxMesh.visible = false;
      setSteveSelectionHighlight(steveGroup, null);
    }
  }

  function setAtmosphere(preset: AtmospherePreset): void {
    if (disposed) return;
    currentAtmospherePreset = preset;
    applyAtmosphere(
      preset,
      threeScene,
      ambientLight,
      directionalLight,
      gridHelper,
      celestialMesh,
    );
    applyVoxelAtmosphere(preset);
  }

  function setRenderMode(mode: RenderQualityMode): void {
    if (disposed) return;
    renderMode = mode;
    cinematic.setEnabled(mode === "cinematic");
    syncShadowFlags();
    if (mode === "cinematic") {
      updateSteveContactShadow(prevRootWorldPos ?? DEFAULT_STEVE_ROOT);
      updateCompanionContactShadow();
    } else {
      steveContactShadow.visible = false;
      companionContactShadow.visible = false;
      pointLightPool.update(emissiveBlocks, cameraPosTuple, 0, false);
    }
  }

  function getRenderMode(): RenderQualityMode {
    return renderMode;
  }

  function setCharacterSkin(preset: CharacterSkinPreset): void {
    if (disposed) return;
    setSteveSkinPreset(steveGroup, preset);
  }

  function setCapeMode(mode: CapeMode): void {
    if (disposed) return;
    setSteveCapeMode(steveGroup, mode);
  }

  function setCustomSkinSource(
    source: HTMLImageElement | HTMLCanvasElement | ImageBitmap,
  ): void {
    if (disposed) return;
    const tex = new THREE.Texture(source);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.flipY = true;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    setSteveSkinTexture(steveGroup, tex);
  }

  function setExpression(expression: FaceExpression): void {
    if (disposed) return;
    setSteveExpression(steveGroup, expression);
  }

  function setHeldItem(itemId: HeldItemId): void {
    if (disposed) return;
    setSteveHeldItem(steveGroup, itemId);
  }

  function clearCompanion(): void {
    if (!companionGroup) return;
    disposeEntityGroup(companionGroup);
    threeScene.remove(companionGroup);
    companionGroup = null;
    companionKind = null;
    companionSkin = null;
    companionHeld = null;
    companionVariant = null;
    companionContactShadow.visible = false;
  }

  function setCompanion(options: CompanionOptions | null): void {
    if (disposed) return;
    if (options === null) {
      clearCompanion();
      return;
    }

    const kind: EntityKind = options.kind ?? "steve";
    if (companionGroup && companionKind !== kind) {
      clearCompanion();
    }

    if (!companionGroup) {
      if (isMobKind(kind)) {
        companionGroup = createEntityGroup(kind);
      } else {
        companionGroup = createSteveGroup();
        companionGroup.userData["entityKind"] = kind;
        companionVariant = "classic";
      }
      companionKind = kind;
      companionSkin = null;
      companionHeld = null;
      companionGroup.name = "companion";
      threeScene.add(companionGroup);
    }

    // Mobs keep the canonical rest pose assigned at creation.
    if (!isMobKind(kind)) {
      const nextSkin: CharacterSkinPreset =
        options.skin ?? (kind === "alex" ? "alex" : "steve");
      if (companionSkin !== nextSkin) {
        setSteveSkinPreset(companionGroup, nextSkin);
        companionSkin = nextSkin;
        companionVariant = nextSkin === "alex" ? "slim" : "classic";
      }
      const nextVariant =
        options.variant ?? (nextSkin === "alex" ? "slim" : "classic");
      if (companionVariant !== nextVariant) {
        setSteveVariant(companionGroup, nextVariant);
        companionVariant = nextVariant;
      }
      const nextHeld = options.heldItem ?? "none";
      if (companionHeld !== nextHeld) {
        setSteveHeldItem(companionGroup, nextHeld);
        companionHeld = nextHeld;
      }
      if (currentScene) {
        const restScene: Scene = { ...currentScene, tracks: [] };
        const restEvaluated = currentSceneIsValid
          ? evaluateValidatedScene(restScene, 0)
          : evaluateScene(restScene, 0);
        updateSteveFromEvaluated(companionGroup, restEvaluated.rig);
      }
    }
    companionGroup.position.set(options.pos[0], options.pos[1], options.pos[2]);
    companionGroup.rotation.set(0, (options.yawDeg * Math.PI) / 180, 0);
    updateCompanionContactShadow();
  }

  function clearWaypointGroup(): void {
    for (const child of [...waypointGroup.children]) {
      disposeObjectResources(child);
      waypointGroup.remove(child);
    }
  }

  function setWeather(mode: WeatherMode): void {
    if (disposed) return;
    particleSystem.setWeather(mode);
  }

  function getWeather(): WeatherMode {
    return particleSystem.getWeather();
  }

  function setBiome(preset: BiomePreset): void {
    if (disposed) return;
    if (!BIOME_PRESET_LIST.includes(preset)) return;
    if (preset === currentBiome) return;
    currentBiome = preset;
    if (mesher !== null) {
      syncChunkMeshes(mesher.setBiome(preset));
    }
  }

  function getBiome(): BiomePreset {
    return currentBiome;
  }

  function spawnBlockBreak(
    pos: Vec3,
    blockId: string,
    props?: Readonly<Record<string, string>>,
  ): void {
    if (disposed) return;
    particleSystem.emitBlockBreak(pos, blockId, props);
  }

  function spawnExplosion(pos: Vec3, radius?: number): void {
    if (disposed) return;
    particleSystem.emitExplosion(pos, radius);
  }

  function spawnWaterSplash(pos: Vec3, impactSpeed?: number): void {
    if (disposed) return;
    particleSystem.emitWaterSplash(pos, impactSpeed);
  }

  function setWalkWaypoints(points: readonly Vec3[]): void {
    if (disposed) return;
    clearWaypointGroup();
    if (points.length === 0) return;

    const markerGeo = new THREE.BoxGeometry(0.28, 0.28, 0.28);
    const startMat = new THREE.MeshBasicMaterial({ color: 0x22c55e });
    const midMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
    const endMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b });

    const linePts: THREE.Vector3[] = [];
    for (let i = 0; i < points.length; i++) {
      const p = points[i]!;
      const mat = i === 0 ? startMat : i === points.length - 1 ? endMat : midMat;
      const m = new THREE.Mesh(markerGeo.clone(), mat.clone());
      m.position.set(p[0] + 0.5, p[1] + 0.22, p[2] + 0.5);
      waypointGroup.add(m);
      linePts.push(new THREE.Vector3(p[0] + 0.5, p[1] + 0.22, p[2] + 0.5));
    }
    markerGeo.dispose();
    startMat.dispose();
    midMat.dispose();
    endMat.dispose();

    if (linePts.length >= 2) {
      const lineGeo = new THREE.BufferGeometry().setFromPoints(linePts);
      const lineMat = new THREE.LineBasicMaterial({ color: 0x38bdf8 });
      const line = new THREE.Line(lineGeo, lineMat);
      waypointGroup.add(line);
    }
  }

  function setLivePlayerPose(pose: LivePlayerPose | null): void {
    if (disposed) return;
    if (pose === null) {
      if (livePlayerActive) {
        livePlayerActive = false;
        steveGroup.visible = true;
        evaluateAndApply(currentFrame);
      }
      return;
    }

    livePlayerActive = true;
    const yawRad = (pose.yawDeg * Math.PI) / 180;
    const pitchRad = (pose.pitchDeg * Math.PI) / 180;

    // Position the player rig using core's exact FK evaluator
    if (currentScene !== null) {
      const liveRigScene: Scene = {
        ...currentScene,
        tracks: [
          {
            targetPath: "steve.root.pos",
            valueType: "vec3",
            keyframes: [{ frame: 0, value: pose.pos, easing: "linear" }],
          },
          {
            targetPath: "steve.root.rot",
            valueType: "vec3",
            keyframes: [{ frame: 0, value: [0, pose.yawDeg, 0], easing: "linear" }],
          },
          {
            targetPath: "steve.head.rot",
            valueType: "vec3",
            keyframes: [{ frame: 0, value: [pose.headPitchDeg, 0, 0], easing: "linear" }],
          },
          {
            targetPath: "steve.leftLeg.rot",
            valueType: "vec3",
            keyframes: [{ frame: 0, value: [pose.legSwingDeg, 0, 0], easing: "linear" }],
          },
          {
            targetPath: "steve.rightLeg.rot",
            valueType: "vec3",
            keyframes: [{ frame: 0, value: [-pose.legSwingDeg, 0, 0], easing: "linear" }],
          },
          {
            targetPath: "steve.leftArm.rot",
            valueType: "vec3",
            keyframes: [{ frame: 0, value: [-pose.armSwingDeg, 0, 0], easing: "linear" }],
          },
          {
            targetPath: "steve.rightArm.rot",
            valueType: "vec3",
            keyframes: [{ frame: 0, value: [pose.armSwingDeg, 0, 0], easing: "linear" }],
          },
        ],
      };
      const evaluated = evaluateScene(liveRigScene, 0);
      updateSteveFromEvaluated(steveGroup, evaluated.rig);
      steveContactShadow.position.set(pose.pos[0], pose.pos[1] + 0.015, pose.pos[2]);
    }

    // Compute camera forward vector (+Z forward at yaw 0)
    const lookX = Math.sin(yawRad) * Math.cos(pitchRad);
    const lookY = Math.sin(pitchRad);
    const lookZ = Math.cos(yawRad) * Math.cos(pitchRad);
    const eyeX = pose.pos[0];
    const eyeY = pose.pos[1] + pose.eyeHeight;
    const eyeZ = pose.pos[2];

    if (pose.view === "firstPerson") {
      steveGroup.visible = false;
      editorCamera.position.set(eyeX, eyeY, eyeZ);
      editorCamera.lookAt(eyeX + lookX, eyeY + lookY, eyeZ + lookZ);
    } else {
      steveGroup.visible = true;
      const dist = 4.2;
      editorCamera.position.set(
        eyeX - lookX * dist,
        eyeY - lookY * dist + 0.9,
        eyeZ - lookZ * dist,
      );
      editorCamera.lookAt(eyeX, eyeY - 0.15, eyeZ);
    }
  }

  function renderNow(): void {
    if (disposed) return;
    const timeSeconds = performance.now() / 1000;
    updateVoxelTime(timeSeconds);
    updateCinematicEffects(timeSeconds);
    particlePool.update(particleSystem);
    if (renderMode === "cinematic") {
      cinematic.render();
    } else {
      renderer.render(threeScene, getActiveCamera());
    }
  }

  function getDomElement(): HTMLCanvasElement {
    return renderer.domElement;
  }

  function resize(): void {
    if (disposed) {
      return;
    }
    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    const aspect = width / height;

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxPixelRatio));
    renderer.setSize(width, height);

    editorCamera.aspect = aspect;
    editorCamera.updateProjectionMatrix();

    sceneCamera.aspect = aspect;
    sceneCamera.updateProjectionMatrix();
    cinematic.setSize(width, height);
  }

  function getStats(): RendererStats {
    return {
      fps: currentFps,
      blockCount,
      drawCalls: renderer.info.render.calls,
      geometries: renderer.info.memory.geometries,
      triangles: renderer.info.render.triangles,
      cameraMode,
    };
  }

  function renderLoop(now: number): void {
    if (disposed) {
      return;
    }
    rafId = requestAnimationFrame(renderLoop);

    if (cameraMode === "editor" && !livePlayerActive) {
      controls.update();
    }

    const timeSeconds = now / 1000;
    if (lastParticleFrameTime === null) {
      lastParticleFrameTime = now;
    }
    const particleDt = Math.min(
      Math.max((now - lastParticleFrameTime) / 1000, 0),
      0.1,
    );
    lastParticleFrameTime = now;
    getActiveCameraWorldPosition(particleCameraPos);
    particleSystem.update(particleDt, particleCameraPos, currentScene);
    particlePool.update(particleSystem);
    updateVoxelTime(timeSeconds);
    updateAtlasAnimations(performance.now());
    updateCinematicEffects(timeSeconds);
    const activeCamera = getActiveCamera();
    if (renderMode === "cinematic") {
      cinematic.render();
    } else {
      renderer.render(threeScene, activeCamera);
    }

    framesSinceSample++;
    const elapsed = now - lastSampleTime;
    if (elapsed >= STATS_INTERVAL_MS) {
      currentFps = Math.round((framesSinceSample * 1000) / elapsed);
      framesSinceSample = 0;
      lastSampleTime = now;
      onStats?.(getStats());
    }
  }

  rafId = requestAnimationFrame(renderLoop);

  function dispose(): void {
    if (disposed) {
      return;
    }
    disposed = true;
    cancelAnimationFrame(rafId);

    controls.dispose();
    disposeChunkMeshes();
    mesher?.dispose();
    mesher = null;
    voxelLookup = null;
    for (const layer of ["opaque", "cutout", "translucent", "emissive"] as const) {
      voxelMaterials[layer].dispose();
    }
    cinematic.dispose();
    pointLightPool.dispose();
    particlePool.dispose();
    particleSystem.clear();
    previousSceneBlocks = null;
    lastParticleFrameTime = null;
    emissiveBlocks = [];
    threeScene.remove(steveContactShadow);
    threeScene.remove(companionContactShadow);
    contactShadowGeo.dispose();
    contactShadowMat.dispose();
    contactShadowTexture.dispose();
    atlasTexture.dispose();
    clearWaypointGroup();
    threeScene.remove(waypointGroup);
    if (companionGroup) {
      disposeEntityGroup(companionGroup);
      threeScene.remove(companionGroup);
      companionGroup = null;
      companionKind = null;
      companionSkin = null;
      companionHeld = null;
      companionVariant = null;
    }
    disposeObjectResources(celestialMesh);
    threeScene.remove(celestialMesh);
    disposeSteveGroup(steveGroup);
    threeScene.remove(steveGroup);

    hoverEdgesGeo.dispose();
    hoverBoxMat.dispose();
    threeScene.remove(hoverBoxMesh);

    hoverFaceGeo.dispose();
    hoverFaceMat.dispose();
    threeScene.remove(hoverFaceMesh);

    ghostBoxGeo.dispose();
    ghostBoxMat.dispose();
    threeScene.remove(ghostBoxMesh);

    selectedEdgesGeo.dispose();
    selectedBoxMat.dispose();
    threeScene.remove(selectedBoxMesh);

    disposeObjectResources(cameraIndicator);
    threeScene.remove(cameraIndicator);

    gridHelper.geometry.dispose();
    if (Array.isArray(gridHelper.material)) {
      for (const mat of gridHelper.material) {
        mat.dispose();
      }
    } else {
      gridHelper.material.dispose();
    }
    threeScene.remove(gridHelper);

    renderer.dispose();
    if (renderer.domElement.parentNode === container) {
      container.removeChild(renderer.domElement);
    }
  }

  return {
    setScene,
    setFrame,
    setCameraMode,
    setLivePlayerPose,
    pickAtClientPoint,
    pickGroundPlane,
    setHoverPreview,
    setSelection,
    setAtmosphere,
    setRenderMode,
    getRenderMode,
    setCharacterSkin,
    setCapeMode,
    setCustomSkinSource,
    setExpression,
    setHeldItem,
    setCompanion,
    setWalkWaypoints,
    setWeather,
    getWeather,
    setBiome,
    getBiome,
    setResourcePackPreset,
    setResourcePackZip,
    setResourcePackFiles,
    getResourcePackInfo,
    spawnBlockBreak,
    spawnExplosion,
    spawnWaterSplash,
    renderNow,
    getDomElement,
    resize,
    getStats,
    dispose,
  };
}

// packages/renderer-three/src/renderer.ts
// Thin, stateless Three.js viewport adapter tuned for integrated Vega GPUs
// (AMD Ryzen 5 3400G): pixelRatio cap, no shadows, single InstancedMesh,
// zero-allocation picking/hover, reusable highlight/ghost meshes, and explicit disposal.

import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { evaluateScene, type Scene, type Vec3 } from "@minecraft-animation-engine/core";
import { BLOCK_CENTER_OFFSET, buildBlockInstanceData } from "./blocks.js";
import {
  configureBlockAtlasMaterial,
  createBlockAtlasTexture,
  getBlockRenderLayer,
  getBlockTileMapping,
  hasBlockTexture,
  type BlockRenderLayer,
} from "./blockAtlas.js";
import {
  getTargetPathsForStevePart,
  isSteveBodyPartId,
  resolveBlockInstanceHit,
  type BlockInstanceEntry,
  type BlockPickHit,
  type EditorSelection,
  type PickResult,
} from "./picking.js";
import {
  createSteveGroup,
  disposeSteveGroup,
  setSteveExpression,
  setSteveHeldItem,
  setSteveSelectionHighlight,
  setSteveSkinPreset,
  setSteveSkinTexture,
  updateSteveFromEvaluated,
} from "./steve.js";
import {
  applyAtmosphere,
  createCelestialMesh,
  type AtmospherePreset,
} from "./atmosphere.js";
import type { CharacterSkinPreset } from "./characterSkins.js";
import type { FaceExpression, HeldItemId } from "./steveProps.js";

export interface CompanionOptions {
  skin: CharacterSkinPreset;
  pos: Vec3;
  yawDeg: number;
  heldItem?: HeldItemId;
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

export interface SceneRenderer {
  setScene(scene: Scene): void;
  setFrame(frame: number): void;
  setCameraMode(mode: CameraMode): void;
  pickAtClientPoint(clientX: number, clientY: number): PickResult;
  pickGroundPlane(clientX: number, clientY: number): Vec3 | null;
  setHoverPreview(options: HoverPreviewOptions): void;
  setSelection(selection: EditorSelection): void;
  setAtmosphere(preset: AtmospherePreset): void;
  setCharacterSkin(preset: CharacterSkinPreset): void;
  setCustomSkinSource(source: HTMLImageElement | HTMLCanvasElement | ImageBitmap): void;
  setExpression(expression: FaceExpression): void;
  setHeldItem(itemId: HeldItemId): void;
  setCompanion(options: CompanionOptions | null): void;
  setWalkWaypoints(points: readonly Vec3[]): void;
  renderNow(): void;
  getDomElement(): HTMLCanvasElement;
  resize(): void;
  getStats(): RendererStats;
  dispose(): void;
}

const DEFAULT_MAX_PIXEL_RATIO = 1.5;
const STATS_INTERVAL_MS = 500;
const FACE_HIGHLIGHT_OFFSET = 0.506;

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
  let companionSkin: CharacterSkinPreset | null = null;
  let companionHeld: HeldItemId | null = null;

  // Walk path waypoint preview group (cubes + connecting line)
  const waypointGroup = new THREE.Group();
  waypointGroup.name = "walkWaypoints";
  threeScene.add(waypointGroup);

  const blockAtlasTexture = createBlockAtlasTexture();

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
  const scratchNormal: Vec3 = [0, 1, 0];
  const raycastTargets: THREE.Object3D[] = [...steveGroup.children];
  const raycastHits: THREE.Intersection[] = [];
  const tmpMatrix = new THREE.Matrix4();
  const tmpColor = new THREE.Color();

  interface BlockLayerMesh {
    mesh: THREE.InstancedMesh;
    entries: BlockInstanceEntry[];
  }

  let blockLayers: BlockLayerMesh[] = [];
  const blockEntriesByMesh = new Map<THREE.Object3D, BlockInstanceEntry[]>();
  let blockCount = 0;
  let currentScene: Scene | null = null;
  let currentFrame = 0;
  let cameraMode: CameraMode = "editor";
  let disposed = false;

  let rafId = 0;
  let framesSinceSample = 0;
  let lastSampleTime = performance.now();
  let currentFps = 0;

  function rebuildRaycastTargets(): void {
    raycastTargets.length = 0;
    for (let i = 0; i < steveGroup.children.length; i++) {
      const child = steveGroup.children[i];
      if (child !== undefined) {
        raycastTargets.push(child);
      }
    }
    for (let i = 0; i < blockLayers.length; i++) {
      const layer = blockLayers[i];
      if (layer !== undefined) {
        raycastTargets.push(layer.mesh);
      }
    }
  }

  function disposeBlockMesh(): void {
    for (const layer of blockLayers) {
      threeScene.remove(layer.mesh);
      layer.mesh.geometry.dispose();
      if (Array.isArray(layer.mesh.material)) {
        for (const mat of layer.mesh.material) {
          mat.dispose();
        }
      } else {
        layer.mesh.material.dispose();
      }
    }
    blockLayers = [];
    blockEntriesByMesh.clear();
    blockCount = 0;
    rebuildRaycastTargets();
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

  function evaluateAndApply(frame: number): void {
    if (currentScene === null) {
      return;
    }

    try {
      const evaluated = evaluateScene(currentScene, frame);
      updateSteveFromEvaluated(steveGroup, evaluated.rig);

      const aspect =
        Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight);
      sceneCamera.fov = evaluated.camera.fov;
      sceneCamera.aspect = aspect;
      sceneCamera.updateProjectionMatrix();
      sceneCamera.matrix.fromArray(evaluated.camera.worldMatrix);
      sceneCamera.matrixWorldNeedsUpdate = true;

      cameraIndicator.matrix.fromArray(evaluated.camera.worldMatrix);
      cameraIndicator.matrixWorldNeedsUpdate = true;

      onWarning?.(null);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      onWarning?.(message);
    }
  }

  function setScene(scene: Scene): void {
    if (disposed) {
      return;
    }

    currentScene = scene;
    disposeBlockMesh();

    const data = buildBlockInstanceData(scene);
    blockCount = data.count;

    if (data.count > 0) {
      // Partition instances by render layer so glass/leaves cut out, water/ice are translucent,
      // and lava/glowstone glow — while keeping only 1-4 draw calls total.
      const buckets: Record<BlockRenderLayer, number[]> = {
        opaque: [],
        cutout: [],
        translucent: [],
        emissive: [],
      };
      for (let i = 0; i < data.count; i++) {
        const entry = data.entries[i];
        const layer = getBlockRenderLayer(entry?.blockId ?? "");
        buckets[layer].push(i);
      }

      const layerOrder: readonly BlockRenderLayer[] = [
        "opaque",
        "cutout",
        "emissive",
        "translucent",
      ];

      for (const layerName of layerOrder) {
        const indices = buckets[layerName];
        if (indices.length === 0) continue;

        const boxGeo = new THREE.BoxGeometry(1, 1, 1);
        const tileIndices = new Float32Array(indices.length * 3);
        const layerEntries: BlockInstanceEntry[] = new Array<BlockInstanceEntry>(indices.length);

        const boxMat = new THREE.MeshStandardMaterial({
          roughness: layerName === "translucent" ? 0.25 : 0.9,
          metalness: 0.0,
          vertexColors: false,
        });

        if (layerName === "cutout") {
          boxMat.alphaTest = 0.5;
          boxMat.transparent = false;
          boxMat.depthWrite = true;
          boxMat.side = THREE.DoubleSide;
        } else if (layerName === "translucent") {
          boxMat.transparent = true;
          boxMat.opacity = 1.0; // driven by per-texel alpha in the atlas (195/255 ≈ 0.76)
          boxMat.depthWrite = false;
          boxMat.side = THREE.FrontSide;
        } else if (layerName === "emissive") {
          boxMat.emissive.setHex(0xffffff);
          boxMat.emissiveMap = blockAtlasTexture;
          boxMat.emissiveIntensity = 0.85;
          boxMat.roughness = 0.6;
        }

        configureBlockAtlasMaterial(boxMat, blockAtlasTexture, layerName);

        const mesh = new THREE.InstancedMesh(boxGeo, boxMat, indices.length);
        mesh.name = layerName === "opaque" ? "blocks" : `blocks_${layerName}`;
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        if (layerName === "translucent") {
          mesh.renderOrder = 2;
        }

        for (let localIdx = 0; localIdx < indices.length; localIdx++) {
          const srcIdx = indices[localIdx]!;
          const entry = data.entries[srcIdx]!;
          layerEntries[localIdx] = entry;

          const mapping = getBlockTileMapping(entry.blockId);
          const tOffset = localIdx * 3;
          tileIndices[tOffset] = mapping.side;
          tileIndices[tOffset + 1] = mapping.top;
          tileIndices[tOffset + 2] = mapping.bottom;

          const mOffset = srcIdx * 16;
          tmpMatrix.fromArray(data.matrices, mOffset);
          mesh.setMatrixAt(localIdx, tmpMatrix);

          if (hasBlockTexture(entry.blockId)) {
            tmpColor.setRGB(1, 1, 1, THREE.SRGBColorSpace);
          } else {
            const cOffset = srcIdx * 3;
            const r = data.colors[cOffset] ?? 1;
            const g = data.colors[cOffset + 1] ?? 1;
            const b = data.colors[cOffset + 2] ?? 1;
            tmpColor.setRGB(r, g, b, THREE.SRGBColorSpace);
          }
          mesh.setColorAt(localIdx, tmpColor);
        }

        boxGeo.setAttribute(
          "aTileIndices",
          new THREE.InstancedBufferAttribute(tileIndices, 3),
        );
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor !== null) {
          mesh.instanceColor.needsUpdate = true;
        }
        mesh.computeBoundingSphere();

        threeScene.add(mesh);
        blockLayers.push({ mesh, entries: layerEntries });
        blockEntriesByMesh.set(mesh, layerEntries);
      }

      rebuildRaycastTargets();
    }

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
    raycastHits.length = 0;
    raycaster.intersectObjects(raycastTargets, false, raycastHits);

    for (let i = 0; i < raycastHits.length; i++) {
      const hit = raycastHits[i];
      if (hit === undefined) {
        continue;
      }

      const layerEntries = blockEntriesByMesh.get(hit.object);
      if (layerEntries !== undefined && hit.instanceId !== undefined && hit.face) {
        scratchNormal[0] = hit.face.normal.x;
        scratchNormal[1] = hit.face.normal.y;
        scratchNormal[2] = hit.face.normal.z;
        return resolveBlockInstanceHit(layerEntries, hit.instanceId, scratchNormal);
      }

      const partId = hit.object.userData["partId"];
      if (isSteveBodyPartId(partId)) {
        return {
          kind: "steve",
          partId,
          targetPaths: getTargetPathsForStevePart(partId),
        };
      }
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
    applyAtmosphere(
      preset,
      threeScene,
      ambientLight,
      directionalLight,
      gridHelper,
      celestialMesh,
    );
  }

  function setCharacterSkin(preset: CharacterSkinPreset): void {
    if (disposed) return;
    setSteveSkinPreset(steveGroup, preset);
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

  function setCompanion(options: CompanionOptions | null): void {
    if (disposed) return;
    if (options === null) {
      if (companionGroup) {
        disposeSteveGroup(companionGroup);
        threeScene.remove(companionGroup);
        companionGroup = null;
        companionSkin = null;
        companionHeld = null;
      }
      return;
    }

    if (!companionGroup) {
      companionGroup = createSteveGroup();
      companionGroup.name = "companion";
      threeScene.add(companionGroup);
    }
    if (companionSkin !== options.skin) {
      setSteveSkinPreset(companionGroup, options.skin);
      companionSkin = options.skin;
    }
    const nextHeld = options.heldItem ?? "none";
    if (companionHeld !== nextHeld) {
      setSteveHeldItem(companionGroup, nextHeld);
      companionHeld = nextHeld;
    }
    if (currentScene) {
      const restEvaluated = evaluateScene(
        { ...currentScene, tracks: [] },
        0,
      );
      updateSteveFromEvaluated(companionGroup, restEvaluated.rig);
    }
    companionGroup.position.set(options.pos[0], options.pos[1], options.pos[2]);
    companionGroup.rotation.set(0, (options.yawDeg * Math.PI) / 180, 0);
  }

  function clearWaypointGroup(): void {
    for (const child of [...waypointGroup.children]) {
      disposeObjectResources(child);
      waypointGroup.remove(child);
    }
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

  function renderNow(): void {
    if (disposed) return;
    renderer.render(threeScene, getActiveCamera());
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

    if (cameraMode === "editor") {
      controls.update();
    }

    const activeCamera = getActiveCamera();
    renderer.render(threeScene, activeCamera);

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
    disposeBlockMesh();
    blockAtlasTexture.dispose();
    clearWaypointGroup();
    threeScene.remove(waypointGroup);
    if (companionGroup) {
      disposeSteveGroup(companionGroup);
      threeScene.remove(companionGroup);
      companionGroup = null;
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
    pickAtClientPoint,
    pickGroundPlane,
    setHoverPreview,
    setSelection,
    setAtmosphere,
    setCharacterSkin,
    setCustomSkinSource,
    setExpression,
    setHeldItem,
    setCompanion,
    setWalkWaypoints,
    renderNow,
    getDomElement,
    resize,
    getStats,
    dispose,
  };
}

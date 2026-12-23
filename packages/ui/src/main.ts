import {
  EASING_MODES,
  evaluateScene,
  type EasingMode,
  type RigPartId,
  type Scene,
  type TrackTargetPath,
  type Vec3,
  type Vec3TrackTargetPath,
} from "@minecraft-animation-engine/core";
import {
  createSceneRenderer,
  getBlockColorHex,
  getTargetPathsForStevePart,
  isClickWithinThreshold,
  type AtmospherePreset,
  type CameraMode,
  type CharacterSkinPreset,
  type EditorSelection,
  type FaceExpression,
  type HeldItemId,
  type RendererStats,
} from "@minecraft-animation-engine/renderer-three";
import {
  buildKfSetOp,
  buildMoveKeyframeOp,
  findKeyframeAt,
} from "./editor/inverse.js";
import {
  reconcileSelectedKeyframe,
  reconcileSelection,
} from "./editor/selection.js";
import { EditorOperationClient } from "./editor/queue.js";
import { validateBlockId, validateCameraInputs } from "./editor/validation.js";
import {
  buildMultiSegmentWalkOp,
  buildWalkAnimationOp,
  type WalkActionMode,
} from "./editor/walkGenerator.js";
import { createTimelineView, type SelectedKeyframeRef } from "./timelineView.js";

type EditorTool = "select" | "place" | "remove";
type ConnectionState = "connected" | "reconnecting" | "disconnected";
type BannerKind = "conflict" | "file" | "ws" | "warning" | "op";

interface HelloMessage {
  type: "hello";
  file: string;
  revision: string;
  scene: Scene;
}

interface SceneMessage {
  type: "scene";
  source: "api" | "external";
  file: string;
  revision: string;
  scene: Scene;
  clientId?: string;
}

interface ErrorMessage {
  type: "error";
  file: string;
  revision: string;
  message: string;
  details?: string[];
}

type ServerMessage = HelloMessage | SceneMessage | ErrorMessage;

interface BannerEntry {
  title: string;
  message: string;
  details?: string[];
  severity: "warning" | "error";
}

const PRESET_BLOCKS: readonly { id: string; label: string }[] = [
  { id: "minecraft:grass_block", label: "Grass" },
  { id: "minecraft:dirt", label: "Dirt" },
  { id: "minecraft:stone", label: "Stone" },
  { id: "minecraft:cobblestone", label: "Cobble" },
  { id: "minecraft:stone_bricks", label: "St.Bricks" },
  { id: "minecraft:deepslate", label: "Deepslate" },
  { id: "minecraft:oak_planks", label: "Oak Planks" },
  { id: "minecraft:spruce_planks", label: "Spruce" },
  { id: "minecraft:birch_planks", label: "Birch" },
  { id: "minecraft:oak_log", label: "Oak Log" },
  { id: "minecraft:oak_leaves", label: "Leaves" },
  { id: "minecraft:sand", label: "Sand" },
  { id: "minecraft:gravel", label: "Gravel" },
  { id: "minecraft:water", label: "Water" },
  { id: "minecraft:lava", label: "Lava" },
  { id: "minecraft:glass", label: "Glass" },
  { id: "minecraft:bedrock", label: "Bedrock" },
  { id: "minecraft:obsidian", label: "Obsidian" },
  { id: "minecraft:bricks", label: "Bricks" },
  { id: "minecraft:snow_block", label: "Snow" },
  { id: "minecraft:ice", label: "Ice" },
  { id: "minecraft:quartz_block", label: "Quartz" },
  { id: "minecraft:gold_block", label: "Gold" },
  { id: "minecraft:iron_block", label: "Iron" },
  { id: "minecraft:diamond_block", label: "Diamond" },
  { id: "minecraft:emerald_block", label: "Emerald" },
  { id: "minecraft:redstone_block", label: "Redstone" },
  { id: "minecraft:lapis_block", label: "Lapis" },
  { id: "minecraft:glowstone", label: "Glowstone" },
  { id: "minecraft:white_wool", label: "White Wool" },
  { id: "minecraft:red_wool", label: "Red Wool" },
  { id: "minecraft:blue_wool", label: "Blue Wool" },
];

const RECONNECT_MIN_MS = 500;
const RECONNECT_MAX_MS = 3000;
const MAX_FRAME_DT_SECONDS = 0.1;

function requireEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing required DOM element: #${id}`);
  return el as T;
}

function getBaseName(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

function buildWebSocketUrl(): string {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}/ws`;
}

function isServerMessage(value: unknown): value is ServerMessage {
  if (!value || typeof value !== "object") return false;
  const c = value as Record<string, unknown>;
  if (c["type"] === "hello") {
    return typeof c["file"] === "string" && typeof c["revision"] === "string" && typeof c["scene"] === "object" && c["scene"] !== null;
  }
  if (c["type"] === "scene") {
    return (c["source"] === "api" || c["source"] === "external") && typeof c["file"] === "string" && typeof c["revision"] === "string" && typeof c["scene"] === "object" && c["scene"] !== null;
  }
  if (c["type"] === "error") {
    return typeof c["file"] === "string" && typeof c["revision"] === "string" && typeof c["message"] === "string";
  }
  return false;
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

function hexToCss(hex: number): string {
  return `#${hex.toString(16).padStart(6, "0")}`;
}

// DOM refs
const viewportContainer = requireEl<HTMLDivElement>("viewport-container");
const sceneFilenameEl = requireEl<HTMLSpanElement>("scene-filename");
const revisionBadgeEl = requireEl<HTMLSpanElement>("revision-badge");
const reloadIndicatorEl = requireEl<HTMLSpanElement>("reload-indicator");
const pendingBadgeEl = requireEl<HTMLSpanElement>("pending-badge");
const statusPillEl = requireEl<HTMLSpanElement>("status-pill");
const statusTextEl = requireEl<HTMLSpanElement>("status-text");

const toolSelectBtn = requireEl<HTMLButtonElement>("tool-select-btn");
const toolPlaceBtn = requireEl<HTMLButtonElement>("tool-place-btn");
const toolRemoveBtn = requireEl<HTMLButtonElement>("tool-remove-btn");
const undoBtn = requireEl<HTMLButtonElement>("undo-btn");
const redoBtn = requireEl<HTMLButtonElement>("redo-btn");
const toggleInspectorBtn = requireEl<HTMLButtonElement>("toggle-inspector-btn");
const inspectorPanelEl = requireEl<HTMLElement>("inspector-panel");

const hudFpsEl = requireEl<HTMLSpanElement>("hud-fps");
const hudBlocksEl = requireEl<HTMLSpanElement>("hud-blocks");
const hudDrawCallsEl = requireEl<HTMLSpanElement>("hud-draw-calls");
const hudGeometriesEl = requireEl<HTMLSpanElement>("hud-geometries");
const viewportHintEl = requireEl<HTMLDivElement>("viewport-hint");

const statusBannerEl = requireEl<HTMLDivElement>("status-banner");
const bannerTitleEl = requireEl<HTMLElement>("banner-title");
const bannerMessageEl = requireEl<HTMLSpanElement>("banner-message");
const bannerDetailsEl = requireEl<HTMLUListElement>("banner-details");
const bannerDismissBtn = requireEl<HTMLButtonElement>("banner-dismiss");

const activeBlockLabelEl = requireEl<HTMLSpanElement>("active-block-label");
const blockPaletteGridEl = requireEl<HTMLDivElement>("block-palette-grid");
const customBlockForm = requireEl<HTMLFormElement>("custom-block-form");
const customBlockInput = requireEl<HTMLInputElement>("custom-block-input");
const customBlockErrorEl = requireEl<HTMLDivElement>("custom-block-error");
const selectSteveRootBtn = requireEl<HTMLButtonElement>("select-steve-root-btn");
const selectCameraBtn = requireEl<HTMLButtonElement>("select-camera-btn");
const inspectorBodyEl = requireEl<HTMLDivElement>("inspector-body");

const playPauseBtn = requireEl<HTMLButtonElement>("play-pause-btn");
const frameSlider = requireEl<HTMLInputElement>("frame-slider");
const frameCounterEl = requireEl<HTMLSpanElement>("frame-counter");
const timeCounterEl = requireEl<HTMLSpanElement>("time-counter");
const timelineKfInfoEl = requireEl<HTMLSpanElement>("timeline-kf-info");
const tlAddKfBtn = requireEl<HTMLButtonElement>("tl-add-kf-btn");
const tlDelKfBtn = requireEl<HTMLButtonElement>("tl-del-kf-btn");
const tlZoomOutBtn = requireEl<HTMLButtonElement>("tl-zoom-out-btn");
const tlZoomInBtn = requireEl<HTMLButtonElement>("tl-zoom-in-btn");
const tlZoomLabelEl = requireEl<HTMLSpanElement>("tl-zoom-label");
const camEditorBtn = requireEl<HTMLButtonElement>("cam-editor-btn");
const camSceneBtn = requireEl<HTMLButtonElement>("cam-scene-btn");
const timelineContainerEl = requireEl<HTMLDivElement>("timeline-container");

// App state
let activeTool: EditorTool = "select";
let activeBlockId = "minecraft:stone";
let selection: EditorSelection = { kind: "steve", partId: "root" };
let activeTrack: TrackTargetPath = "steve.root.pos";
let selectedKeyframe: SelectedKeyframeRef | null = null;
let selectedEasing: EasingMode = "easeInOut";

let currentFrame = 0;
let isPlaying = false;
let rafId: number | null = null;
let lastTickMs: number | null = null;

let socket: WebSocket | null = null;
let reconnectTimer: number | null = null;
let reconnectDelayMs = RECONNECT_MIN_MS;
let hasEverConnected = false;
let isDisposed = false;
let reloadFlashTimer: number | null = null;

const activeBanners = new Map<BannerKind, BannerEntry>();
let currentBannerKey: string | null = null;
let dismissedBannerKey: string | null = null;

function renderBanner(): void {
  const priority: BannerKind[] = ["conflict", "file", "op", "ws", "warning"];
  let chosenKind: BannerKind | null = null;
  let chosenEntry: BannerEntry | null = null;
  for (const kind of priority) {
    const entry = activeBanners.get(kind);
    if (entry) {
      chosenKind = kind;
      chosenEntry = entry;
      break;
    }
  }
  if (!chosenKind || !chosenEntry) {
    statusBannerEl.hidden = true;
    currentBannerKey = null;
    dismissedBannerKey = null;
    return;
  }

  const key = `${chosenKind}:${chosenEntry.title}:${chosenEntry.message}`;
  currentBannerKey = key;
  if (dismissedBannerKey === key) {
    statusBannerEl.hidden = true;
    return;
  }

  statusBannerEl.hidden = false;
  statusBannerEl.classList.toggle("status-banner--error", chosenEntry.severity === "error");
  bannerTitleEl.textContent = chosenEntry.title;
  bannerMessageEl.textContent = chosenEntry.message;
  bannerDetailsEl.innerHTML = "";
  if (chosenEntry.details && chosenEntry.details.length > 0) {
    for (const d of chosenEntry.details) {
      const li = document.createElement("li");
      li.textContent = d;
      bannerDetailsEl.appendChild(li);
    }
    bannerDetailsEl.hidden = false;
  } else {
    bannerDetailsEl.hidden = true;
  }
}

function setBanner(kind: BannerKind, entry: BannerEntry | null): void {
  if (!entry) {
    activeBanners.delete(kind);
  } else {
    activeBanners.set(kind, entry);
  }
  renderBanner();
}

function setConnectionState(state: ConnectionState): void {
  statusPillEl.classList.remove("status-pill--connected", "status-pill--reconnecting", "status-pill--disconnected");
  if (state === "connected") {
    statusPillEl.classList.add("status-pill--connected");
    statusTextEl.textContent = "Connected";
  } else if (state === "reconnecting") {
    statusPillEl.classList.add("status-pill--reconnecting");
    statusTextEl.textContent = "Reconnecting...";
  } else {
    statusPillEl.classList.add("status-pill--disconnected");
    statusTextEl.textContent = "Disconnected";
  }
}

function triggerReloadFlash(source: "api" | "external"): void {
  reloadIndicatorEl.textContent = `Live Reload (${source})`;
  reloadIndicatorEl.hidden = false;
  reloadIndicatorEl.classList.remove("is-flashing");
  void reloadIndicatorEl.offsetWidth;
  reloadIndicatorEl.classList.add("is-flashing");
  if (reloadFlashTimer !== null) window.clearTimeout(reloadFlashTimer);
  reloadFlashTimer = window.setTimeout(() => {
    reloadIndicatorEl.hidden = true;
    reloadIndicatorEl.classList.remove("is-flashing");
    reloadFlashTimer = null;
  }, 1450);
}

function updateStatsHud(stats: RendererStats): void {
  hudFpsEl.textContent = String(Math.round(stats.fps));
  hudBlocksEl.textContent = String(stats.blockCount);
  hudDrawCallsEl.textContent = String(stats.drawCalls);
  hudGeometriesEl.textContent = String(stats.geometries);
}

const renderer = createSceneRenderer(viewportContainer, {
  maxPixelRatio: 1.5,
  onWarning: (warning) => {
    if (warning === null) {
      setBanner("warning", null);
    } else {
      setBanner("warning", {
        title: "Camera / Renderer Warning",
        message: warning,
        severity: "warning",
      });
    }
  },
  onStats: updateStatsHud,
});

const opClient = new EditorOperationClient({
  callbacks: {
    onStateChange: (state) => {
      pendingBadgeEl.hidden = state.pendingCount === 0;
      pendingBadgeEl.textContent =
        state.pendingCount > 1 ? `Saving (${state.pendingCount})...` : "Saving...";

      undoBtn.disabled = !state.history.canUndo || state.pendingCount > 0;
      redoBtn.disabled = !state.history.canRedo || state.pendingCount > 0;
      undoBtn.title = state.history.undoLabel
        ? `Undo: ${state.history.undoLabel} (Ctrl+Z)`
        : "Undo (Ctrl+Z)";
      redoBtn.title = state.history.redoLabel
        ? `Redo: ${state.history.redoLabel} (Ctrl+Shift+Z)`
        : "Redo (Ctrl+Shift+Z)";

      if (
        state.history.invalidated &&
        state.history.invalidationReason &&
        !activeBanners.has("conflict")
      ) {
        setBanner("conflict", {
          title: "External Update / History Reset",
          message: state.history.invalidationReason,
          severity: "warning",
        });
      }
    },
    onSuccess: (res) => {
      setBanner("op", null);
      setBanner("conflict", null);
      applyAuthoritativeScene(res.scene, res.revision);
    },
    onConflict: (conflict) => {
      applyAuthoritativeScene(conflict.scene, conflict.revision);
      setBanner("conflict", {
        title: "Revision Conflict (409)",
        message: conflict.error,
        severity: "error",
      });
    },
    onError: (err) => {
      setBanner("op", {
        title: `Edit Failed (${err.label})`,
        message: err.error,
        severity: "error",
      });
    },
  },
});

const timelineView = createTimelineView(timelineContainerEl, {
  onScrubFrame: (frame) => {
    stopPlayback();
    applyFrame(frame);
  },
  onSelectTrack: (targetPath) => {
    activeTrack = targetPath;
    if (targetPath.startsWith("camera.")) {
      setSelection({ kind: "camera" });
    } else if (targetPath.startsWith("steve.")) {
      const part = targetPath.split(".")[1] as RigPartId;
      setSelection({ kind: "steve", partId: part });
    }
    refreshTimelineAndInspector();
  },
  onSelectKeyframe: (ref) => {
    selectedKeyframe = ref;
    refreshTimelineAndInspector();
  },
  onMoveKeyframe: (targetPath, fromFrame, toFrame) => {
    const scene = opClient.currentScene;
    if (!scene) return;
    const built = buildMoveKeyframeOp(scene, targetPath, fromFrame, toFrame);
    if (!built.ok) {
      setBanner("op", {
        title: "Cannot Move Keyframe",
        message: built.error,
        severity: "warning",
      });
      return;
    }
    void opClient
      .enqueueOp(`Move ${targetPath} ${fromFrame}->${toFrame}`, built.op)
      .then((outcome) => {
        if (outcome.ok) {
          selectedKeyframe = { targetPath, frame: toFrame };
          refreshTimelineAndInspector();
        }
      });
  },
});

function getEvaluatedValueForTarget(scene: Scene, targetPath: TrackTargetPath, frame: number): Vec3 | number {
  try {
    const evaluated = evaluateScene(scene, frame);
    if (targetPath === "camera.pos") return [...evaluated.camera.pos];
    if (targetPath === "camera.target") return [...evaluated.camera.target];
    if (targetPath === "camera.fov") return evaluated.camera.fov;
    if (targetPath === "steve.root.pos") return [...evaluated.rig.root.localPosition];
    const partId = targetPath.split(".")[1] as RigPartId;
    return [...evaluated.rig[partId].localRotationDeg];
  } catch {
    if (targetPath === "camera.fov") return scene.camera.fov;
    if (targetPath === "camera.pos") return [...scene.camera.pos];
    if (targetPath === "camera.target") return [...scene.camera.target];
    return [0, 0, 0];
  }
}

function setTool(tool: EditorTool): void {
  activeTool = tool;
  toolSelectBtn.classList.toggle("is-active", tool === "select");
  toolPlaceBtn.classList.toggle("is-active", tool === "place");
  toolRemoveBtn.classList.toggle("is-active", tool === "remove");
  renderer.setHoverPreview({ hit: null, showGhost: false });

  if (tool === "place") {
    viewportHintEl.textContent = `Place mode (${activeBlockId}): click face or ground · Alt+Click removes`;
  } else if (tool === "remove") {
    viewportHintEl.textContent = "Remove mode: click any block to remove · Orbit: drag";
  } else {
    viewportHintEl.textContent = "Select mode: click block or Steve part · Alt+Click removes block · Orbit: drag";
  }
}

function setSelection(next: EditorSelection): void {
  selection = next;
  renderer.setSelection(next);
  if (next?.kind === "steve") {
    const paths = getTargetPathsForStevePart(next.partId);
    if (!paths.includes(activeTrack)) {
      activeTrack = paths[0] ?? "steve.root.pos";
    }
  } else if (next?.kind === "camera") {
    if (!activeTrack.startsWith("camera.")) {
      activeTrack = "camera.pos";
    }
  }
  refreshTimelineAndInspector();
}

function renderBlockPalette(): void {
  blockPaletteGridEl.innerHTML = "";
  activeBlockLabelEl.textContent = activeBlockId;
  for (const preset of PRESET_BLOCKS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = preset.id === activeBlockId ? "palette-swatch is-active" : "palette-swatch";
    btn.title = preset.id;

    const chip = document.createElement("span");
    chip.className = "palette-chip";
    chip.style.background = hexToCss(getBlockColorHex(preset.id));

    const text = document.createElement("span");
    text.textContent = preset.label;

    btn.appendChild(chip);
    btn.appendChild(text);
    btn.addEventListener("click", () => {
      activeBlockId = preset.id;
      customBlockErrorEl.hidden = true;
      renderBlockPalette();
      if (activeTool === "place") setTool("place");
    });
    blockPaletteGridEl.appendChild(btn);
  }
}

function createVec3ControlCard(options: {
  title: string;
  targetPath: Vec3TrackTargetPath;
  modeNote: string;
  value: Vec3;
  min: number;
  max: number;
  step: number;
  hasKeyframeHere: boolean;
  currentEasing: EasingMode;
  onCommitValue: (nextVal: Vec3, easing: EasingMode) => void;
  onSetKeyframe: (val: Vec3, easing: EasingMode) => void;
  onDeleteKeyframe: () => void;
}): HTMLElement {
  const card = document.createElement("div");
  card.className = "inspector-card";

  const header = document.createElement("div");
  header.className = "inspector-card__title";
  const titleSpan = document.createElement("span");
  titleSpan.textContent = options.title;
  const pathSpan = document.createElement("span");
  pathSpan.className = "mono-tag";
  pathSpan.textContent = options.targetPath;
  header.appendChild(titleSpan);
  header.appendChild(pathSpan);
  card.appendChild(header);

  const note = document.createElement("div");
  note.className = "mode-note";
  note.textContent = options.modeNote;
  card.appendChild(note);

  const draft: Vec3 = [options.value[0], options.value[1], options.value[2]];
  let localEasing: EasingMode = options.currentEasing;

  const axes: readonly ["X", "Y", "Z"] = ["X", "Y", "Z"];
  axes.forEach((axis, idx) => {
    const row = document.createElement("div");
    row.className = "vec3-row";

    const lbl = document.createElement("span");
    lbl.className = "vec3-axis";
    lbl.textContent = axis;

    const slider = document.createElement("input");
    slider.type = "range";
    slider.min = String(options.min);
    slider.max = String(options.max);
    slider.step = String(options.step);
    slider.value = String(Math.max(options.min, Math.min(options.max, draft[idx] ?? 0)));

    const num = document.createElement("input");
    num.type = "number";
    num.className = "num-input";
    num.step = "any";
    num.value = String(Number((draft[idx] ?? 0).toFixed(3)));

    slider.addEventListener("input", () => {
      const n = Number(slider.value);
      if (Number.isFinite(n)) {
        draft[idx] = n;
        num.value = String(n);
      }
    });
    // Commit ONLY on change (pointer release), never on every slider tick
    slider.addEventListener("change", () => {
      const n = Number(slider.value);
      if (Number.isFinite(n)) {
        draft[idx] = n;
        num.value = String(n);
        options.onCommitValue([draft[0], draft[1], draft[2]], localEasing);
      }
    });

    const commitNum = (): void => {
      const n = Number(num.value);
      if (Number.isFinite(n)) {
        draft[idx] = n;
        slider.value = String(Math.max(options.min, Math.min(options.max, n)));
        options.onCommitValue([draft[0], draft[1], draft[2]], localEasing);
      }
    };
    num.addEventListener("change", commitNum);
    num.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        commitNum();
      }
    });

    row.appendChild(lbl);
    row.appendChild(slider);
    row.appendChild(num);
    card.appendChild(row);
  });

  const actions = document.createElement("div");
  actions.className = "kf-actions-row";

  const easingSelect = document.createElement("select");
  easingSelect.className = "easing-select";
  easingSelect.title = "Keyframe easing";
  for (const mode of EASING_MODES) {
    const opt = document.createElement("option");
    opt.value = mode;
    opt.textContent = mode;
    if (mode === localEasing) opt.selected = true;
    easingSelect.appendChild(opt);
  }
  easingSelect.addEventListener("change", () => {
    localEasing = easingSelect.value as EasingMode;
    selectedEasing = localEasing;
  });

  const setKfBtn = document.createElement("button");
  setKfBtn.type = "button";
  setKfBtn.className = "small-btn small-btn--primary";
  setKfBtn.textContent = options.hasKeyframeHere ? "Update KF" : "Set KF";
  setKfBtn.addEventListener("click", () => {
    options.onSetKeyframe([draft[0], draft[1], draft[2]], localEasing);
  });

  const delKfBtn = document.createElement("button");
  delKfBtn.type = "button";
  delKfBtn.className = "small-btn small-btn--danger";
  delKfBtn.textContent = "Delete KF";
  delKfBtn.disabled = !options.hasKeyframeHere;
  delKfBtn.addEventListener("click", options.onDeleteKeyframe);

  actions.appendChild(easingSelect);
  actions.appendChild(setKfBtn);
  actions.appendChild(delKfBtn);
  card.appendChild(actions);

  return card;
}

function renderInspector(): void {
  const scene = opClient.currentScene;
  inspectorBodyEl.innerHTML = "";
  if (!scene) {
    const p = document.createElement("p");
    p.className = "muted-note";
    p.textContent = "Waiting for scene from mc-anim serve...";
    inspectorBodyEl.appendChild(p);
    return;
  }

  const intFrame = Math.round(currentFrame);

  if (selection === null) {
    const p = document.createElement("p");
    p.className = "muted-note";
    p.textContent = "Click a block or Steve part in the viewport, or choose Steve Root / Camera above.";
    inspectorBodyEl.appendChild(p);
    return;
  }

  if (selection.kind === "block") {
    const blockSel = selection;
    const card = document.createElement("div");
    card.className = "inspector-card";
    const titleRow = document.createElement("div");
    titleRow.className = "inspector-card__title";
    const titleLbl = document.createElement("span");
    titleLbl.textContent = "Selected Block";
    const posTag = document.createElement("span");
    posTag.className = "mono-tag";
    posTag.textContent = `[${blockSel.pos.join(", ")}]`;
    titleRow.appendChild(titleLbl);
    titleRow.appendChild(posTag);
    const idNote = document.createElement("div");
    idNote.className = "mode-note";
    idNote.append("Block ID: ");
    const idStrong = document.createElement("strong");
    idStrong.textContent = blockSel.blockId;
    idNote.appendChild(idStrong);
    card.appendChild(titleRow);
    card.appendChild(idNote);
    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "small-btn small-btn--danger";
    delBtn.textContent = "Remove Block";
    delBtn.addEventListener("click", () => {
      void opClient.enqueueOp(`Remove block [${blockSel.pos.join(",")}]`, {
        type: "block.remove",
        pos: [...blockSel.pos],
      });
      setSelection(null);
    });
    card.appendChild(delBtn);
    inspectorBodyEl.appendChild(card);
    return;
  }

  if (selection.kind === "steve") {
    const partId = selection.partId;
    const paths = getTargetPathsForStevePart(partId);
    for (const targetPath of paths) {
      const isPos = targetPath.endsWith(".pos");
      const existingKf = findKeyframeAt(scene, targetPath, intFrame);
      const val = getEvaluatedValueForTarget(scene, targetPath, currentFrame) as Vec3;
      const card = createVec3ControlCard({
        title: isPos ? `Steve ${partId} Pos` : `Steve ${partId} Rot (deg)`,
        targetPath: targetPath as Vec3TrackTargetPath,
        modeNote: existingKf
          ? `Editing keyframe @ frame ${intFrame} (${existingKf.easing})`
          : `Commits kf.set @ frame ${intFrame} (schema stores Steve poses as tracks)`,
        value: val,
        min: isPos ? -10 : -180,
        max: isPos ? 10 : 180,
        step: isPos ? 0.25 : 1,
        hasKeyframeHere: existingKf !== null,
        currentEasing: existingKf?.easing ?? selectedEasing,
        onCommitValue: (nextVal, easing) => {
          void opClient.enqueueOp(
            `Set ${targetPath} @ f${intFrame}`,
            buildKfSetOp(targetPath, intFrame, nextVal, easing),
          );
        },
        onSetKeyframe: (nextVal, easing) => {
          void opClient.enqueueOp(
            `Set KF ${targetPath} @ f${intFrame}`,
            buildKfSetOp(targetPath, intFrame, nextVal, easing),
          );
        },
        onDeleteKeyframe: () => {
          void opClient.enqueueOp(`Delete KF ${targetPath} @ f${intFrame}`, {
            type: "kf.remove",
            targetPath,
            frame: intFrame,
          });
        },
      });
      inspectorBodyEl.appendChild(card);
    }
    return;
  }

  // Camera inspector
  const camPos = getEvaluatedValueForTarget(scene, "camera.pos", currentFrame) as Vec3;
  const camTarget = getEvaluatedValueForTarget(scene, "camera.target", currentFrame) as Vec3;
  const camFov = getEvaluatedValueForTarget(scene, "camera.fov", currentFrame) as number;

  const posTrack = scene.tracks.find((t) => t.targetPath === "camera.pos");
  const targetTrack = scene.tracks.find((t) => t.targetPath === "camera.target");
  const fovTrack = scene.tracks.find((t) => t.targetPath === "camera.fov");

  const posKf = findKeyframeAt(scene, "camera.pos", intFrame);
  const targetKf = findKeyframeAt(scene, "camera.target", intFrame);
  const fovKf = findKeyframeAt(scene, "camera.fov", intFrame);

  const commitCameraPosOrTarget = (
    path: "camera.pos" | "camera.target",
    nextVal: Vec3,
    easing: EasingMode,
  ): void => {
    const checkPos = path === "camera.pos" ? nextVal : camPos;
    const checkTarget = path === "camera.target" ? nextVal : camTarget;
    const valid = validateCameraInputs(checkPos, checkTarget, camFov);
    if (!valid.ok) {
      setBanner("op", { title: "Invalid Camera", message: valid.error, severity: "error" });
      return;
    }
    const track = path === "camera.pos" ? posTrack : targetTrack;
    const kfHere = path === "camera.pos" ? posKf : targetKf;
    if (kfHere !== null) {
      void opClient.enqueueOp(`Update ${path} @ f${intFrame}`, buildKfSetOp(path, intFrame, nextVal, easing));
    } else if (!track || track.keyframes.length === 0) {
      void opClient.enqueueOp(`Set default ${path}`, {
        type: "camera.setDefault",
        ...(path === "camera.pos" ? { pos: nextVal } : { target: nextVal }),
      });
    } else {
      void opClient.enqueueOp(`Set KF ${path} @ f${intFrame}`, buildKfSetOp(path, intFrame, nextVal, easing));
    }
  };

  inspectorBodyEl.appendChild(
    createVec3ControlCard({
      title: "Camera Position",
      targetPath: "camera.pos",
      modeNote: posKf
        ? `Editing keyframe @ frame ${intFrame}`
        : !posTrack || posTrack.keyframes.length === 0
          ? "Editing Base Default (camera.setDefault)"
          : `Interpolated — edits create KF @ frame ${intFrame}`,
      value: camPos,
      min: -25,
      max: 25,
      step: 0.25,
      hasKeyframeHere: posKf !== null,
      currentEasing: posKf?.easing ?? selectedEasing,
      onCommitValue: (v, e) => commitCameraPosOrTarget("camera.pos", v, e),
      onSetKeyframe: (v, e) => {
        const valid = validateCameraInputs(v, camTarget, camFov);
        if (!valid.ok) {
          setBanner("op", { title: "Invalid Camera", message: valid.error, severity: "error" });
          return;
        }
        void opClient.enqueueOp(`Set KF camera.pos @ f${intFrame}`, buildKfSetOp("camera.pos", intFrame, v, e));
      },
      onDeleteKeyframe: () => {
        void opClient.enqueueOp(`Delete KF camera.pos @ f${intFrame}`, {
          type: "kf.remove",
          targetPath: "camera.pos",
          frame: intFrame,
        });
      },
    }),
  );

  inspectorBodyEl.appendChild(
    createVec3ControlCard({
      title: "Camera Target",
      targetPath: "camera.target",
      modeNote: targetKf
        ? `Editing keyframe @ frame ${intFrame}`
        : !targetTrack || targetTrack.keyframes.length === 0
          ? "Editing Base Default (camera.setDefault)"
          : `Interpolated — edits create KF @ frame ${intFrame}`,
      value: camTarget,
      min: -25,
      max: 25,
      step: 0.25,
      hasKeyframeHere: targetKf !== null,
      currentEasing: targetKf?.easing ?? selectedEasing,
      onCommitValue: (v, e) => commitCameraPosOrTarget("camera.target", v, e),
      onSetKeyframe: (v, e) => {
        const valid = validateCameraInputs(camPos, v, camFov);
        if (!valid.ok) {
          setBanner("op", { title: "Invalid Camera", message: valid.error, severity: "error" });
          return;
        }
        void opClient.enqueueOp(`Set KF camera.target @ f${intFrame}`, buildKfSetOp("camera.target", intFrame, v, e));
      },
      onDeleteKeyframe: () => {
        void opClient.enqueueOp(`Delete KF camera.target @ f${intFrame}`, {
          type: "kf.remove",
          targetPath: "camera.target",
          frame: intFrame,
        });
      },
    }),
  );

  // Camera FOV scalar card
  const fovCard = document.createElement("div");
  fovCard.className = "inspector-card";
  fovCard.innerHTML = `
    <div class="inspector-card__title">
      <span>Camera FOV (deg)</span>
      <span class="mono-tag">camera.fov</span>
    </div>
    <div class="mode-note">${
      fovKf
        ? `Editing keyframe @ frame ${intFrame}`
        : !fovTrack || fovTrack.keyframes.length === 0
          ? "Editing Base Default (camera.setDefault)"
          : `Interpolated — edits create KF @ frame ${intFrame}`
    }</div>
  `;

  const fovRow = document.createElement("div");
  fovRow.className = "vec3-row";
  const fovLbl = document.createElement("span");
  fovLbl.className = "vec3-axis";
  fovLbl.textContent = "°";
  const fovSlider = document.createElement("input");
  fovSlider.type = "range";
  fovSlider.min = "10";
  fovSlider.max = "140";
  fovSlider.step = "1";
  fovSlider.value = String(Math.max(10, Math.min(140, camFov)));
  const fovNum = document.createElement("input");
  fovNum.type = "number";
  fovNum.className = "num-input";
  fovNum.step = "any";
  fovNum.value = String(Number(camFov.toFixed(2)));

  let draftFov = camFov;
  const commitFov = (): void => {
    const valid = validateCameraInputs(camPos, camTarget, draftFov);
    if (!valid.ok) {
      setBanner("op", { title: "Invalid FOV", message: valid.error, severity: "error" });
      return;
    }
    if (fovKf !== null) {
      void opClient.enqueueOp(`Update camera.fov @ f${intFrame}`, buildKfSetOp("camera.fov", intFrame, draftFov, selectedEasing));
    } else if (!fovTrack || fovTrack.keyframes.length === 0) {
      void opClient.enqueueOp("Set default camera.fov", { type: "camera.setDefault", fov: draftFov });
    } else {
      void opClient.enqueueOp(`Set KF camera.fov @ f${intFrame}`, buildKfSetOp("camera.fov", intFrame, draftFov, selectedEasing));
    }
  };

  fovSlider.addEventListener("input", () => {
    draftFov = Number(fovSlider.value);
    fovNum.value = String(draftFov);
  });
  fovSlider.addEventListener("change", commitFov);
  const commitFovNum = (): void => {
    const n = Number(fovNum.value);
    if (Number.isFinite(n)) {
      draftFov = n;
      fovSlider.value = String(Math.max(10, Math.min(140, n)));
      commitFov();
    }
  };
  fovNum.addEventListener("change", commitFovNum);
  fovNum.addEventListener("keydown", (e: KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commitFovNum();
    }
  });

  fovRow.appendChild(fovLbl);
  fovRow.appendChild(fovSlider);
  fovRow.appendChild(fovNum);
  fovCard.appendChild(fovRow);

  const fovActions = document.createElement("div");
  fovActions.className = "kf-actions-row";
  const fovSetBtn = document.createElement("button");
  fovSetBtn.type = "button";
  fovSetBtn.className = "small-btn small-btn--primary";
  fovSetBtn.textContent = fovKf ? "Update KF" : "Set KF";
  fovSetBtn.addEventListener("click", () => {
    const valid = validateCameraInputs(camPos, camTarget, draftFov);
    if (!valid.ok) {
      setBanner("op", { title: "Invalid FOV", message: valid.error, severity: "error" });
      return;
    }
    void opClient.enqueueOp(`Set KF camera.fov @ f${intFrame}`, buildKfSetOp("camera.fov", intFrame, draftFov, selectedEasing));
  });
  const fovDelBtn = document.createElement("button");
  fovDelBtn.type = "button";
  fovDelBtn.className = "small-btn small-btn--danger";
  fovDelBtn.textContent = "Delete KF";
  fovDelBtn.disabled = fovKf === null;
  fovDelBtn.addEventListener("click", () => {
    void opClient.enqueueOp(`Delete KF camera.fov @ f${intFrame}`, {
      type: "kf.remove",
      targetPath: "camera.fov",
      frame: intFrame,
    });
  });
  fovActions.appendChild(fovSetBtn);
  fovActions.appendChild(fovDelBtn);
  fovCard.appendChild(fovActions);
  inspectorBodyEl.appendChild(fovCard);
}

function refreshTimelineAndInspector(): void {
  const scene = opClient.currentScene;
  selectedKeyframe = scene ? reconcileSelectedKeyframe(scene, selectedKeyframe) : null;
  timelineView.render(scene, currentFrame, activeTrack, selectedKeyframe);
  renderInspector();

  tlAddKfBtn.disabled = scene === null;
  tlDelKfBtn.disabled = scene === null || selectedKeyframe === null;

  if (scene && selectedKeyframe) {
    const kf = findKeyframeAt(scene, selectedKeyframe.targetPath, selectedKeyframe.frame);
    if (kf) {
      const valStr = Array.isArray(kf.value)
        ? `[${kf.value.map((n) => Number(n.toFixed(1))).join(",")}]`
        : String(Number(kf.value.toFixed(1)));
      timelineKfInfoEl.textContent = `${selectedKeyframe.targetPath} @ f${kf.frame} = ${valStr} (${kf.easing})`;
    } else {
      timelineKfInfoEl.textContent = `Active: ${activeTrack}`;
    }
  } else {
    timelineKfInfoEl.textContent = `Active: ${activeTrack}`;
  }
}

function updatePlaybackReadout(): void {
  const scene = opClient.currentScene;
  if (!scene) {
    frameCounterEl.textContent = "Frame 0 / 0";
    timeCounterEl.textContent = "0.00s";
    frameSlider.max = "0";
    frameSlider.value = "0";
    return;
  }
  const maxFrame = scene.meta.durationFrames;
  const seconds = currentFrame / scene.meta.fps;
  frameSlider.max = String(maxFrame);
  frameSlider.value = String(currentFrame);
  frameCounterEl.textContent = `Frame ${Math.round(currentFrame)} / ${maxFrame}`;
  timeCounterEl.textContent = `${seconds.toFixed(2)}s`;
}

function applyFrame(frame: number): void {
  const scene = opClient.currentScene;
  if (!scene) return;
  currentFrame = Math.max(0, Math.min(scene.meta.durationFrames, frame));
  renderer.setFrame(currentFrame);
  updatePlaybackReadout();
  if (!isPlaying) {
    refreshTimelineAndInspector();
  } else {
    timelineView.render(scene, currentFrame, activeTrack, selectedKeyframe);
  }
}

function setCameraMode(mode: CameraMode): void {
  renderer.setCameraMode(mode);
  const isEditor = mode === "editor";
  camEditorBtn.classList.toggle("is-active", isEditor);
  camEditorBtn.setAttribute("aria-pressed", String(isEditor));
  camSceneBtn.classList.toggle("is-active", !isEditor);
  camSceneBtn.setAttribute("aria-pressed", String(!isEditor));
}

function stopPlayback(): void {
  isPlaying = false;
  lastTickMs = null;
  playPauseBtn.textContent = "Play";
  playPauseBtn.setAttribute("aria-pressed", "false");
  if (rafId !== null) {
    window.cancelAnimationFrame(rafId);
    rafId = null;
  }
}

function tickPlayback(nowMs: number): void {
  const scene = opClient.currentScene;
  if (!isPlaying || !scene) {
    stopPlayback();
    return;
  }
  if (lastTickMs === null) lastTickMs = nowMs;
  const dtSeconds = Math.min(Math.max((nowMs - lastTickMs) / 1000, 0), MAX_FRAME_DT_SECONDS);
  lastTickMs = nowMs;
  const duration = scene.meta.durationFrames;
  if (duration > 0) {
    const nextFrame = (currentFrame + dtSeconds * scene.meta.fps) % duration;
    applyFrame(nextFrame);
  }
  rafId = window.requestAnimationFrame(tickPlayback);
}

function startPlayback(): void {
  const scene = opClient.currentScene;
  if (!scene || scene.meta.durationFrames <= 0) return;
  isPlaying = true;
  lastTickMs = null;
  playPauseBtn.textContent = "Pause";
  playPauseBtn.setAttribute("aria-pressed", "true");
  rafId = window.requestAnimationFrame(tickPlayback);
}

function applyAuthoritativeScene(scene: Scene, revision: string): void {
  revisionBadgeEl.textContent = `rev: ${revision.slice(0, 8)}`;
  revisionBadgeEl.title = `Revision: ${revision}`;

  playPauseBtn.disabled = false;
  frameSlider.disabled = false;
  camEditorBtn.disabled = false;
  camSceneBtn.disabled = false;

  currentFrame = Math.max(0, Math.min(scene.meta.durationFrames, currentFrame));
  selection = reconcileSelection(scene, selection);
  renderer.setScene(scene);
  renderer.setSelection(selection);
  renderer.setFrame(currentFrame);
  updatePlaybackReadout();
  updateStatsHud(renderer.getStats());
  refreshTimelineAndInspector();
}

// Viewport pointer picking (click vs orbit drag + hover preview)
let pointerDownPos: { x: number; y: number; button: number; altKey: boolean } | null = null;
const canvas = renderer.getDomElement();

canvas.addEventListener("pointerdown", (e: PointerEvent) => {
  if (e.button !== 0) return;
  pointerDownPos = { x: e.clientX, y: e.clientY, button: e.button, altKey: e.altKey };
});

canvas.addEventListener("pointermove", (e: PointerEvent) => {
  if (!opClient.currentScene) return;
  const hit = renderer.pickAtClientPoint(e.clientX, e.clientY);
  if (hit && hit.kind === "block") {
    renderer.setHoverPreview({
      hit,
      showGhost: activeTool === "place",
      ghostPos: hit.adjacentPos,
      ghostColorHex: getBlockColorHex(activeBlockId),
    });
  } else if (activeTool === "place") {
    const groundPos = renderer.pickGroundPlane(e.clientX, e.clientY);
    renderer.setHoverPreview({
      hit: null,
      showGhost: groundPos !== null,
      ghostPos: groundPos,
      ghostColorHex: getBlockColorHex(activeBlockId),
    });
  } else {
    renderer.setHoverPreview({ hit: null, showGhost: false });
  }
});

canvas.addEventListener("pointerleave", () => {
  renderer.setHoverPreview({ hit: null, showGhost: false });
});

canvas.addEventListener("pointercancel", () => {
  pointerDownPos = null;
  renderer.setHoverPreview({ hit: null, showGhost: false });
});

canvas.addEventListener("pointerup", (e: PointerEvent) => {
  if (!pointerDownPos || e.button !== 0) return;
  const down = pointerDownPos;
  pointerDownPos = null;

  if (!isClickWithinThreshold(down.x, down.y, e.clientX, e.clientY, 5)) {
    return; // OrbitControls drag, ignore
  }
  if (!opClient.currentScene) return;

  const hit = renderer.pickAtClientPoint(e.clientX, e.clientY);

  // Alt+Click removes clicked block in any mode
  if (down.altKey && hit && hit.kind === "block") {
    void opClient.enqueueOp(`Remove block [${hit.blockPos.join(",")}]`, {
      type: "block.remove",
      pos: [...hit.blockPos],
    });
    return;
  }

  // Click-to-pick walk waypoints mode (A -> B -> C ...)
  if (isPickingWaypoints) {
    const wp: Vec3 | null =
      hit && hit.kind === "block"
        ? [hit.blockPos[0], hit.blockPos[1] + 1, hit.blockPos[2]]
        : renderer.pickGroundPlane(e.clientX, e.clientY);
    if (wp !== null) {
      pickedWaypoints.push(wp);
      renderer.setWalkWaypoints(pickedWaypoints);
      walkClearPathBtn.hidden = pickedWaypoints.length === 0;
      if (pickedWaypoints.length === 1) {
        walkFromX.value = String(wp[0]);
        walkFromY.value = String(wp[1]);
        walkFromZ.value = String(wp[2]);
      } else {
        walkToX.value = String(wp[0]);
        walkToY.value = String(wp[1]);
        walkToZ.value = String(wp[2]);
      }
      updateWalkPreview();
    }
    return;
  }

  if (activeTool === "place") {
    const targetPos =
      hit && hit.kind === "block"
        ? hit.adjacentPos
        : renderer.pickGroundPlane(e.clientX, e.clientY);
    if (targetPos !== null) {
      const check = validateBlockId(activeBlockId);
      if (!check.ok) {
        setBanner("op", { title: "Invalid Block ID", message: check.error, severity: "error" });
        return;
      }
      void opClient.enqueueOp(`Place ${activeBlockId} @ [${targetPos.join(",")}]`, {
        type: "block.set",
        pos: [...targetPos],
        blockId: activeBlockId,
      });
    }
    return;
  }

  if (activeTool === "remove") {
    if (hit && hit.kind === "block") {
      void opClient.enqueueOp(`Remove block [${hit.blockPos.join(",")}]`, {
        type: "block.remove",
        pos: [...hit.blockPos],
      });
    }
    return;
  }

  // Select mode
  if (hit === null) {
    setSelection(null);
  } else if (hit.kind === "block") {
    setSelection({ kind: "block", pos: [...hit.blockPos], blockId: hit.blockId });
  } else if (hit.kind === "steve") {
    setSelection({ kind: "steve", partId: hit.partId });
  }
});

// WebSocket Live Reload connection
function scheduleReconnect(): void {
  if (isDisposed || reconnectTimer !== null) return;
  const delay = reconnectDelayMs;
  reconnectDelayMs = Math.min(RECONNECT_MAX_MS, Math.round(reconnectDelayMs * 1.6));
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = null;
    connectWebSocket();
  }, delay);
}

function connectWebSocket(): void {
  if (isDisposed) return;
  setConnectionState(hasEverConnected ? "reconnecting" : "disconnected");
  const ws = new WebSocket(buildWebSocketUrl());
  socket = ws;

  ws.addEventListener("open", () => {
    hasEverConnected = true;
    reconnectDelayMs = RECONNECT_MIN_MS;
    setConnectionState("connected");
    setBanner("ws", null);
  });

  ws.addEventListener("message", (event: MessageEvent) => {
    if (typeof event.data !== "string") return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(event.data);
    } catch {
      return;
    }
    if (!isServerMessage(parsed)) return;

    if (parsed.type === "hello") {
      sceneFilenameEl.textContent = getBaseName(parsed.file);
      sceneFilenameEl.title = parsed.file;
      opClient.syncFromServer(parsed.scene, parsed.revision, "hello");
      setBanner("file", null);
      applyAuthoritativeScene(parsed.scene, parsed.revision);
    } else if (parsed.type === "scene") {
      sceneFilenameEl.textContent = getBaseName(parsed.file);
      sceneFilenameEl.title = parsed.file;
      opClient.syncFromServer(parsed.scene, parsed.revision, parsed.source, parsed.clientId);
      setBanner("file", null);
      applyAuthoritativeScene(parsed.scene, parsed.revision);
      triggerReloadFlash(parsed.source);
    } else if (parsed.type === "error") {
      setBanner("file", {
        title: `Scene File Error (${getBaseName(parsed.file)})`,
        message: `${parsed.message} Retaining last valid scene.`,
        ...(parsed.details !== undefined ? { details: parsed.details } : {}),
        severity: "error",
      });
    }
  });

  ws.addEventListener("close", () => {
    if (socket === ws) socket = null;
    if (isDisposed) return;
    setConnectionState(hasEverConnected ? "reconnecting" : "disconnected");
    setBanner("ws", {
      title: "Live Reload Disconnected",
      message: "Lost connection to mc-anim serve. Reconnecting automatically while keeping the last valid scene.",
      severity: "warning",
    });
    scheduleReconnect();
  });
}

// Toolbar & keyboard bindings
toolSelectBtn.addEventListener("click", () => setTool("select"));
toolPlaceBtn.addEventListener("click", () => setTool("place"));
toolRemoveBtn.addEventListener("click", () => setTool("remove"));

undoBtn.addEventListener("click", () => void opClient.undo());
redoBtn.addEventListener("click", () => void opClient.redo());

toggleInspectorBtn.addEventListener("click", () => {
  inspectorPanelEl.classList.toggle("is-collapsed");
  renderer.resize();
});

selectSteveRootBtn.addEventListener("click", () => setSelection({ kind: "steve", partId: "root" }));
selectCameraBtn.addEventListener("click", () => setSelection({ kind: "camera" }));

customBlockForm.addEventListener("submit", (e: SubmitEvent) => {
  e.preventDefault();
  const raw = customBlockInput.value.trim();
  const valid = validateBlockId(raw);
  if (!valid.ok) {
    customBlockErrorEl.textContent = valid.error;
    customBlockErrorEl.hidden = false;
    return;
  }
  customBlockErrorEl.hidden = true;
  activeBlockId = raw;
  renderBlockPalette();
  setTool("place");
});

playPauseBtn.addEventListener("click", () => {
  if (isPlaying) stopPlayback();
  else startPlayback();
});

frameSlider.addEventListener("input", () => {
  const next = Number(frameSlider.value);
  if (Number.isFinite(next)) {
    stopPlayback();
    applyFrame(next);
  }
});

tlAddKfBtn.addEventListener("click", () => {
  const scene = opClient.currentScene;
  if (!scene) return;
  const intFrame = Math.round(currentFrame);
  const val = getEvaluatedValueForTarget(scene, activeTrack, currentFrame);
  selectedKeyframe = { targetPath: activeTrack, frame: intFrame };
  void opClient.enqueueOp(
    `Add KF ${activeTrack} @ f${intFrame}`,
    buildKfSetOp(activeTrack, intFrame, val, selectedEasing),
  );
});

tlDelKfBtn.addEventListener("click", () => {
  if (!selectedKeyframe) return;
  const ref = selectedKeyframe;
  selectedKeyframe = null;
  void opClient.enqueueOp(`Delete KF ${ref.targetPath} @ f${ref.frame}`, {
    type: "kf.remove",
    targetPath: ref.targetPath,
    frame: ref.frame,
  });
});

tlZoomInBtn.addEventListener("click", () => {
  const next = timelineView.setZoom(timelineView.getZoom() * 1.5);
  tlZoomLabelEl.textContent = `${next.toFixed(1)}x`;
});

tlZoomOutBtn.addEventListener("click", () => {
  const next = timelineView.setZoom(timelineView.getZoom() / 1.5);
  tlZoomLabelEl.textContent = `${next.toFixed(1)}x`;
});

camEditorBtn.addEventListener("click", () => setCameraMode("editor"));
camSceneBtn.addEventListener("click", () => setCameraMode("scene"));

bannerDismissBtn.addEventListener("click", () => {
  dismissedBannerKey = currentBannerKey;
  statusBannerEl.hidden = true;
});

window.addEventListener("keydown", (e: KeyboardEvent) => {
  if (isTypingTarget(e.target)) return;

  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === "z") {
    e.preventDefault();
    if (e.shiftKey) void opClient.redo();
    else void opClient.undo();
    return;
  }
  if (mod && e.key.toLowerCase() === "y") {
    e.preventDefault();
    void opClient.redo();
    return;
  }

  if (e.code === "Space") {
    e.preventDefault();
    if (isPlaying) stopPlayback();
    else startPlayback();
    return;
  }

  if (e.key === "1") setTool("select");
  else if (e.key === "2") setTool("place");
  else if (e.key === "3") setTool("remove");
  else if ((e.key === "Delete" || e.key === "Backspace") && selectedKeyframe !== null) {
    e.preventDefault();
    const ref = selectedKeyframe;
    selectedKeyframe = null;
    void opClient.enqueueOp(`Delete KF ${ref.targetPath} @ f${ref.frame}`, {
      type: "kf.remove",
      targetPath: ref.targetPath,
      frame: ref.frame,
    });
  }
});

const resizeObserver = new ResizeObserver(() => {
  renderer.resize();
  timelineView.render(opClient.currentScene, currentFrame, activeTrack, selectedKeyframe);
});
resizeObserver.observe(viewportContainer);

// Walk Animator panel wiring (auto-calculates keyframes for walking from A -> B -> C with actions)
const walkPickPathBtn = requireEl<HTMLButtonElement>("walk-pick-path-btn");
const walkClearPathBtn = requireEl<HTMLButtonElement>("walk-clear-path-btn");
const walkFromCurrentBtn = requireEl<HTMLButtonElement>("walk-from-current-btn");
let isPickingWaypoints = false;
const pickedWaypoints: Vec3[] = [];
const walkFromX = requireEl<HTMLInputElement>("walk-from-x");
const walkFromY = requireEl<HTMLInputElement>("walk-from-y");
const walkFromZ = requireEl<HTMLInputElement>("walk-from-z");
const walkToX = requireEl<HTMLInputElement>("walk-to-x");
const walkToY = requireEl<HTMLInputElement>("walk-to-y");
const walkToZ = requireEl<HTMLInputElement>("walk-to-z");
const walkSpeedInput = requireEl<HTMLInputElement>("walk-speed");
const walkStartFrameInput = requireEl<HTMLInputElement>("walk-start-frame");
const walkActionSelect = requireEl<HTMLSelectElement>("walk-action");
const walkCustomFields = requireEl<HTMLElement>("walk-custom-fields");
const walkCustomRArmX = requireEl<HTMLInputElement>("walk-custom-rarm-x");
const walkCustomRArmZ = requireEl<HTMLInputElement>("walk-custom-rarm-z");
const walkCustomLArmX = requireEl<HTMLInputElement>("walk-custom-larm-x");
const walkCustomHeadYaw = requireEl<HTMLInputElement>("walk-custom-head-yaw");
const walkPreviewText = requireEl<HTMLElement>("walk-preview-text");
const walkErrorEl = requireEl<HTMLElement>("walk-error");
const walkGenerateBtn = requireEl<HTMLButtonElement>("walk-generate-btn");

function readWalkInputs() {
  const scene = opClient.currentScene;
  if (!scene) return null;
  const action = walkActionSelect.value as WalkActionMode;
  const customPose =
    action === "custom"
      ? {
          rightArmX: Number(walkCustomRArmX.value),
          rightArmZ: Number(walkCustomRArmZ.value),
          leftArmX: Number(walkCustomLArmX.value),
          headYaw: Number(walkCustomHeadYaw.value),
          headPitch: 0,
        }
      : undefined;
  const baseOpts = {
    speed: Number(walkSpeedInput.value),
    startFrame: Math.round(Number(walkStartFrameInput.value)),
    action,
    customPose,
  };
  if (pickedWaypoints.length >= 2) {
    return buildMultiSegmentWalkOp(scene, pickedWaypoints, baseOpts);
  }
  return buildWalkAnimationOp(scene, {
    ...baseOpts,
    from: [Number(walkFromX.value), Number(walkFromY.value), Number(walkFromZ.value)],
    to: [Number(walkToX.value), Number(walkToY.value), Number(walkToZ.value)],
  });
}

walkPickPathBtn.addEventListener("click", () => {
  isPickingWaypoints = !isPickingWaypoints;
  walkPickPathBtn.classList.toggle("is-active", isPickingWaypoints);
  walkPickPathBtn.textContent = isPickingWaypoints ? "Done Picking" : "Pick Path";
  updateWalkPreview();
});

walkClearPathBtn.addEventListener("click", () => {
  pickedWaypoints.length = 0;
  renderer.setWalkWaypoints([]);
  walkClearPathBtn.hidden = true;
  updateWalkPreview();
});

function updateWalkPreview(): void {
  walkCustomFields.hidden = walkActionSelect.value !== "custom";
  const result = readWalkInputs();
  if (!result) {
    walkPreviewText.textContent = "Connect to a scene to calculate walk keyframes.";
    walkErrorEl.hidden = true;
    return;
  }
  if (!result.ok) {
    walkPreviewText.textContent = "Adjust inputs to preview timing.";
    walkErrorEl.textContent = result.error;
    walkErrorEl.hidden = false;
    return;
  }
  walkErrorEl.hidden = true;
  const s = result.summary;
  const clampNote = s.clamped ? " (clamped to timeline end)" : "";
  const wpNote =
    pickedWaypoints.length >= 2 ? ` · ${pickedWaypoints.length} waypoints` : "";
  walkPreviewText.textContent =
    `Dist: ${s.distance} blk · ${s.durationSeconds.toFixed(2)}s (f${s.startFrame}→f${s.endFrame}) · ` +
    `${s.stepCount} steps · Face ${s.yawDeg}°${wpNote}${clampNote}`;
}

walkFromCurrentBtn.addEventListener("click", () => {
  const scene = opClient.currentScene;
  if (!scene) return;
  const pos = getEvaluatedValueForTarget(scene, "steve.root.pos", currentFrame) as Vec3;
  walkFromX.value = String(Math.round(pos[0] * 100) / 100);
  walkFromY.value = String(Math.round(pos[1] * 100) / 100);
  walkFromZ.value = String(Math.round(pos[2] * 100) / 100);
  walkStartFrameInput.value = String(Math.round(currentFrame));
  updateWalkPreview();
});

for (const el of [
  walkFromX,
  walkFromY,
  walkFromZ,
  walkToX,
  walkToY,
  walkToZ,
  walkSpeedInput,
  walkStartFrameInput,
  walkActionSelect,
  walkCustomRArmX,
  walkCustomRArmZ,
  walkCustomLArmX,
  walkCustomHeadYaw,
]) {
  el.addEventListener("input", updateWalkPreview);
  el.addEventListener("change", updateWalkPreview);
}

walkGenerateBtn.addEventListener("click", () => {
  const result = readWalkInputs();
  if (!result) return;
  if (!result.ok) {
    walkErrorEl.textContent = result.error;
    walkErrorEl.hidden = false;
    return;
  }
  walkErrorEl.hidden = true;
  const s = result.summary;
  activeTrack = "steve.root.pos";
  void opClient
    .enqueueOp(
      `Walk (${s.startFrame}→${s.endFrame}, ${walkActionSelect.value})`,
      result.op,
    )
    .then((outcome) => {
      if (outcome.ok) {
        applyFrame(s.startFrame);
        updateWalkPreview();
      }
    });
});

window.addEventListener("beforeunload", () => {
  isDisposed = true;
  stopPlayback();
  if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
  if (reloadFlashTimer !== null) window.clearTimeout(reloadFlashTimer);
  socket?.close();
  resizeObserver.disconnect();
  renderer.dispose();
});

// Atmosphere preset selector (Day / Sunset / Night / Studio)
const atmosphereSelect = requireEl<HTMLSelectElement>("atmosphere-select");
atmosphereSelect.addEventListener("change", () => {
  renderer.setAtmosphere(atmosphereSelect.value as AtmospherePreset);
});

// Character skin, custom PNG upload, face expressions, held items, and companion
const charSkinSelect = requireEl<HTMLSelectElement>("char-skin-select");
const charExprSelect = requireEl<HTMLSelectElement>("char-expression-select");
const charItemSelect = requireEl<HTMLSelectElement>("char-item-select");
const charUploadSkinBtn = requireEl<HTMLButtonElement>("char-upload-skin-btn");
const charUploadSkinInput = requireEl<HTMLInputElement>("char-upload-skin-input");
const compSkinSelect = requireEl<HTMLSelectElement>("companion-skin-select");
const compItemSelect = requireEl<HTMLSelectElement>("companion-item-select");
const compPosRow = requireEl<HTMLElement>("companion-pos-row");
const compX = requireEl<HTMLInputElement>("companion-x");
const compZ = requireEl<HTMLInputElement>("companion-z");
const compYaw = requireEl<HTMLInputElement>("companion-yaw");

charSkinSelect.addEventListener("change", () => {
  renderer.setCharacterSkin(charSkinSelect.value as CharacterSkinPreset);
});
charExprSelect.addEventListener("change", () => {
  renderer.setExpression(charExprSelect.value as FaceExpression);
});
charItemSelect.addEventListener("change", () => {
  renderer.setHeldItem(charItemSelect.value as HeldItemId);
});

charUploadSkinBtn.addEventListener("click", () => {
  charUploadSkinInput.click();
});
charUploadSkinInput.addEventListener("change", () => {
  const file = charUploadSkinInput.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      renderer.setCustomSkinSource(img);
    };
    img.src = String(reader.result);
  };
  reader.readAsDataURL(file);
});

function syncCompanion(): void {
  const skin = compSkinSelect.value;
  if (skin === "none") {
    compPosRow.hidden = true;
    renderer.setCompanion(null);
    return;
  }
  compPosRow.hidden = false;
  renderer.setCompanion({
    skin: skin as CharacterSkinPreset,
    pos: [Number(compX.value), 0, Number(compZ.value)],
    yawDeg: Number(compYaw.value),
    heldItem: compItemSelect.value as HeldItemId,
  });
}

for (const el of [compSkinSelect, compItemSelect, compX, compZ, compYaw]) {
  el.addEventListener("input", syncCompanion);
  el.addEventListener("change", syncCompanion);
}

// Export: PNG Snapshot & WebM Video (deterministic frame-by-frame capture)
const exportPngBtn = requireEl<HTMLButtonElement>("export-png-btn");
const exportVideoBtn = requireEl<HTMLButtonElement>("export-video-btn");

function triggerDownload(url: string, filename: string): void {
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

exportPngBtn.addEventListener("click", () => {
  renderer.renderNow();
  const dataUrl = renderer.getDomElement().toDataURL("image/png");
  triggerDownload(dataUrl, `mc-anim-f${Math.round(currentFrame)}.png`);
});

let isExportingVideo = false;
exportVideoBtn.addEventListener("click", () => {
  const scene = opClient.currentScene;
  if (!scene || isExportingVideo) return;
  if (typeof MediaRecorder === "undefined") {
    setBanner("op", {
      title: "Export Unsupported",
      message: "Your browser does not support MediaRecorder WebM capture.",
      severity: "error",
    });
    return;
  }

  isExportingVideo = true;
  stopPlayback();
  const prevLabel = exportVideoBtn.textContent;
  exportVideoBtn.disabled = true;

  const stream = renderer.getDomElement().captureStream(scene.meta.fps);
  const mimeType = MediaRecorder.isTypeSupported("video/webm;codecs=vp9")
    ? "video/webm;codecs=vp9"
    : "video/webm";
  const recorder = new MediaRecorder(stream, { mimeType });
  const chunks: BlobPart[] = [];

  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) {
      chunks.push(ev.data);
    }
  };
  recorder.onstop = () => {
    const blob = new Blob(chunks, { type: "video/webm" });
    const url = URL.createObjectURL(blob);
    triggerDownload(url, `mc-anim-${Date.now()}.webm`);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    isExportingVideo = false;
    exportVideoBtn.disabled = false;
    exportVideoBtn.textContent = prevLabel;
  };

  recorder.start();
  const totalFrames = scene.meta.durationFrames;
  const frameIntervalMs = 1000 / scene.meta.fps;
  let f = 0;

  const step = () => {
    if (f > totalFrames) {
      recorder.stop();
      return;
    }
    exportVideoBtn.textContent = `Rec ${f}/${totalFrames}`;
    applyFrame(f);
    renderer.renderNow();
    f += 1;
    window.setTimeout(step, frameIntervalMs);
  };
  step();
});

// Boot
renderBlockPalette();
setTool("select");
setCameraMode("editor");
connectWebSocket();

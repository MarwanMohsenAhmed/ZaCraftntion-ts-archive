import { mountAppShell } from "./appShell.js";
import {
  bakePhysicsToKeyframes,
  EASING_MODES,
  simulateFluids,
  simulateRedstone,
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
  type BiomePreset,
  type CameraMode,
  type CapeMode,
  type CharacterSkinPreset,
  type EditorSelection,
  type FaceExpression,
  type HeldItemId,
  type RenderQualityMode,
  type RendererStats,
  type ResourcePackPreset,
  RESOURCE_PACK_PRESET_LABELS,
  RESOURCE_PACK_PRESET_LIST,
  type WeatherMode,
} from "@minecraft-animation-engine/renderer-three";
import { getEvaluatedValueForTarget } from "./editor/evaluatedTargets.js";
import {
  buildKfSetOp,
  buildMoveKeyframeOp,
  findKeyframeAt,
} from "./editor/inverse.js";
import { createRevisionGate } from "./editor/revisionGate.js";
import {
  muxWebm,
  type WebmCodecId,
  type WebmMuxFrame,
} from "./editor/webmMuxer.js";
import {
  reconcileSelectedKeyframe,
  reconcileSelection,
} from "./editor/selection.js";
import { EditorOperationClient } from "./editor/queue.js";
import {
  cloneBlockProps,
  formatBlockPropsJson,
  parseBlockPropsInput,
} from "./editor/blockProps.js";
import { validateBlockId, validateCameraInputs } from "./editor/validation.js";
import {
  customResourcePackValue,
  DEFAULT_RESOURCE_PACK_VALUE,
  formatResourcePackInfo,
  getResourcePackOptions,
} from "./editor/resourcePackModel.js";
import {
  clampControlValue,
  formatCameraModeNote,
  formatSteveModeNote,
  formatVec3InputValue,
} from "./editor/inspectorModel.js";
import {
  buildMultiSegmentWalkOp,
  buildWalkAnimationOp,
  type WalkActionMode,
} from "./editor/walkGenerator.js";
import {
  LivePlayController,
  createEmptyInput,
} from "./editor/playController.js";
import {
  formatBakeSummary,
  formatSimSummary,
  parseSimulationTicks,
  summarizeRedstoneEvents,
} from "./editor/simulationModel.js";
import { createTimelineView, type SelectedKeyframeRef } from "./timelineView.js";
import {
  buildCompanionOptions,
  isMobCompanionValue,
} from "./editor/uiModel.js";
import {
  computeWaveformPeaks,
  formatAudioTime,
  frameToAudioOffsetSeconds,
} from "./editor/audioWaveform.js";
import { createZipStore, type ZipStoreEntry } from "./editor/zipStore.js";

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
const customBlockPropsInput = requireEl<HTMLInputElement>("custom-block-props-input");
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
const audioUploadBtn = requireEl<HTMLButtonElement>("audio-upload-btn");
const audioFileInput = requireEl<HTMLInputElement>("audio-file-input");
const audioTrackLabelEl = requireEl<HTMLSpanElement>("audio-track-label");
const audioWaveformCanvas = requireEl<HTMLCanvasElement>("audio-waveform");
const audioClearBtn = requireEl<HTMLButtonElement>("audio-clear-btn");

// App state
let activeTool: EditorTool = "select";
let activeBlockId = "minecraft:stone";
let activeBlockProps: Readonly<Record<string, string>> | undefined = undefined;
let selection: EditorSelection = { kind: "steve", partId: "root" };
let activeTrack: TrackTargetPath = "steve.root.pos";
let selectedKeyframe: SelectedKeyframeRef | null = null;
let selectedEasing: EasingMode = "easeInOut";

let currentFrame = 0;
let isPlaying = false;
let rafId: number | null = null;
let lastTickMs: number | null = null;

interface AudioTrackState {
  context: AudioContext | null;
  buffer: AudioBuffer | null;
  source: AudioBufferSourceNode | null;
  peaks: Float32Array | null;
  fileName: string;
  durationSeconds: number;
}

const audioState: AudioTrackState = {
  context: null,
  buffer: null,
  source: null,
  peaks: null,
  fileName: "",
  durationSeconds: 0,
};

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

function setTool(tool: EditorTool): void {
  activeTool = tool;
  toolSelectBtn.classList.toggle("is-active", tool === "select");
  toolPlaceBtn.classList.toggle("is-active", tool === "place");
  toolRemoveBtn.classList.toggle("is-active", tool === "remove");
  renderer.setHoverPreview({ hit: null, showGhost: false });

  if (tool === "place") {
    viewportHintEl.textContent = `Place mode (${formatActiveBlockLabel()}): click face or ground · Alt+Click removes`;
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

function formatActiveBlockLabel(): string {
  if (activeBlockProps === undefined) {
    return activeBlockId;
  }
  return `${activeBlockId} ${formatBlockPropsJson(activeBlockProps)}`;
}

function renderBlockPalette(): void {
  blockPaletteGridEl.innerHTML = "";
  activeBlockLabelEl.textContent = formatActiveBlockLabel();
  for (const preset of PRESET_BLOCKS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className =
      preset.id === activeBlockId && activeBlockProps === undefined
        ? "palette-swatch is-active"
        : "palette-swatch";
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
      activeBlockProps = undefined;
      customBlockPropsInput.value = "";
      customBlockErrorEl.hidden = true;
      renderBlockPalette();
      if (activeTool === "place") setTool("place");
    });
    blockPaletteGridEl.appendChild(btn);
  }
}

interface Vec3CardState {
  value: Vec3;
  modeNote: string;
  hasKeyframeHere: boolean;
  currentEasing: EasingMode;
}

interface Vec3ControlCardHandle {
  element: HTMLElement;
  update(state: Vec3CardState): Vec3CardState;
}

function isActivelyEditing(el: Element): boolean {
  return typeof document !== "undefined" && document.activeElement === el;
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
}): Vec3ControlCardHandle {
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
  const inputs: Array<{ slider: HTMLInputElement; num: HTMLInputElement; idx: number }> = [];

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
    slider.value = String(
      clampControlValue(draft[idx] ?? 0, options.min, options.max),
    );

    const num = document.createElement("input");
    num.type = "number";
    num.className = "num-input";
    num.step = "any";
    num.value = formatVec3InputValue(draft[idx] ?? 0);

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
        slider.value = String(clampControlValue(n, options.min, options.max));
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

    inputs.push({ slider, num, idx });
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

  const update = (state: Vec3CardState): Vec3CardState => {
    note.textContent = state.modeNote;
    for (const { slider, num, idx } of inputs) {
      const raw = state.value[idx] ?? 0;
      const sliderActive = isActivelyEditing(slider);
      const numActive = isActivelyEditing(num);
      if (!sliderActive) {
        slider.value = String(clampControlValue(raw, options.min, options.max));
      }
      if (!numActive) {
        num.value = formatVec3InputValue(raw);
      }
      if (!sliderActive && !numActive) {
        draft[idx] = raw;
      }
    }
    if (!isActivelyEditing(easingSelect)) {
      localEasing = state.currentEasing;
      easingSelect.value = localEasing;
    }
    setKfBtn.textContent = state.hasKeyframeHere ? "Update KF" : "Set KF";
    delKfBtn.disabled = !state.hasKeyframeHere;
    return state;
  };

  return { element: card, update };
}

function getCameraEvaluatedValues(
  scene: Scene,
  frame: number,
): { pos: Vec3; target: Vec3; fov: number } {
  return {
    pos: getEvaluatedValueForTarget(scene, "camera.pos", frame) as Vec3,
    target: getEvaluatedValueForTarget(scene, "camera.target", frame) as Vec3,
    fov: getEvaluatedValueForTarget(scene, "camera.fov", frame) as number,
  };
}

let inspectorFrameUpdater: (() => void) | null = null;

function updateInspectorFrameValues(): void {
  inspectorFrameUpdater?.();
}

function renderInspector(): void {
  const scene = opClient.currentScene;
  inspectorFrameUpdater = null;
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
    if (blockSel.props !== undefined && Object.keys(blockSel.props).length > 0) {
      const propsNote = document.createElement("div");
      propsNote.className = "mode-note";
      propsNote.textContent = `Props: ${formatBlockPropsJson(blockSel.props)}`;
      card.appendChild(propsNote);
    }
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
    const updaters: Array<() => void> = [];
    for (const targetPath of paths) {
      const isPos = targetPath.endsWith(".pos");
      const existingKf = findKeyframeAt(scene, targetPath, intFrame);
      const val = getEvaluatedValueForTarget(scene, targetPath, currentFrame) as Vec3;
      const handle = createVec3ControlCard({
        title: isPos ? `Steve ${partId} Pos (offset)` : `Steve ${partId} Rot (deg)`,
        targetPath: targetPath as Vec3TrackTargetPath,
        modeNote: formatSteveModeNote(intFrame, existingKf?.easing ?? null),
        value: val,
        min: isPos ? -10 : -180,
        max: isPos ? 10 : 180,
        step: isPos ? 0.25 : 1,
        hasKeyframeHere: existingKf !== null,
        currentEasing: existingKf?.easing ?? selectedEasing,
        onCommitValue: (nextVal, easing) => {
          const frame = Math.round(currentFrame);
          void opClient.enqueueOp(
            `Set ${targetPath} @ f${frame}`,
            buildKfSetOp(targetPath, frame, nextVal, easing),
          );
        },
        onSetKeyframe: (nextVal, easing) => {
          const frame = Math.round(currentFrame);
          void opClient.enqueueOp(
            `Set KF ${targetPath} @ f${frame}`,
            buildKfSetOp(targetPath, frame, nextVal, easing),
          );
        },
        onDeleteKeyframe: () => {
          const frame = Math.round(currentFrame);
          void opClient.enqueueOp(`Delete KF ${targetPath} @ f${frame}`, {
            type: "kf.remove",
            targetPath,
            frame,
          });
        },
      });
      inspectorBodyEl.appendChild(handle.element);
      updaters.push(() => {
        const currentScene = opClient.currentScene;
        if (!currentScene) return;
        const frame = Math.round(currentFrame);
        const kf = findKeyframeAt(currentScene, targetPath, frame);
        handle.update({
          value: getEvaluatedValueForTarget(currentScene, targetPath, currentFrame) as Vec3,
          modeNote: formatSteveModeNote(frame, kf?.easing ?? null),
          hasKeyframeHere: kf !== null,
          currentEasing: kf?.easing ?? selectedEasing,
        });
      });
    }
    inspectorFrameUpdater = () => {
      for (const update of updaters) update();
    };
    return;
  }

  // Camera inspector
  const cameraValues = getCameraEvaluatedValues(scene, currentFrame);
  const posKf = findKeyframeAt(scene, "camera.pos", intFrame);
  const targetKf = findKeyframeAt(scene, "camera.target", intFrame);
  const fovKf = findKeyframeAt(scene, "camera.fov", intFrame);
  const posTrack = scene.tracks.find((t) => t.targetPath === "camera.pos");
  const targetTrack = scene.tracks.find((t) => t.targetPath === "camera.target");
  const fovTrack = scene.tracks.find((t) => t.targetPath === "camera.fov");

  const commitCameraPosOrTarget = (
    path: "camera.pos" | "camera.target",
    nextVal: Vec3,
    easing: EasingMode,
  ): void => {
    const currentScene = opClient.currentScene;
    if (!currentScene) return;
    const frame = Math.round(currentFrame);
    const values = getCameraEvaluatedValues(currentScene, currentFrame);
    const checkPos = path === "camera.pos" ? nextVal : values.pos;
    const checkTarget = path === "camera.target" ? nextVal : values.target;
    const valid = validateCameraInputs(checkPos, checkTarget, values.fov);
    if (!valid.ok) {
      setBanner("op", { title: "Invalid Camera", message: valid.error, severity: "error" });
      return;
    }
    const track = currentScene.tracks.find((t) => t.targetPath === path);
    const kfHere = findKeyframeAt(currentScene, path, frame);
    if (kfHere !== null) {
      void opClient.enqueueOp(
        `Update ${path} @ f${frame}`,
        buildKfSetOp(path, frame, nextVal, easing),
      );
    } else if (!track || track.keyframes.length === 0) {
      void opClient.enqueueOp(`Set default ${path}`, {
        type: "camera.setDefault",
        ...(path === "camera.pos" ? { pos: nextVal } : { target: nextVal }),
      });
    } else {
      void opClient.enqueueOp(
        `Set KF ${path} @ f${frame}`,
        buildKfSetOp(path, frame, nextVal, easing),
      );
    }
  };

  const updateCameraVec3 = (path: "camera.pos" | "camera.target", handle: Vec3ControlCardHandle): void => {
    const currentScene = opClient.currentScene;
    if (!currentScene) return;
    const frame = Math.round(currentFrame);
    const kf = findKeyframeAt(currentScene, path, frame);
    const track = currentScene.tracks.find((t) => t.targetPath === path);
    handle.update({
      value: getEvaluatedValueForTarget(currentScene, path, currentFrame) as Vec3,
      modeNote: formatCameraModeNote(
        frame,
        kf !== null,
        track !== undefined && track.keyframes.length > 0,
      ),
      hasKeyframeHere: kf !== null,
      currentEasing: kf?.easing ?? selectedEasing,
    });
  };

  const posHandle = createVec3ControlCard({
    title: "Camera Position",
    targetPath: "camera.pos",
    modeNote: formatCameraModeNote(
      intFrame,
      posKf !== null,
      posTrack !== undefined && posTrack.keyframes.length > 0,
    ),
    value: cameraValues.pos,
    min: -25,
    max: 25,
    step: 0.25,
    hasKeyframeHere: posKf !== null,
    currentEasing: posKf?.easing ?? selectedEasing,
    onCommitValue: (v, e) => commitCameraPosOrTarget("camera.pos", v, e),
    onSetKeyframe: (v, e) => {
      const currentScene = opClient.currentScene;
      if (!currentScene) return;
      const frame = Math.round(currentFrame);
      const values = getCameraEvaluatedValues(currentScene, currentFrame);
      const valid = validateCameraInputs(v, values.target, values.fov);
      if (!valid.ok) {
        setBanner("op", { title: "Invalid Camera", message: valid.error, severity: "error" });
        return;
      }
      void opClient.enqueueOp(
        `Set KF camera.pos @ f${frame}`,
        buildKfSetOp("camera.pos", frame, v, e),
      );
    },
    onDeleteKeyframe: () => {
      const frame = Math.round(currentFrame);
      void opClient.enqueueOp(`Delete KF camera.pos @ f${frame}`, {
        type: "kf.remove",
        targetPath: "camera.pos",
        frame,
      });
    },
  });
  inspectorBodyEl.appendChild(posHandle.element);

  const targetHandle = createVec3ControlCard({
    title: "Camera Target",
    targetPath: "camera.target",
    modeNote: formatCameraModeNote(
      intFrame,
      targetKf !== null,
      targetTrack !== undefined && targetTrack.keyframes.length > 0,
    ),
    value: cameraValues.target,
    min: -25,
    max: 25,
    step: 0.25,
    hasKeyframeHere: targetKf !== null,
    currentEasing: targetKf?.easing ?? selectedEasing,
    onCommitValue: (v, e) => commitCameraPosOrTarget("camera.target", v, e),
    onSetKeyframe: (v, e) => {
      const currentScene = opClient.currentScene;
      if (!currentScene) return;
      const frame = Math.round(currentFrame);
      const values = getCameraEvaluatedValues(currentScene, currentFrame);
      const valid = validateCameraInputs(values.pos, v, values.fov);
      if (!valid.ok) {
        setBanner("op", { title: "Invalid Camera", message: valid.error, severity: "error" });
        return;
      }
      void opClient.enqueueOp(
        `Set KF camera.target @ f${frame}`,
        buildKfSetOp("camera.target", frame, v, e),
      );
    },
    onDeleteKeyframe: () => {
      const frame = Math.round(currentFrame);
      void opClient.enqueueOp(`Delete KF camera.target @ f${frame}`, {
        type: "kf.remove",
        targetPath: "camera.target",
        frame,
      });
    },
  });
  inspectorBodyEl.appendChild(targetHandle.element);

  // Camera FOV scalar card
  const fovCard = document.createElement("div");
  fovCard.className = "inspector-card";
  fovCard.innerHTML = `
    <div class="inspector-card__title">
      <span>Camera FOV (deg)</span>
      <span class="mono-tag">camera.fov</span>
    </div>
    <div class="mode-note">${formatCameraModeNote(
      intFrame,
      fovKf !== null,
      fovTrack !== undefined && fovTrack.keyframes.length > 0,
    )}</div>
  `;
  const fovNoteEl = fovCard.querySelector<HTMLDivElement>(".mode-note");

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
  fovSlider.value = String(clampControlValue(cameraValues.fov, 10, 140));
  const fovNum = document.createElement("input");
  fovNum.type = "number";
  fovNum.className = "num-input";
  fovNum.step = "any";
  fovNum.value = String(Number(cameraValues.fov.toFixed(2)));

  let draftFov = cameraValues.fov;
  const commitFov = (): void => {
    const currentScene = opClient.currentScene;
    if (!currentScene) return;
    const frame = Math.round(currentFrame);
    const values = getCameraEvaluatedValues(currentScene, currentFrame);
    const valid = validateCameraInputs(values.pos, values.target, draftFov);
    if (!valid.ok) {
      setBanner("op", { title: "Invalid FOV", message: valid.error, severity: "error" });
      return;
    }
    const track = currentScene.tracks.find((t) => t.targetPath === "camera.fov");
    const kfHere = findKeyframeAt(currentScene, "camera.fov", frame);
    if (kfHere !== null) {
      void opClient.enqueueOp(
        `Update camera.fov @ f${frame}`,
        buildKfSetOp("camera.fov", frame, draftFov, selectedEasing),
      );
    } else if (!track || track.keyframes.length === 0) {
      void opClient.enqueueOp("Set default camera.fov", { type: "camera.setDefault", fov: draftFov });
    } else {
      void opClient.enqueueOp(
        `Set KF camera.fov @ f${frame}`,
        buildKfSetOp("camera.fov", frame, draftFov, selectedEasing),
      );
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
      fovSlider.value = String(clampControlValue(n, 10, 140));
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
    const currentScene = opClient.currentScene;
    if (!currentScene) return;
    const frame = Math.round(currentFrame);
    const values = getCameraEvaluatedValues(currentScene, currentFrame);
    const valid = validateCameraInputs(values.pos, values.target, draftFov);
    if (!valid.ok) {
      setBanner("op", { title: "Invalid FOV", message: valid.error, severity: "error" });
      return;
    }
    void opClient.enqueueOp(
      `Set KF camera.fov @ f${frame}`,
      buildKfSetOp("camera.fov", frame, draftFov, selectedEasing),
    );
  });
  const fovDelBtn = document.createElement("button");
  fovDelBtn.type = "button";
  fovDelBtn.className = "small-btn small-btn--danger";
  fovDelBtn.textContent = "Delete KF";
  fovDelBtn.disabled = fovKf === null;
  fovDelBtn.addEventListener("click", () => {
    const frame = Math.round(currentFrame);
    void opClient.enqueueOp(`Delete KF camera.fov @ f${frame}`, {
      type: "kf.remove",
      targetPath: "camera.fov",
      frame,
    });
  });
  fovActions.appendChild(fovSetBtn);
  fovActions.appendChild(fovDelBtn);
  fovCard.appendChild(fovActions);
  inspectorBodyEl.appendChild(fovCard);

  inspectorFrameUpdater = () => {
    updateCameraVec3("camera.pos", posHandle);
    updateCameraVec3("camera.target", targetHandle);
    const currentScene = opClient.currentScene;
    if (!currentScene) return;
    const frame = Math.round(currentFrame);
    const kf = findKeyframeAt(currentScene, "camera.fov", frame);
    const track = currentScene.tracks.find((t) => t.targetPath === "camera.fov");
    const value = getEvaluatedValueForTarget(currentScene, "camera.fov", currentFrame) as number;
    if (fovNoteEl) {
      fovNoteEl.textContent = formatCameraModeNote(
        frame,
        kf !== null,
        track !== undefined && track.keyframes.length > 0,
      );
    }
    const sliderActive = isActivelyEditing(fovSlider);
    const numActive = isActivelyEditing(fovNum);
    if (!sliderActive) {
      fovSlider.value = String(clampControlValue(value, 10, 140));
    }
    if (!numActive) {
      fovNum.value = String(Number(value.toFixed(2)));
    }
    if (!sliderActive && !numActive) {
      draftFov = value;
    }
    fovSetBtn.textContent = kf ? "Update KF" : "Set KF";
    fovDelBtn.disabled = kf === null;
  };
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
  timelineView.setFrame(currentFrame);
  updateInspectorFrameValues();
}

function setCameraMode(mode: CameraMode): void {
  renderer.setCameraMode(mode);
  const isEditor = mode === "editor";
  camEditorBtn.classList.toggle("is-active", isEditor);
  camEditorBtn.setAttribute("aria-pressed", String(isEditor));
  camSceneBtn.classList.toggle("is-active", !isEditor);
  camSceneBtn.setAttribute("aria-pressed", String(!isEditor));
}

function stopAudioSource(): void {
  const source = audioState.source;
  audioState.source = null;
  if (!source) return;
  source.onended = null;
  try {
    source.stop();
  } catch {
    // Source already ended or never started.
  }
  try {
    source.disconnect();
  } catch {
    // Ignore disconnect errors on ended sources.
  }
}

function syncAudioToPlayback(): void {
  stopAudioSource();
  const scene = opClient.currentScene;
  const buffer = audioState.buffer;
  const context = audioState.context;
  if (!isPlaying || !scene || !buffer || !context) return;
  if (context.state === "suspended") {
    void context.resume().catch(() => {
      // Browser may reject resume without a user gesture; playback continues silently.
    });
  }
  const offset = frameToAudioOffsetSeconds(currentFrame, scene.meta.fps, buffer.duration);
  if (!(offset < buffer.duration)) return;
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(context.destination);
  source.onended = () => {
    if (audioState.source === source) audioState.source = null;
  };
  try {
    source.start(0, offset);
  } catch {
    try {
      source.disconnect();
    } catch {
      // Ignore disconnect errors.
    }
    return;
  }
  audioState.source = source;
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
  stopAudioSource();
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
    const prevFrame = currentFrame;
    const nextFrame = (currentFrame + dtSeconds * scene.meta.fps) % duration;
    const looped = nextFrame < prevFrame;
    applyFrame(nextFrame);
    if (looped) syncAudioToPlayback();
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
  syncAudioToPlayback();
  rafId = window.requestAnimationFrame(tickPlayback);
}

const authoritativeSceneGate = createRevisionGate();

function applyAuthoritativeScene(scene: Scene, revision: string): void {
  if (!authoritativeSceneGate.shouldApply(revision)) {
    return;
  }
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
      ghostColorHex: getBlockColorHex(activeBlockId, activeBlockProps),
    });
  } else if (activeTool === "place") {
    const groundPos = renderer.pickGroundPlane(e.clientX, e.clientY);
    renderer.setHoverPreview({
      hit: null,
      showGhost: groundPos !== null,
      ghostPos: groundPos,
      ghostColorHex: getBlockColorHex(activeBlockId, activeBlockProps),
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
      const props = cloneBlockProps(activeBlockProps);
      void opClient.enqueueOp(`Place ${formatActiveBlockLabel()} @ [${targetPos.join(",")}]`, {
        type: "block.set",
        pos: [...targetPos],
        blockId: activeBlockId,
        ...(props !== undefined ? { props } : {}),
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
    const props = cloneBlockProps(hit.props);
    setSelection({
      kind: "block",
      pos: [...hit.blockPos],
      blockId: hit.blockId,
      ...(props !== undefined ? { props } : {}),
    });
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
  const parsedProps = parseBlockPropsInput(customBlockPropsInput.value);
  if (!parsedProps.ok) {
    customBlockErrorEl.textContent = parsedProps.error;
    customBlockErrorEl.hidden = false;
    return;
  }
  customBlockErrorEl.hidden = true;
  activeBlockId = raw;
  activeBlockProps = cloneBlockProps(parsedProps.props);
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

// Physics & Simulation panel wiring
const physicsBakeBtn = requireEl<HTMLButtonElement>("physics-bake-btn");
const physicsBakeNote = requireEl<HTMLElement>("physics-bake-note");
const fluidTicksInput = requireEl<HTMLInputElement>("fluid-ticks-input");
const fluidStepBtn = requireEl<HTMLButtonElement>("fluid-step-btn");
const fluidStepNote = requireEl<HTMLElement>("fluid-step-note");
const redstoneTicksInput = requireEl<HTMLInputElement>("redstone-ticks-input");
const redstoneStepBtn = requireEl<HTMLButtonElement>("redstone-step-btn");
const redstoneStepNote = requireEl<HTMLElement>("redstone-step-note");

function showSimulationError(message: string): void {
  setBanner("op", {
    title: "Simulation Failed",
    message,
    severity: "error",
  });
}

function readBakeInputs():
  | { ok: true; startPos: Vec3; to: Vec3; walkSpeed: number; startFrame: number }
  | { ok: false; error: string } {
  const readCoord = (el: HTMLInputElement): number | null => {
    const raw = el.value.trim();
    if (raw === "") return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  };
  const fx = readCoord(walkFromX);
  const fy = readCoord(walkFromY);
  const fz = readCoord(walkFromZ);
  const tx = readCoord(walkToX);
  const ty = readCoord(walkToY);
  const tz = readCoord(walkToZ);
  if (fx === null || fy === null || fz === null) {
    return { ok: false, error: "Walk Animator From (X, Y, Z) must be finite numbers." };
  }
  if (tx === null || ty === null || tz === null) {
    return { ok: false, error: "Walk Animator To (X, Y, Z) must be finite numbers." };
  }

  const speedRaw = walkSpeedInput.value.trim();
  let walkSpeed = 4.317;
  if (speedRaw !== "") {
    walkSpeed = Number(speedRaw);
    if (!Number.isFinite(walkSpeed) || walkSpeed <= 0) {
      return { ok: false, error: "Walk Animator Speed must be a finite number greater than 0." };
    }
  }

  const startFrameRaw = walkStartFrameInput.value.trim();
  let startFrame = 0;
  if (startFrameRaw !== "") {
    startFrame = Number(startFrameRaw);
    if (!Number.isFinite(startFrame) || !Number.isInteger(startFrame) || startFrame < 0) {
      return { ok: false, error: "Walk Animator Start Frame must be a whole number >= 0." };
    }
  }

  return {
    ok: true,
    startPos: [fx, fy, fz],
    to: [tx, ty, tz],
    walkSpeed,
    startFrame,
  };
}

physicsBakeBtn.addEventListener("click", () => {
  try {
    const scene = opClient.currentScene;
    if (!scene) {
      showSimulationError("Connect to a scene before baking physics.");
      return;
    }
    const inputs = readBakeInputs();
    if (!inputs.ok) {
      showSimulationError(inputs.error);
      return;
    }
    const result = bakePhysicsToKeyframes({
      scene,
      startPos: inputs.startPos,
      waypoints: [inputs.to],
      walkSpeed: inputs.walkSpeed,
      startFrame: inputs.startFrame,
    });
    if (result.ops.length === 0) {
      showSimulationError("Physics bake produced no keyframes.");
      return;
    }
    physicsBakeNote.textContent = formatBakeSummary(
      result.samples.length,
      result.ops.length,
      result.events.length,
    );
    void opClient.enqueueOp("Bake physics walk", result.batchOp);
  } catch (error) {
    showSimulationError(error instanceof Error ? error.message : String(error));
  }
});

fluidStepBtn.addEventListener("click", () => {
  try {
    const scene = opClient.currentScene;
    if (!scene) {
      showSimulationError("Connect to a scene before simulating fluids.");
      return;
    }
    const parsed = parseSimulationTicks(fluidTicksInput.value, 1, 200);
    if (!parsed.ok) {
      showSimulationError(parsed.error);
      return;
    }
    const ticks = parsed.value;
    const result = simulateFluids(scene, { maxTicks: ticks });
    if (result.finalOps.length === 0) {
      fluidStepNote.textContent = "No fluid changes";
      return;
    }
    const reactionCount = result.events.filter((e) => e.type === "reaction").length;
    fluidStepNote.textContent = formatSimSummary(
      "Fluid",
      result.snapshots.length,
      result.finalOps.length,
      result.events.length,
      `${reactionCount} reactions`,
    );
    void opClient.enqueueOp(`Fluid sim (${ticks} ticks)`, {
      type: "batch",
      ops: result.finalOps,
    });
  } catch (error) {
    showSimulationError(error instanceof Error ? error.message : String(error));
  }
});

redstoneStepBtn.addEventListener("click", () => {
  try {
    const scene = opClient.currentScene;
    if (!scene) {
      showSimulationError("Connect to a scene before simulating redstone.");
      return;
    }
    const parsed = parseSimulationTicks(redstoneTicksInput.value, 1, 100);
    if (!parsed.ok) {
      showSimulationError(parsed.error);
      return;
    }
    const ticks = parsed.value;
    const result = simulateRedstone(scene, { maxTicks: ticks });
    if (result.finalOps.length === 0) {
      redstoneStepNote.textContent = "No redstone changes";
      return;
    }
    redstoneStepNote.textContent = formatSimSummary(
      "Redstone",
      result.snapshots.length,
      result.finalOps.length,
      result.events.length,
      summarizeRedstoneEvents(result.events),
    );
    void opClient.enqueueOp(`Redstone sim (${ticks} ticks)`, {
      type: "batch",
      ops: result.finalOps,
    });
  } catch (error) {
    showSimulationError(error instanceof Error ? error.message : String(error));
  }
});

window.addEventListener("beforeunload", () => {
  isDisposed = true;
  stopPlayback();
  if (audioState.context && audioState.context.state !== "closed") {
    void audioState.context.close().catch(() => {
      // Context may already be closing.
    });
  }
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
const weatherSelect = requireEl<HTMLSelectElement>("weather-select");
weatherSelect.addEventListener("change", () => {
  renderer.setWeather(weatherSelect.value as WeatherMode);
});
renderer.setWeather(weatherSelect.value as WeatherMode);
const biomeSelect = requireEl<HTMLSelectElement>("biome-select");
biomeSelect.addEventListener("change", () => {
  renderer.setBiome(biomeSelect.value as BiomePreset);
});
renderer.setBiome(biomeSelect.value as BiomePreset);

// Resource / texture pack selector (built-in presets + live zip/folder import)
const resourcePackSelect = requireEl<HTMLSelectElement>("resource-pack-select");
const resourcePackUploadBtn = requireEl<HTMLButtonElement>("resource-pack-upload-btn");
const resourcePackFolderBtn = requireEl<HTMLButtonElement>("resource-pack-folder-btn");
const resourcePackFileInput = requireEl<HTMLInputElement>("resource-pack-file-input");
const resourcePackFolderInput = requireEl<HTMLInputElement>("resource-pack-folder-input");
const resourcePackBaseTitle = resourcePackSelect.title;
let currentPackValue = DEFAULT_RESOURCE_PACK_VALUE;
let currentPackCustomOption: HTMLOptionElement | null = null;

function initializeResourcePackOptions(): void {
  resourcePackSelect.innerHTML = "";
  for (const option of getResourcePackOptions()) {
    const optionEl = document.createElement("option");
    optionEl.value = option.value;
    optionEl.textContent = option.label;
    if (option.value === DEFAULT_RESOURCE_PACK_VALUE) optionEl.selected = true;
    resourcePackSelect.appendChild(optionEl);
  }
}

function removeCustomPackOption(): void {
  if (currentPackCustomOption) {
    currentPackCustomOption.remove();
    currentPackCustomOption = null;
  }
}

function reportResourcePackSuccess(sourceLabel: string): void {
  const info = renderer.getResourcePackInfo();
  resourcePackSelect.title = `${resourcePackBaseTitle} — ${formatResourcePackInfo(sourceLabel, info)}`;
}

function reportResourcePackError(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  setBanner("op", { title: "Resource Pack Failed", message, severity: "error" });
}

initializeResourcePackOptions();
try {
  renderer.setResourcePackPreset(DEFAULT_RESOURCE_PACK_VALUE);
} catch (error) {
  reportResourcePackError(error);
}

resourcePackSelect.addEventListener("change", () => {
  const value = resourcePackSelect.value;
  const previous = currentPackValue;
  if (!(RESOURCE_PACK_PRESET_LIST as readonly string[]).includes(value)) {
    reportResourcePackError(new Error(`Unknown resource pack preset: ${value}`));
    resourcePackSelect.value = previous;
    return;
  }
  const preset = value as ResourcePackPreset;
  try {
    renderer.setResourcePackPreset(preset);
  } catch (error) {
    reportResourcePackError(error);
    resourcePackSelect.value = previous;
    return;
  }
  currentPackValue = preset;
  removeCustomPackOption();
  resourcePackSelect.value = preset;
  reportResourcePackSuccess(RESOURCE_PACK_PRESET_LABELS[preset]);
});

async function applyImportedPack(
  apply: () => Promise<void>,
  customName: string,
  input: HTMLInputElement,
): Promise<void> {
  const previous = currentPackValue;
  try {
    await apply();
  } catch (error) {
    reportResourcePackError(error);
    resourcePackSelect.value = previous;
    return;
  } finally {
    input.value = "";
  }
  removeCustomPackOption();
  const option = document.createElement("option");
  option.value = customResourcePackValue(customName);
  option.textContent = `Pack: ${customName}`;
  resourcePackSelect.appendChild(option);
  currentPackCustomOption = option;
  resourcePackSelect.value = option.value;
  currentPackValue = option.value;
  reportResourcePackSuccess(`Pack: ${customName}`);
}

resourcePackUploadBtn.addEventListener("click", () => {
  resourcePackFileInput.click();
});
resourcePackFileInput.addEventListener("change", () => {
  const file = resourcePackFileInput.files?.[0];
  if (!file) return;
  void applyImportedPack(
    async () => {
      const buffer = await file.arrayBuffer();
      await renderer.setResourcePackZip(new Uint8Array(buffer));
    },
    file.name,
    resourcePackFileInput,
  );
});

resourcePackFolderBtn.addEventListener("click", () => {
  resourcePackFolderInput.click();
});
resourcePackFolderInput.addEventListener("change", () => {
  const fileList = resourcePackFolderInput.files;
  if (!fileList || fileList.length === 0) return;
  const entries = Array.from(fileList);
  const rootName = entries[0]?.webkitRelativePath.split("/")[0] || "Folder";
  void applyImportedPack(
    async () => {
      const loaded = await Promise.all(
        entries.map(async (file) => {
          const key = file.webkitRelativePath || file.name;
          const buffer = await file.arrayBuffer();
          return [key, new Uint8Array(buffer)] as const;
        }),
      );
      await renderer.setResourcePackFiles(Object.fromEntries(loaded));
    },
    rootName,
    resourcePackFolderInput,
  );
});

// Live Render Mode toggle (Fast edit vs. Cinematic shaders: shadows + bloom + ACES + grade)
const renderModeBtn = requireEl<HTMLButtonElement>("render-mode-btn");
function updateRenderModeBtn(mode: RenderQualityMode): void {
  renderModeBtn.textContent = mode === "cinematic" ? "Cinematic" : "Fast";
  renderModeBtn.classList.toggle("is-active", mode === "cinematic");
}
renderModeBtn.addEventListener("click", () => {
  const next: RenderQualityMode =
    renderer.getRenderMode() === "cinematic" ? "fast" : "cinematic";
  renderer.setRenderMode(next);
  updateRenderModeBtn(next);
});

// Character skin, custom PNG upload, face expressions, held items, and companion
const charSkinSelect = requireEl<HTMLSelectElement>("char-skin-select");
const charCapeSelect = requireEl<HTMLSelectElement>("char-cape-select");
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
charCapeSelect.addEventListener("change", () => {
  renderer.setCapeMode(charCapeSelect.value as CapeMode);
});
renderer.setCapeMode(charCapeSelect.value as CapeMode);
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
  const value = compSkinSelect.value;
  const isMob = isMobCompanionValue(value);
  compItemSelect.disabled = isMob;
  const options = buildCompanionOptions(
    value,
    [Number(compX.value), 0, Number(compZ.value)],
    Number(compYaw.value),
    compItemSelect.value as HeldItemId,
  );
  if (!options) {
    compPosRow.hidden = true;
    renderer.setCompanion(null);
    return;
  }
  compPosRow.hidden = false;
  renderer.setCompanion(options);
}

for (const el of [compSkinSelect, compItemSelect, compX, compZ, compYaw]) {
  el.addEventListener("input", syncCompanion);
  el.addEventListener("change", syncCompanion);
}

// Timeline audio track: import WAV/MP3, waveform preview, playback sync.
let audioImportToken = 0;

function getAudioContextCtor(): typeof AudioContext | undefined {
  const legacy = window as unknown as { webkitAudioContext?: typeof AudioContext };
  return window.AudioContext ?? legacy.webkitAudioContext;
}

function drawAudioWaveform(): void {
  const ctx = audioWaveformCanvas.getContext("2d");
  if (!ctx) return;
  const dpr = window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
  const cssWidth = audioWaveformCanvas.clientWidth > 0 ? audioWaveformCanvas.clientWidth : 480;
  const cssHeight = audioWaveformCanvas.clientHeight > 0 ? audioWaveformCanvas.clientHeight : 44;
  const pixelWidth = Math.max(1, Math.round(cssWidth * dpr));
  const pixelHeight = Math.max(1, Math.round(cssHeight * dpr));
  if (audioWaveformCanvas.width !== pixelWidth) audioWaveformCanvas.width = pixelWidth;
  if (audioWaveformCanvas.height !== pixelHeight) audioWaveformCanvas.height = pixelHeight;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssWidth, cssHeight);

  const peaks = audioState.peaks;
  if (!peaks || peaks.length === 0) return;
  const mid = cssHeight / 2;
  const slot = cssWidth / peaks.length;
  const barWidth = Math.max(1, slot * 0.7);
  ctx.fillStyle = "#38bdf8";
  for (let i = 0; i < peaks.length; i += 1) {
    const amp = Math.max(0, Math.min(1, peaks[i] ?? 0));
    const height = Math.max(1, amp * (cssHeight - 4));
    ctx.fillRect(i * slot + (slot - barWidth) / 2, mid - height / 2, barWidth, height);
  }
}

function resetAudioTrack(): void {
  audioImportToken += 1;
  if (isPlaying) stopPlayback();
  else stopAudioSource();
  const context = audioState.context;
  audioState.context = null;
  audioState.buffer = null;
  audioState.source = null;
  audioState.peaks = null;
  audioState.fileName = "";
  audioState.durationSeconds = 0;
  if (context && context.state !== "closed") {
    void context.close().catch(() => {
      // Context may already be closing.
    });
  }
  audioTrackLabelEl.textContent = "No audio track";
  audioTrackLabelEl.title = "";
  audioClearBtn.hidden = true;
  audioUploadBtn.textContent = "Import Audio";
  audioFileInput.value = "";
  drawAudioWaveform();
}

audioUploadBtn.addEventListener("click", () => {
  audioFileInput.click();
});

audioFileInput.addEventListener("change", () => {
  const file = audioFileInput.files?.[0];
  if (!file) return;
  const token = ++audioImportToken;
  void (async () => {
    const AudioCtor = getAudioContextCtor();
    if (!AudioCtor) {
      setBanner("op", {
        title: "Audio Unsupported",
        message: "This browser does not expose the Web Audio API (AudioContext).",
        severity: "error",
      });
      audioFileInput.value = "";
      return;
    }
    try {
      const context = audioState.context ?? new AudioCtor();
      audioState.context = context;
      if (context.state === "suspended") {
        try {
          await context.resume();
        } catch {
          // Decoding still works while suspended; playback resume is retried on play.
        }
      }
      const arrayBuffer = await file.arrayBuffer();
      if (token !== audioImportToken) return;
      const buffer = await context.decodeAudioData(arrayBuffer);
      if (token !== audioImportToken) return;

      stopAudioSource();
      audioState.buffer = buffer;
      audioState.fileName = file.name;
      audioState.durationSeconds = buffer.duration;

      const channels = buffer.numberOfChannels;
      const length = buffer.length;
      const mono = new Float32Array(length);
      for (let ch = 0; ch < channels; ch += 1) {
        const channelData = buffer.getChannelData(ch);
        const count = Math.min(length, channelData.length);
        for (let i = 0; i < count; i += 1) {
          mono[i] = mono[i]! + (channelData[i] ?? 0);
        }
      }
      if (channels > 1) {
        for (let i = 0; i < length; i += 1) {
          mono[i] = mono[i]! / channels;
        }
      }
      audioState.peaks = computeWaveformPeaks(mono, 160);

      audioTrackLabelEl.textContent = `${file.name} · ${formatAudioTime(buffer.duration)}`;
      audioTrackLabelEl.title = file.name;
      audioClearBtn.hidden = false;
      audioUploadBtn.textContent = "Replace Audio";
      drawAudioWaveform();
      if (isPlaying) syncAudioToPlayback();
    } catch (err) {
      if (token !== audioImportToken) return;
      const message = err instanceof Error ? err.message : String(err);
      setBanner("op", {
        title: "Audio Import Failed",
        message: `Could not decode "${file.name}": ${message}`,
        severity: "error",
      });
    } finally {
      if (token === audioImportToken) audioFileInput.value = "";
    }
  })();
});

audioClearBtn.addEventListener("click", () => {
  resetAudioTrack();
});

window.addEventListener("resize", () => {
  if (audioState.peaks) drawAudioWaveform();
});

// Export: PNG Snapshot, PNG Sequence ZIP & WebM Video (deterministic frame-by-frame capture)
const exportPngBtn = requireEl<HTMLButtonElement>("export-png-btn");
const exportPngSeqBtn = requireEl<HTMLButtonElement>("export-png-seq-btn");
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
  // Always render PNG snapshots with Cinematic shaders enabled, then restore edit mode
  stopPlayback();
  const prevMode = renderer.getRenderMode();
  if (prevMode !== "cinematic") {
    renderer.setRenderMode("cinematic");
  }
  renderer.renderNow();
  const dataUrl = renderer.getDomElement().toDataURL("image/png");
  if (prevMode !== "cinematic") {
    renderer.setRenderMode(prevMode);
  }
  triggerDownload(dataUrl, `mc-anim-f${Math.round(currentFrame)}.png`);
});

let isExportingPngSeq = false;
let pngSeqCancelled = false;
const exportPngSeqIdleLabel = exportPngSeqBtn.textContent?.trim() || "PNG Sequence";
const exportPngSeqIdleTitle = exportPngSeqBtn.title;

function setPngSeqProgress(frame: number, totalFrames: number): void {
  exportPngSeqBtn.textContent = `Cancel (${frame}/${totalFrames})`;
}

function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolvePromise, rejectPromise) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        rejectPromise(new Error("Canvas produced no PNG data."));
        return;
      }
      void blob
        .arrayBuffer()
        .then((buffer) => resolvePromise(new Uint8Array(buffer)))
        .catch((err: unknown) => rejectPromise(err));
    }, "image/png");
  });
}

async function runPngSequenceExport(scene: Scene): Promise<void> {
  isExportingPngSeq = true;
  pngSeqCancelled = false;
  stopPlayback();
  const prevMode = renderer.getRenderMode();
  const prevFrame = currentFrame;
  if (prevMode !== "cinematic") {
    renderer.setRenderMode("cinematic");
  }
  exportPngSeqBtn.title = "Click to cancel PNG sequence export";
  const canvas = renderer.getDomElement();
  const totalFrames = Math.max(1, scene.meta.durationFrames);
  const entries: ZipStoreEntry[] = [];
  setPngSeqProgress(0, totalFrames);

  try {
    for (let f = 0; f < totalFrames; f += 1) {
      if (pngSeqCancelled) break;
      setPngSeqProgress(f, totalFrames);
      renderer.setFrame(f);
      renderer.renderNow();
      const data = await canvasToPngBytes(canvas);
      if (pngSeqCancelled) break;
      entries.push({
        name: `frame_${String(f).padStart(4, "0")}.png`,
        data,
      });
      if (f % 4 === 3) {
        // Let cancel clicks and progress repaints run while capturing.
        await yieldToEventLoop();
      }
    }
    if (pngSeqCancelled) return;
    if (entries.length === 0) {
      throw new Error("No PNG frames were captured.");
    }
    const bytes = createZipStore(entries);
    const buffer = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(buffer).set(bytes);
    const blob = new Blob([buffer], { type: "application/zip" });
    const url = URL.createObjectURL(blob);
    triggerDownload(url, `mc-anim-frames-${Date.now()}.zip`);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  } catch (err) {
    if (!pngSeqCancelled) {
      const message = err instanceof Error ? err.message : String(err);
      setBanner("op", { title: "PNG Sequence Export Failed", message, severity: "error" });
    }
  } finally {
    isExportingPngSeq = false;
    pngSeqCancelled = false;
    if (prevMode !== "cinematic") {
      renderer.setRenderMode(prevMode);
    }
    applyFrame(prevFrame);
    exportPngSeqBtn.textContent = exportPngSeqIdleLabel;
    exportPngSeqBtn.title = exportPngSeqIdleTitle;
  }
}

exportPngSeqBtn.addEventListener("click", () => {
  if (isExportingPngSeq) {
    pngSeqCancelled = true;
    exportPngSeqBtn.textContent = "Cancelling…";
    return;
  }
  const scene = opClient.currentScene;
  if (!scene) return;
  void runPngSequenceExport(scene);
});

let isExportingVideo = false;
let videoExportCancelled = false;
const exportVideoIdleLabel = exportVideoBtn.textContent ?? "Export WebM";
const exportVideoIdleTitle = exportVideoBtn.title;

interface WebCodecsVideoChoice {
  config: VideoEncoderConfig;
  codecId: WebmCodecId;
}

function setExportProgress(frame: number, totalFrames: number): void {
  exportVideoBtn.textContent = `Cancel Export (${frame}/${totalFrames})`;
}

function finishWebmDownload(bytes: Uint8Array): void {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  const blob = new Blob([buffer], { type: "video/webm" });
  const url = URL.createObjectURL(blob);
  triggerDownload(url, `mc-anim-${Date.now()}.webm`);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, 0);
  });
}

async function pickWebCodecsChoice(
  width: number,
  height: number,
  fps: number,
): Promise<WebCodecsVideoChoice | null> {
  if (typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined") {
    return null;
  }
  const candidates: Array<{ codec: string; codecId: WebmCodecId }> = [
    { codec: "vp09.00.10.08", codecId: "V_VP9" },
    { codec: "vp8", codecId: "V_VP8" },
  ];
  for (const candidate of candidates) {
    const config: VideoEncoderConfig = {
      codec: candidate.codec,
      width,
      height,
      bitrate: 4_000_000,
      framerate: fps,
      latencyMode: "quality",
    };
    try {
      const support = await VideoEncoder.isConfigSupported(config);
      if (support.supported) {
        return { config, codecId: candidate.codecId };
      }
    } catch {
      // Try the next candidate codec.
    }
  }
  return null;
}

async function exportWithWebCodecs(
  canvas: HTMLCanvasElement,
  totalFrames: number,
  fps: number,
  choice: WebCodecsVideoChoice,
): Promise<void> {
  const chunks: EncodedVideoChunk[] = [];
  let encoderError: Error | null = null;
  const encoder = new VideoEncoder({
    output: (chunk) => {
      chunks.push(chunk);
    },
    error: (err) => {
      encoderError = err instanceof Error ? err : new Error(String(err));
    },
  });
  encoder.configure(choice.config);
  const keyframeInterval = Math.max(1, Math.round(fps));
  const frameDurationUs = 1_000_000 / fps;

  try {
    for (let f = 0; f < totalFrames; f += 1) {
      if (videoExportCancelled) return;
      if (encoderError !== null) throw encoderError;
      setExportProgress(f, totalFrames);
      renderer.setFrame(f);
      renderer.renderNow();
      const timestampUs = Math.round((f * 1_000_000) / fps);
      const frame = new VideoFrame(canvas, {
        timestamp: timestampUs,
        duration: Math.round(frameDurationUs),
      });
      try {
        encoder.encode(frame, { keyFrame: f === 0 || f % keyframeInterval === 0 });
      } finally {
        frame.close();
      }
      while (encoder.encodeQueueSize > 8 && encoderError === null) {
        await yieldToEventLoop();
      }
      if (f % 8 === 7) {
        // Let cancel clicks and progress repaints run while encoding.
        await yieldToEventLoop();
      }
    }
    await encoder.flush();
    if (encoderError !== null) throw encoderError;
    if (videoExportCancelled) return;
  } finally {
    if (encoder.state !== "closed") {
      encoder.close();
    }
  }

  const frames: WebmMuxFrame[] = chunks.map((chunk) => {
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    return {
      timestampMs: chunk.timestamp / 1000,
      data,
      keyframe: chunk.type === "key",
    };
  });
  if (frames.length === 0) {
    throw new Error("Video encoder produced no frames.");
  }
  const bytes = muxWebm({
    codecId: choice.codecId,
    width: choice.config.width,
    height: choice.config.height,
    durationMs: Math.round((totalFrames * 1000) / fps),
    defaultDurationNs: Math.round(1_000_000_000 / fps),
    frames,
  });
  finishWebmDownload(bytes);
}

async function exportWithMediaRecorder(
  canvas: HTMLCanvasElement,
  totalFrames: number,
  fps: number,
): Promise<void> {
  const mimeType = MediaRecorder.isTypeSupported("video/webm;codecs=vp9")
    ? "video/webm;codecs=vp9"
    : "video/webm";

  let stream = canvas.captureStream(0);
  let videoTrack = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack | undefined;
  const canRequestFrames = typeof videoTrack?.requestFrame === "function";
  if (!canRequestFrames) {
    for (const track of stream.getTracks()) track.stop();
    stream = canvas.captureStream(fps);
  }

  const recorder = new MediaRecorder(stream, { mimeType });
  const chunks: Blob[] = [];
  const stopped = new Promise<void>((resolvePromise) => {
    recorder.onstop = () => resolvePromise();
  });
  recorder.ondataavailable = (ev) => {
    if (ev.data.size > 0) chunks.push(ev.data);
  };

  recorder.start();
  const frameIntervalMs = 1000 / fps;
  const startTimeMs = performance.now();
  try {
    for (let f = 0; f < totalFrames; f += 1) {
      if (videoExportCancelled) break;
      setExportProgress(f, totalFrames);
      renderer.setFrame(f);
      renderer.renderNow();
      if (canRequestFrames) videoTrack?.requestFrame();
      const nextFrameAt = startTimeMs + (f + 1) * frameIntervalMs;
      const waitMs = Math.max(0, nextFrameAt - performance.now());
      await new Promise<void>((resolvePromise) => {
        setTimeout(resolvePromise, waitMs);
      });
    }
  } finally {
    if (recorder.state !== "inactive") recorder.stop();
    await stopped;
    for (const track of stream.getTracks()) track.stop();
  }
  if (videoExportCancelled) return;
  const blob = new Blob(chunks, { type: "video/webm" });
  const url = URL.createObjectURL(blob);
  triggerDownload(url, `mc-anim-${Date.now()}.webm`);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

async function runVideoExport(scene: Scene): Promise<void> {
  isExportingVideo = true;
  videoExportCancelled = false;
  stopPlayback();
  const prevMode = renderer.getRenderMode();
  const prevFrame = currentFrame;
  if (prevMode !== "cinematic") {
    renderer.setRenderMode("cinematic");
  }
  exportVideoBtn.title = "Click to cancel export";
  const canvas = renderer.getDomElement();
  const fps = scene.meta.fps;
  const totalFrames = Math.max(1, scene.meta.durationFrames);
  setExportProgress(0, totalFrames);

  try {
    const choice = await pickWebCodecsChoice(canvas.width, canvas.height, fps);
    if (choice !== null) {
      try {
        await exportWithWebCodecs(canvas, totalFrames, fps, choice);
        return;
      } catch (err) {
        if (videoExportCancelled) return;
        if (typeof MediaRecorder === "undefined") throw err;
        // Fall through to MediaRecorder capture if WebCodecs failed mid-export.
      }
    }
    if (videoExportCancelled) return;
    if (typeof MediaRecorder === "undefined") {
      setBanner("op", {
        title: "Export Unsupported",
        message:
          "This browser supports neither WebCodecs VP8/VP9 encoding nor MediaRecorder WebM capture.",
        severity: "error",
      });
      return;
    }
    await exportWithMediaRecorder(canvas, totalFrames, fps);
  } catch (err) {
    if (!videoExportCancelled) {
      const message = err instanceof Error ? err.message : String(err);
      setBanner("op", { title: "Export Failed", message, severity: "error" });
    }
  } finally {
    isExportingVideo = false;
    videoExportCancelled = false;
    if (prevMode !== "cinematic") {
      renderer.setRenderMode(prevMode);
    }
    applyFrame(prevFrame);
    exportVideoBtn.textContent = exportVideoIdleLabel;
    exportVideoBtn.title = exportVideoIdleTitle;
  }
}

exportVideoBtn.addEventListener("click", () => {
  if (isExportingVideo) {
    videoExportCancelled = true;
    exportVideoBtn.textContent = "Cancelling Export…";
    return;
  }
  const scene = opClient.currentScene;
  if (!scene) return;
  void runVideoExport(scene);
});

// Live Minecraft Play / Walk Mode (WASD + Space jump/swim + Shift sneak + Ctrl sprint + F5 1st/3rd person)
const playModeBtn = requireEl<HTMLButtonElement>("play-mode-btn");
const playViewBtn = requireEl<HTMLButtonElement>("play-view-btn");
const playRecBtn = requireEl<HTMLButtonElement>("play-rec-btn");

let playController: LivePlayController | null = null;
let playRafId: number | null = null;
let playLastTime = 0;
let playDragLook = false;
let playLastMouseX = 0;
let playLastMouseY = 0;
const liveInput = createEmptyInput();

function stopPlayMode(): void {
  if (playController === null) return;
  if (playRafId !== null) {
    cancelAnimationFrame(playRafId);
    playRafId = null;
  }
  if (document.pointerLockElement === canvas) {
    document.exitPointerLock?.();
  }
  playController = null;
  playDragLook = false;
  Object.assign(liveInput, createEmptyInput());
  renderer.setLivePlayerPose(null);
  playModeBtn.classList.remove("is-active");
  playModeBtn.textContent = "Walk Mode";
  playViewBtn.hidden = true;
  playRecBtn.hidden = true;
  playRecBtn.classList.remove("is-active");
  playRecBtn.textContent = "Rec Take";
  viewportHintEl.textContent = "Orbit: drag · Select: click · Quick remove: Alt+Click";
}

function tickPlayMode(now: number): void {
  if (playController === null) return;
  const scene = opClient.currentScene;
  if (!scene) {
    stopPlayMode();
    return;
  }
  const dt = Math.min(Math.max((now - playLastTime) / 1000, 0), 0.1);
  playLastTime = now;
  const { pose, events } = playController.step(dt, liveInput);
  renderer.setLivePlayerPose(pose);

  for (const ev of events) {
    if (ev.type === "splash" || ev.type === "enterWater") {
      renderer.spawnWaterSplash(ev.pos, Math.abs(ev.velocity[1]));
    }
  }

  if (playController.isRecording()) {
    playRecBtn.textContent = `Save (${playController.getSampleCount()})`;
  }
  playRafId = requestAnimationFrame(tickPlayMode);
}

function startPlayMode(): void {
  const scene = opClient.currentScene;
  if (!scene) return;
  stopPlayback();
  const startPos = getEvaluatedValueForTarget(scene, "steve.root.pos", currentFrame) as Vec3;
  const startRot = getEvaluatedValueForTarget(scene, "steve.root.rot", currentFrame) as Vec3;
  playController = new LivePlayController(scene, [startPos[0], startPos[1] + 0.05, startPos[2]], startRot[1] ?? 0);
  playController.setView("thirdPerson");
  setCameraMode("editor");

  playModeBtn.classList.add("is-active");
  playModeBtn.textContent = "Exit Walk";
  playViewBtn.hidden = false;
  playViewBtn.textContent = "3rd Person";
  playRecBtn.hidden = false;
  playRecBtn.textContent = "Rec Take";
  viewportHintEl.textContent =
    "WASD: Walk · Space: Jump/Swim · Shift: Sneak · Ctrl: Sprint · F5: 1st/3rd · Drag/Click: Look · Esc: Exit";

  playLastTime = performance.now();
  playRafId = requestAnimationFrame(tickPlayMode);
}

playModeBtn.addEventListener("click", () => {
  if (playController !== null) stopPlayMode();
  else startPlayMode();
});

playViewBtn.addEventListener("click", () => {
  if (!playController) return;
  const next = playController.toggleView();
  playViewBtn.textContent = next === "firstPerson" ? "1st Person" : "3rd Person";
});

playRecBtn.addEventListener("click", () => {
  const scene = opClient.currentScene;
  if (!playController || !scene) return;
  if (!playController.isRecording()) {
    playController.startRecording();
    playRecBtn.classList.add("is-active");
    playRecBtn.textContent = "Save (0)";
    return;
  }
  const op = playController.stopRecordingAndBuildOp(scene, Math.round(currentFrame));
  playRecBtn.classList.remove("is-active");
  playRecBtn.textContent = "Rec Take";
  if (op) {
    void opClient.enqueueOp("Record Live Walk", op);
  }
});

// Keyboard & mouse-look bindings active only while Walk Mode is enabled
window.addEventListener("keydown", (e: KeyboardEvent) => {
  if (playController === null || isTypingTarget(e.target)) return;
  const code = e.code;
  if (code === "Escape") {
    e.preventDefault();
    stopPlayMode();
    return;
  }
  if (code === "F5") {
    e.preventDefault();
    const next = playController.toggleView();
    playViewBtn.textContent = next === "firstPerson" ? "1st Person" : "3rd Person";
    return;
  }
  if (code === "KeyW" || code === "ArrowUp") liveInput.forward = true;
  if (code === "KeyS" || code === "ArrowDown") liveInput.backward = true;
  if (code === "KeyA" || code === "ArrowLeft") liveInput.left = true;
  if (code === "KeyD" || code === "ArrowRight") liveInput.right = true;
  if (code === "Space") {
    e.preventDefault();
    e.stopImmediatePropagation();
    liveInput.jump = true;
  }
  if (code === "ShiftLeft" || code === "ShiftRight") liveInput.sneak = true;
  if (code === "ControlLeft" || code === "ControlRight") liveInput.sprint = true;
}, { capture: true });

window.addEventListener("keyup", (e: KeyboardEvent) => {
  const code = e.code;
  if (code === "KeyW" || code === "ArrowUp") liveInput.forward = false;
  if (code === "KeyS" || code === "ArrowDown") liveInput.backward = false;
  if (code === "KeyA" || code === "ArrowLeft") liveInput.left = false;
  if (code === "KeyD" || code === "ArrowRight") liveInput.right = false;
  if (code === "Space") liveInput.jump = false;
  if (code === "ShiftLeft" || code === "ShiftRight") liveInput.sneak = false;
  if (code === "ControlLeft" || code === "ControlRight") liveInput.sprint = false;
});

canvas.addEventListener("pointerdown", (e: PointerEvent) => {
  if (playController === null) return;
  playDragLook = true;
  playLastMouseX = e.clientX;
  playLastMouseY = e.clientY;
});

window.addEventListener("pointermove", (e: PointerEvent) => {
  if (playController === null) return;
  if (document.pointerLockElement === canvas) {
    playController.applyLookDelta(e.movementX, e.movementY);
  } else if (playDragLook) {
    playController.applyLookDelta(e.clientX - playLastMouseX, e.clientY - playLastMouseY);
    playLastMouseX = e.clientX;
    playLastMouseY = e.clientY;
  }
});

window.addEventListener("pointerup", () => {
  playDragLook = false;
});

// Boot
renderBlockPalette();
setTool("select");
setCameraMode("editor");
connectWebSocket();

mountAppShell();

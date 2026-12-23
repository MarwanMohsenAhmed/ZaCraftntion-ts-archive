// packages/ui/src/game/gameApp.ts
// Complete standalone runtime UI for ZaCraftntion v2 Creative/Survival Game.
// Minecraft Java Edition-inspired HUD & menus using 100% original procedural CSS/SVG assets:
//   - Crosshair, breaking bar, boss-bar recording indicator, chat/status area
//   - 9-slot hotbar with procedural pixel icons, selected highlight, item name fade
//   - Hearts, armor, hunger, air bubbles, XP bar + level
//   - F3 Debug overlay (real FPS/frame-time/XYZ/facing/chunk/entities/mode/tick)
//   - Esc Pause menu, Death screen, Inventory (E) w/ 2x2, 3x3, Furnace, Chest, Creative/Sim
//   - Tabbed Options screen (Video, Controls, Music & Sounds) with persistent GUI scale
//   - 2-worker MeshScheduler, ChunkGpuManager, entity/player markers, clean dispose()

import {
  FURNACE_COOK_TICKS,
  ITEM_DEFS,
  interpolatePlayerPose,
  worldToChunkCoord,
  type ArmorSlot,
  type InputFrame,
  type ItemStack,
} from "@minecraft-animation-engine/core";
import {
  THREE,
  ATLAS256_HEIGHT,
  ATLAS256_WIDTH,
  MeshScheduler,
  generateBlockAtlas256Pixels,
  meshSection,
  type SectionLayerMeshBuffers,
} from "@minecraft-animation-engine/renderer-three";
import { applyGuiScale, formatGuiScaleLabel } from "../mc/mcComponents.js";
import {
  formatBlockDisplayName,
  getBlockIconDataUri,
  getHudIconSvg,
  getPlayerPreviewSvg,
} from "../mc/mcIcons.js";
import {
  buildCreativeCatalog,
  filterCreativeCatalog,
  type CreativeCategory,
} from "./inventoryUiModel.js";
import { ChunkGpuManager } from "./chunkGpuManager.js";
import type { GameAction, GameSettings, GuiScale } from "./gameSettings.js";
import { PlayRuntime } from "./playRuntime.js";

export type PlayOverlayScreen = "none" | "pause" | "inventory" | "options";
export type InventoryTab = "main" | "craft3" | "furnace" | "chest" | "sim";
export type OptionsTab = "video" | "controls" | "audio";

export interface GameAppOptions {
  readonly container: HTMLElement;
  readonly seed?: number;
  readonly useWorkers?: boolean;
  readonly creative?: boolean;
  readonly initialSettings?: GameSettings;
  readonly onSettingsChange?: (patch: Partial<GameSettings>) => void;
  readonly onOpenReplay?: (bytes: Uint8Array) => void;
  readonly onNavigateMode?: (mode: "title" | "editor" | "replay") => void;
}

/**
 * PlayRuntime generates the spawn chunks synchronously inside its constructor,
 * so its dirty-chunk callback fires before GameApp has assigned `this.runtime`.
 * Defer those bootstrap notifications instead of dereferencing the unassigned
 * runtime; GameApp replays them from PlayRuntime.consumeDirtyChunks() once
 * construction finishes. Without this guard Play died on the loading screen
 * at 0/25 chunks with "Cannot read properties of undefined (reading 'world')".
 */
export function createChunkDirtyCallback(
  getRuntime: () => PlayRuntime | undefined,
  enqueue: (cx: number, cz: number, isPlayerEdit: boolean) => void,
): (cx: number, cz: number, isPlayerEdit: boolean) => void {
  return (cx, cz, isPlayerEdit) => {
    if (!getRuntime()) return;
    enqueue(cx, cz, isPlayerEdit);
  };
}

function yawToCardinal(yawDeg: number): string {
  const norm = ((yawDeg % 360) + 360) % 360;
  if (norm < 45 || norm >= 315) return "North (-Z)";
  if (norm < 135) return "East (+X)";
  if (norm < 225) return "South (+Z)";
  return "West (-X)";
}

export class GameApp {
  readonly runtime: PlayRuntime;
  readonly scheduler = new MeshScheduler();
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 256);
  readonly renderer: THREE.WebGLRenderer;
  readonly gpu: ChunkGpuManager;

  private readonly container: HTMLElement;
  private readonly workers: Worker[] = [];
  private readonly mobMeshes = new Map<number, THREE.Mesh>();
  private readonly outlineMesh: THREE.LineSegments;
  private readonly playerMesh: THREE.Mesh;
  private readonly hudRoot: HTMLElement;
  private readonly bossBarEl: HTMLElement;
  private readonly f3El: HTMLElement;
  private readonly chatEl: HTMLElement;
  private readonly hotbarEl: HTMLElement;
  private readonly itemNameEl: HTMLElement;
  private readonly vitalsEl: HTMLElement;
  private readonly xpEl: HTMLElement;
  private readonly crackEl: HTMLElement;
  private readonly modalEl: HTMLElement;
  private readonly deathEl: HTMLElement;
  private readonly onOpenReplay?: (bytes: Uint8Array) => void;
  private readonly onSettingsChange?: (patch: Partial<GameSettings>) => void;
  private readonly onNavigateMode?: (mode: "title" | "editor" | "replay") => void;

  private workerCursor = 0;
  private accumulatorMs = 0;
  private lastFrameMs = 0;
  private smoothedFrameMs = 16.6;
  private rafId: number | null = null;
  private readonly keys = new Set<string>();
  private yawDeg = 0;
  private pitchDeg = -8;
  private thirdPerson = false;
  private pendingAttack = false;
  private pendingUse = false;
  private pendingFlyToggle = false;
  private lastSpaceMs = 0;
  private lastItemNameSlot = -1;
  private itemNameTimer = 0;
  private debugOpen = false;
  private overlay: PlayOverlayScreen = "none";
  private invTab: InventoryTab = "main";
  private paletteQuery = "";
  private paletteCategory: CreativeCategory = "all";
  private optTab: OptionsTab = "video";
  private rebindTarget: GameAction | null = null;
  private readonly chatLines: string[] = [];
  private lastHudTick = -1;

  // Stored bound listeners for clean disposal
  private readonly onKeyDown: (e: KeyboardEvent) => void;
  private readonly onKeyUp: (e: KeyboardEvent) => void;
  private readonly onMouseMove: (e: MouseEvent) => void;
  private readonly onMouseDown: (e: MouseEvent) => void;
  private readonly onCanvasClick: () => void;
  private readonly onResize: () => void;

  constructor(options: GameAppOptions) {
    this.container = options.container;
    this.onOpenReplay = options.onOpenReplay;
    this.onSettingsChange = options.onSettingsChange;
    this.onNavigateMode = options.onNavigateMode;
    this.container.style.position = "relative";

    this.runtime = new PlayRuntime({
      seed: options.seed ?? 42,
      creative: options.creative ?? true,
      renderDistance: options.initialSettings?.renderDistance ?? 2,
      callbacks: {
        onChunkMeshDirty: createChunkDirtyCallback(
          () => this.runtime,
          (cx, cz, isEdit) => this.enqueueChunkMesh(cx, cz, isEdit),
        ),
        onChunkUnloaded: (cx, cz) => this.gpu?.disposeChunk(cx, cz),
      },
    });
    if (options.initialSettings) {
      this.runtime.updateSettings(options.initialSettings);
      this.camera.fov = this.runtime.settings.fov;
      this.camera.updateProjectionMatrix();
      applyGuiScale(this.runtime.settings.guiScale);
    }

    const pixels = generateBlockAtlas256Pixels();
    const atlasTex = new THREE.DataTexture(
      pixels as unknown as Uint8Array<ArrayBuffer>,
      ATLAS256_WIDTH,
      ATLAS256_HEIGHT,
      THREE.RGBAFormat,
    );
    atlasTex.magFilter = THREE.NearestFilter;
    atlasTex.minFilter = THREE.NearestFilter;
    atlasTex.generateMipmaps = false;
    atlasTex.flipY = false;
    atlasTex.needsUpdate = true;

    this.scene.background = new THREE.Color(0x88bbee);
    this.gpu = new ChunkGpuManager(atlasTex);
    this.scene.add(this.gpu.group);

    // Block selection outline
    const boxGeo = new THREE.BoxGeometry(1.01, 1.01, 1.01);
    const edges = new THREE.EdgesGeometry(boxGeo);
    this.outlineMesh = new THREE.LineSegments(
      edges,
      new THREE.LineBasicMaterial({ color: 0x111111 }),
    );
    this.outlineMesh.visible = false;
    this.scene.add(this.outlineMesh);
    boxGeo.dispose();

    // 3rd-person player marker
    this.playerMesh = new THREE.Mesh(
      new THREE.BoxGeometry(0.6, 1.8, 0.6),
      new THREE.MeshBasicMaterial({ color: 0x3b82f6 }),
    );
    this.playerMesh.visible = false;
    this.scene.add(this.playerMesh);

    const w = this.container.clientWidth || 1280;
    const h = this.container.clientHeight || 720;
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();

    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: "default" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.setSize(w, h);
    this.container.appendChild(this.renderer.domElement);

    // Workers (with safe fallback)
    if (options.useWorkers !== false && typeof Worker !== "undefined") {
      for (let i = 0; i < 2; i++) {
        try {
          const worker = new Worker(new URL("./meshWorker.ts", import.meta.url), {
            type: "module",
          });
          worker.onmessage = (
            ev: MessageEvent<{
              cx: number;
              cz: number;
              sy: number;
              meshVersion: number;
              layers: SectionLayerMeshBuffers[];
            }>,
          ) => {
            const msg = ev.data;
            if (!this.scheduler.isResultFresh(msg.cx, msg.cz, msg.sy, msg.meshVersion)) return;
            this.gpu.enqueueUpload(msg.cx, msg.cz, msg.sy, msg.layers);
          };
          this.workers.push(worker);
        } catch {
          // Sync fallback below if module worker creation fails
        }
      }
    }

    // Enqueue initial spawn chunks immediately so frame 1 is never an empty sky
    for (const k of this.runtime.consumeDirtyChunks()) {
      const [cx, cz] = k.split(",").map(Number) as [number, number];
      this.enqueueChunkMesh(cx, cz, false);
    }

    // Build Minecraft-style HUD overlay
    this.hudRoot = document.createElement("div");
    this.hudRoot.id = "mc-play-hud";
    this.hudRoot.style.cssText = "position:absolute;inset:0;pointer-events:none;overflow:hidden;";
    this.hudRoot.innerHTML = `
      <div class="mc-crosshair" aria-hidden="true"></div>
      <div id="g-crack" class="mc-progress" style="position:absolute;left:50%;top:53%;width:84px;height:6px;margin-left:-42px;display:none;">
        <div class="mc-progress__fill" style="width:0%;background:#ffaa00;"></div>
      </div>

      <div id="g-bossbar" style="position:absolute;top:10px;left:50%;transform:translateX(-50%);display:none;flex-direction:column;align-items:center;gap:2px;">
        <div style="display:flex;align-items:center;gap:6px;font-family:var(--mc-font);font-size:12px;color:#ff8888;text-shadow:2px 2px 0 #200;">
          <span class="mc-rec-pulse"></span>
          <span id="g-bossbar-label">Recording Replay (.zcrep)</span>
        </div>
        <div class="mc-progress mc-progress--boss"><div id="g-bossbar-fill" class="mc-progress__fill" style="width:100%;"></div></div>
      </div>

      <div id="g-f3" class="mc-f3" style="display:none;"></div>

      <div id="g-actions" style="position:absolute;top:10px;right:10px;display:flex;gap:4px;pointer-events:auto;z-index:30;">
        <button id="g-mode-btn" class="mc-btn mc-btn--sm" type="button">Creative</button>
        <button id="g-rec-btn" class="mc-btn mc-btn--sm" type="button">Rec (F9)</button>
        <button id="g-inv-btn" class="mc-btn mc-btn--sm" type="button">Inv (E)</button>
        <button id="g-drawer-btn" class="mc-btn mc-btn--sm" type="button">Menu (Esc)</button>
      </div>

      <div id="g-chat" class="mc-chat-area" aria-live="polite"></div>

      <div class="mc-hud-bottom">
        <div id="g-item-name" class="mc-item-name"></div>
        <div id="g-vitals" class="mc-vitals-row"></div>
        <div id="g-xp" class="mc-xp-wrap"><div class="mc-xp-fill" style="width:0%;"></div><span class="mc-xp-level">0</span></div>
        <div id="g-hotbar" class="mc-hotbar" role="toolbar" aria-label="Hotbar"></div>
      </div>

      <div id="g-modal" class="mc-modal-backdrop" style="display:none;"></div>
      <div id="g-death" class="mc-death-backdrop" style="display:none;"></div>
    `;
    this.container.appendChild(this.hudRoot);

    this.bossBarEl = this.hudRoot.querySelector("#g-bossbar")!;
    this.f3El = this.hudRoot.querySelector("#g-f3")!;
    this.chatEl = this.hudRoot.querySelector("#g-chat")!;
    this.hotbarEl = this.hudRoot.querySelector("#g-hotbar")!;
    this.itemNameEl = this.hudRoot.querySelector("#g-item-name")!;
    this.vitalsEl = this.hudRoot.querySelector("#g-vitals")!;
    this.xpEl = this.hudRoot.querySelector("#g-xp")!;
    this.crackEl = this.hudRoot.querySelector("#g-crack")!;
    this.modalEl = this.hudRoot.querySelector("#g-modal")!;
    this.deathEl = this.hudRoot.querySelector("#g-death")!;

    this.hudRoot.querySelector("#g-mode-btn")?.addEventListener("click", () => {
      this.runtime.setGameMode(!this.runtime.world.creative);
      this.pushChat(`Game mode set to ${this.runtime.world.creative ? "Creative" : "Survival"}`);
      this.updateHud(true);
    });
    this.hudRoot.querySelector("#g-rec-btn")?.addEventListener("click", () => this.handleRecToggle());
    this.hudRoot.querySelector("#g-inv-btn")?.addEventListener("click", () => this.setOverlay(this.overlay === "inventory" ? "none" : "inventory"));
    this.hudRoot.querySelector("#g-drawer-btn")?.addEventListener("click", () => this.setOverlay(this.overlay === "pause" ? "none" : "pause"));

    // Bound input listeners (removed on dispose)
    const canvas = this.renderer.domElement;
    this.onKeyDown = (e) => {
      if (this.rebindTarget) {
        e.preventDefault();
        this.runtime.rebind(this.rebindTarget, e.code);
        this.onSettingsChange?.({ keybinds: { ...this.runtime.settings.keybinds } });
        this.pushChat(`Bound ${this.rebindTarget} to ${e.code}`);
        this.rebindTarget = null;
        this.renderModal();
        return;
      }

      this.keys.add(e.code);
      if (e.code === "Escape") {
        e.preventDefault();
        this.setOverlay(this.overlay === "none" ? "pause" : "none");
      } else if (e.code === "KeyE" || e.code === this.runtime.settings.keybinds.toggleInventory) {
        e.preventDefault();
        this.setOverlay(this.overlay === "inventory" ? "none" : "inventory");
      } else if (e.code === "F3") {
        e.preventDefault();
        this.debugOpen = !this.debugOpen;
        this.f3El.style.display = this.debugOpen ? "flex" : "none";
        if (this.debugOpen) this.updateF3();
      } else if (e.code === "F5") {
        e.preventDefault();
        this.thirdPerson = !this.thirdPerson;
      } else if (e.code === "F9") {
        e.preventDefault();
        this.handleRecToggle();
      } else if (e.code === "Space" && this.overlay === "none") {
        const now = performance.now();
        if (now - this.lastSpaceMs < 280) this.pendingFlyToggle = true;
        this.lastSpaceMs = now;
      } else if (e.code.startsWith("Digit") && this.overlay === "none") {
        const slot = Number(e.code.slice(5)) - 1;
        if (slot >= 0 && slot <= 8) {
          this.runtime.world.player.selectedSlot = slot;
          this.updateHud(true);
        }
      }
    };
    this.onKeyUp = (e) => this.keys.delete(e.code);
    this.onCanvasClick = () => {
      if (this.overlay !== "none") return;
      if (document.pointerLockElement !== canvas) canvas.requestPointerLock?.();
    };
    this.onMouseMove = (e) => {
      if (this.overlay !== "none") return;
      if (document.pointerLockElement !== canvas) return;
      this.yawDeg += e.movementX * 0.15;
      this.pitchDeg = Math.max(-89, Math.min(89, this.pitchDeg - e.movementY * 0.15));
    };
    this.onMouseDown = (e) => {
      if (this.overlay !== "none") return;
      if (document.pointerLockElement !== canvas) return;
      if (e.button === 0) this.pendingAttack = true;
      if (e.button === 2) this.pendingUse = true;
    };
    this.onResize = () => {
      const nw = this.container.clientWidth || 1280;
      const nh = this.container.clientHeight || 720;
      this.camera.aspect = nw / Math.max(1, nh);
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(nw, nh);
    };

    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("mousemove", this.onMouseMove);
    window.addEventListener("mousedown", this.onMouseDown);
    window.addEventListener("resize", this.onResize);
    canvas.addEventListener("click", this.onCanvasClick);

    this.pushChat("Joined ZaCraftntion world. Press E for Inventory, F3 for Debug, F9 to Record.");
    this.updateHud(true);
  }

  private pushChat(msg: string): void {
    this.chatLines.push(msg);
    if (this.chatLines.length > 5) this.chatLines.shift();
    this.chatEl.innerHTML = this.chatLines
      .map((line) => `<div class="mc-chat-line">${line}</div>`)
      .join("");
  }

  setOverlay(next: PlayOverlayScreen): void {
    this.overlay = next;
    if (next !== "none" && document.pointerLockElement === this.renderer.domElement) {
      document.exitPointerLock?.();
    }
    this.modalEl.style.display = next === "none" ? "none" : "flex";
    if (next !== "none") this.renderModal();
  }

  private handleRecToggle(): void {
    const res = this.runtime.toggleRecording();
    const btn = this.hudRoot.querySelector("#g-rec-btn");
    if (btn) btn.textContent = res.recording ? "Stop (F9)" : "Rec (F9)";
    this.bossBarEl.style.display = res.recording ? "flex" : "none";
    this.pushChat(res.recording ? "Replay recording started (.zcrep v1)" : "Replay recording stopped & saved to session.");
    if (!res.recording && res.bytes && this.onOpenReplay) {
      this.onOpenReplay(res.bytes);
    }
  }

  private applyPatch(patch: Partial<GameSettings>): void {
    this.runtime.updateSettings(patch);
    this.camera.fov = this.runtime.settings.fov;
    this.camera.updateProjectionMatrix();
    applyGuiScale(this.runtime.settings.guiScale);
    this.onSettingsChange?.(patch);
  }

  private renderModal(): void {
    if (this.overlay === "pause") {
      this.modalEl.innerHTML = `
        <div class="mc-panel" style="width:min(380px,92vw);display:flex;flex-direction:column;gap:8px;align-items:stretch;">
          <h2 style="margin:0 0 4px;text-align:center;font-size:18px;text-shadow:2px 2px 0 #1f1f1f;">Game Menu</h2>
          <button id="p-back" class="mc-btn mc-btn--green" type="button">Back to Game</button>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <button id="p-inv" class="mc-btn mc-btn--sm" type="button">Inventory (E)</button>
            <button id="p-options" class="mc-btn mc-btn--sm" type="button">Options...</button>
            <button id="p-save" class="mc-btn mc-btn--sm" type="button">Save World</button>
            <button id="p-load" class="mc-btn mc-btn--sm" type="button">Load World</button>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <button id="p-replay" class="mc-btn mc-btn--sm" type="button">Open Replay</button>
            <button id="p-mode" class="mc-btn mc-btn--sm" type="button">Mode: ${this.runtime.world.creative ? "Creative" : "Survival"}</button>
          </div>
          <button id="p-quit" class="mc-btn mc-btn--danger" type="button">Save &amp; Quit to Title</button>
        </div>
      `;
      this.modalEl.querySelector("#p-back")?.addEventListener("click", () => this.setOverlay("none"));
      this.modalEl.querySelector("#p-inv")?.addEventListener("click", () => this.setOverlay("inventory"));
      this.modalEl.querySelector("#p-options")?.addEventListener("click", () => this.setOverlay("options"));
      this.modalEl.querySelector("#p-save")?.addEventListener("click", async () => {
        const bytes = await this.runtime.saveWorldToStorage();
        this.pushChat(`World saved (${bytes} bytes).`);
      });
      this.modalEl.querySelector("#p-load")?.addEventListener("click", async () => {
        const ok = await this.runtime.loadWorldFromStorage();
        this.pushChat(ok ? "World loaded from IndexedDB." : "No saved world found.");
        this.setOverlay("none");
      });
      this.modalEl.querySelector("#p-replay")?.addEventListener("click", () => this.onNavigateMode?.("replay"));
      this.modalEl.querySelector("#p-mode")?.addEventListener("click", () => {
        this.runtime.setGameMode(!this.runtime.world.creative);
        this.renderModal();
        this.updateHud(true);
      });
      this.modalEl.querySelector("#p-quit")?.addEventListener("click", async () => {
        await this.runtime.saveWorldToStorage();
        this.onNavigateMode?.("title");
      });
      return;
    }

    if (this.overlay === "inventory") {
      this.renderInventoryModal();
      return;
    }

    if (this.overlay === "options") {
      this.renderOptionsModal();
    }
  }

  private renderSlotHtml(
    stack: ItemStack | null,
    attrs: string,
    extraClass = "",
    keyLabel = "",
  ): string {
    const id = stack?.id ?? "";
    const tip = stack ? `${formatBlockDisplayName(id)}${stack.count > 1 ? ` ×${stack.count}` : ""}` : "";
    const def = id ? ITEM_DEFS[id] : undefined;
    const durPct =
      stack && stack.durability !== undefined && def && def.durability > 0
        ? Math.max(0, Math.min(100, Math.round((stack.durability / def.durability) * 100)))
        : null;
    return `<button class="mc-slot ${extraClass}" ${attrs} data-tip="${tip}" type="button">
      ${stack ? `<img class="mc-slot-icon" src="${getBlockIconDataUri(id)}" alt="" />` : ""}
      ${keyLabel ? `<span class="mc-slot-key">${keyLabel}</span>` : ""}
      ${stack && stack.count > 1 ? `<span class="mc-slot-count">${stack.count}</span>` : ""}
      ${durPct !== null ? `<span class="mc-slot-durability"><span style="width:${durPct}%;"></span></span>` : ""}
    </button>`;
  }

  private renderInventoryModal(): void {
    const r = this.runtime;
    const ui = r.uiState;
    const p = r.world.player;
    const tabBtn = (id: InventoryTab, label: string) =>
      `<button data-inv-tab="${id}" class="mc-btn mc-btn--sm ${this.invTab === id ? "mc-btn--green" : ""}" type="button">${label}</button>`;

    const mainGrid = Array.from({ length: 27 }, (_, k) => {
      const idx = 9 + k;
      return this.renderSlotHtml(r.inventory.slots[idx] ?? null, `data-inv-idx="${idx}"`);
    }).join("");

    const hotbarGrid = Array.from({ length: 9 }, (_, i) => {
      const sel = i === p.selectedSlot ? "mc-slot--selected" : "";
      return this.renderSlotHtml(r.inventory.slots[i] ?? null, `data-inv-idx="${i}"`, sel, String(i + 1));
    }).join("");

    const armorSlots: ArmorSlot[] = ["helmet", "chestplate", "leggings", "boots"];
    const armorHtml = armorSlots
      .map((slot) => this.renderSlotHtml(ui.armor[slot], `data-armor-slot="${slot}"`, "", slot[0]!.toUpperCase()))
      .join("");

    let bodyHtml = "";
    if (this.invTab === "main") {
      const out = ui.getCraftingOutput(false);
      const grid2 = ui.craft2
        .map((st, idx) => this.renderSlotHtml(st, `data-craft-idx="${idx}" data-craft-table="0"`))
        .join("");
      const outStack = out ? { id: out.outputId, count: out.outputCount } : null;
      bodyHtml = `
        <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;justify-content:space-between;">
          <div style="display:flex;gap:6px;align-items:center;">
            <div style="display:flex;flex-direction:column;gap:2px;">${armorHtml}</div>
            <div style="width:72px;height:102px;background:#1b1b1e;border:2px solid #000;display:flex;flex-direction:column;align-items:center;justify-content:center;">
              ${getPlayerPreviewSvg(ui.armorPoints)}
              <span style="font-size:10px;color:#b8c4d0;">Armor: ${ui.armorPoints}/20</span>
            </div>
            <div style="display:flex;flex-direction:column;gap:2px;align-items:center;">
              ${this.renderSlotHtml(ui.offhand, `data-offhand="1"`, "", "OH")}
              <span style="font-size:9px;color:#3f3f3f;">Offhand</span>
            </div>
          </div>
          <div style="display:flex;flex-direction:column;gap:4px;">
            <strong style="font-size:11px;">Crafting (2×2)</strong>
            <div style="display:flex;align-items:center;gap:8px;">
              <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:2px;">${grid2}</div>
              <span style="font-size:18px;font-weight:700;">→</span>
              ${this.renderSlotHtml(outStack, `data-craft-out="0"`, out ? "mc-slot--selected" : "")}
            </div>
            <div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:2px;">
              <button id="d-planks" class="mc-btn mc-btn--sm" type="button" title="Recipe Book shortcut">Planks</button>
              <button id="d-table" class="mc-btn mc-btn--sm" type="button" title="Recipe Book shortcut">Table</button>
            </div>
          </div>
        </div>
      `;
    } else if (this.invTab === "craft3") {
      const out = ui.getCraftingOutput(true);
      const grid3 = ui.craft3
        .map((st, idx) => this.renderSlotHtml(st, `data-craft-idx="${idx}" data-craft-table="1"`))
        .join("");
      const outStack = out ? { id: out.outputId, count: out.outputCount } : null;
      bodyHtml = `
        <div style="display:flex;flex-direction:column;gap:8px;">
          <strong style="font-size:12px;">Crafting Table (3×3)</strong>
          <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
            <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:2px;">${grid3}</div>
            <span style="font-size:20px;font-weight:700;">→</span>
            ${this.renderSlotHtml(outStack, `data-craft-out="1"`, out ? "mc-slot--selected" : "")}
          </div>
          <div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center;">
            <span style="font-size:10px;">Recipe Book:</span>
            <button id="d-planks" class="mc-btn mc-btn--sm" type="button">Planks</button>
            <button id="d-table" class="mc-btn mc-btn--sm" type="button">Table</button>
            <button id="d-pick" class="mc-btn mc-btn--sm mc-btn--green" type="button">Wood Pick</button>
          </div>
        </div>
      `;
    } else if (this.invTab === "furnace") {
      const f = r.furnace;
      const cookPct = Math.round((f.cookProgress / FURNACE_COOK_TICKS) * 100);
      const burning = f.burnTimeRemaining > 0;
      bodyHtml = `
        <div style="display:flex;flex-direction:column;gap:8px;">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <strong style="font-size:12px;">Furnace</strong>
            <button id="d-smelt" class="mc-btn mc-btn--sm" type="button">Quick Load Ore+Coal</button>
          </div>
          <div style="display:flex;align-items:center;gap:14px;">
            <div style="display:flex;flex-direction:column;gap:4px;align-items:center;">
              ${this.renderSlotHtml(f.input, `data-furnace="input"`, "", "IN")}
              <span style="font-size:12px;color:${burning ? "#ff6600" : "#555"};font-weight:700;">${burning ? "🔥" : "○"}</span>
              ${this.renderSlotHtml(f.fuel, `data-furnace="fuel"`, "", "FL")}
            </div>
            <div style="display:flex;flex-direction:column;gap:4px;min-width:90px;">
              <div class="mc-progress"><div class="mc-progress__fill" style="width:${cookPct}%;background:#ffaa00;"></div></div>
              <span style="font-size:10px;text-align:center;">${cookPct}% | burn ${f.burnTimeRemaining}t</span>
            </div>
            ${this.renderSlotHtml(f.output, `data-furnace="output"`, f.output ? "mc-slot--selected" : "", "OUT")}
          </div>
        </div>
      `;
    } else if (this.invTab === "chest") {
      const chestGrid = Array.from({ length: 27 }, (_, idx) =>
        this.renderSlotHtml(r.chest.inv.slots[idx] ?? null, `data-chest-idx="${idx}"`),
      ).join("");
      bodyHtml = `
        <div style="display:flex;flex-direction:column;gap:4px;">
          <strong style="font-size:12px;">Chest (27 Slots — Shift+Click to transfer)</strong>
          <div style="display:grid;grid-template-columns:repeat(9,1fr);gap:2px;">${chestGrid}</div>
        </div>
      `;
    } else {
      const catalog = buildCreativeCatalog(r.world.registry.getPaletteKeys());
      const filtered = filterCreativeCatalog(catalog, this.paletteQuery, this.paletteCategory);
      const cats: Array<{ id: CreativeCategory; label: string }> = [
        { id: "all", label: "All" },
        { id: "building", label: "Building" },
        { id: "natural", label: "Natural" },
        { id: "functional", label: "Func" },
        { id: "tools", label: "Tools/Armor" },
      ];
      const grid = filtered
        .slice(0, 72)
        .map((it) => {
          const tip = `${it.name} (${it.category})`;
          return `<button class="mc-slot" data-palette-id="${it.id}" data-tip="${tip}" type="button">
            <img class="mc-slot-icon" src="${getBlockIconDataUri(it.id)}" alt="" />
          </button>`;
        })
        .join("");
      bodyHtml = `
        <div style="display:flex;flex-direction:column;gap:6px;">
          <div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center;">
            <input id="pal-search" class="mc-input" type="search" placeholder="Search items..." value="${this.paletteQuery}" style="flex:1;min-width:120px;" />
            ${cats.map((c) => `<button class="mc-btn mc-btn--sm ${this.paletteCategory === c.id ? "mc-btn--green" : ""}" data-pal-cat="${c.id}" type="button">${c.label}</button>`).join("")}
          </div>
          <div style="display:grid;grid-template-columns:repeat(9,1fr);gap:2px;max-height:132px;overflow-y:auto;padding:2px;background:rgba(0,0,0,0.14);border:1px solid #444;">
            ${grid}
          </div>
          <div style="display:flex;gap:4px;flex-wrap:wrap;">
            <button id="d-tnt" class="mc-btn mc-btn--sm mc-btn--danger" type="button">TNT</button>
            <button id="d-sand" class="mc-btn mc-btn--sm" type="button">Sand</button>
            <button id="d-mob" class="mc-btn mc-btn--sm" type="button">Pig</button>
            <button id="d-zombie" class="mc-btn mc-btn--sm" type="button">Zombie</button>
            <button id="d-arm-leather" class="mc-btn mc-btn--sm" type="button">+Leather Armor</button>
            <button id="d-arm-iron" class="mc-btn mc-btn--sm" type="button">+Iron Armor</button>
          </div>
        </div>
      `;
    }

    const cursorHtml = ui.cursor
      ? `<div id="mc-cursor-stack" style="position:fixed;left:0;top:0;pointer-events:none;z-index:120;display:flex;align-items:center;gap:2px;transform:translate(-999px,-999px);">
          <img class="mc-slot-icon" style="width:28px;height:28px;" src="${getBlockIconDataUri(ui.cursor.id)}" alt="" />
          ${ui.cursor.count > 1 ? `<span class="mc-slot-count" style="position:static;">${ui.cursor.count}</span>` : ""}
        </div>`
      : "";

    this.modalEl.innerHTML = `
      <div class="mc-panel mc-panel--gui" style="width:min(490px,95vw);max-height:calc(100vh - 28px);overflow-y:auto;display:flex;flex-direction:column;gap:8px;position:relative;">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong style="font-size:14px;">Inventory ${r.world.creative ? "(Creative)" : "(Survival)"}</strong>
          <button id="inv-close" class="mc-btn mc-btn--sm" type="button">Close (E)</button>
        </div>
        <div style="display:flex;gap:4px;flex-wrap:wrap;">
          ${tabBtn("main", "2×2")}
          ${tabBtn("craft3", "Table 3×3")}
          ${tabBtn("furnace", "Furnace")}
          ${tabBtn("chest", "Chest")}
          ${tabBtn("sim", "Palette / Sim")}
        </div>
        <div style="padding:6px;background:rgba(0,0,0,0.08);border:2px solid #555;">
          ${bodyHtml}
        </div>
        <div>
          <div style="font-size:10px;font-weight:700;margin-bottom:2px;">Main Inventory (Left=Move, Right=Split/1, Shift=Transfer)</div>
          <div style="display:grid;grid-template-columns:repeat(9,1fr);gap:2px;">${mainGrid}</div>
        </div>
        <div>
          <div style="font-size:10px;font-weight:700;margin-bottom:2px;">Hotbar</div>
          <div style="display:grid;grid-template-columns:repeat(9,1fr);gap:2px;">${hotbarGrid}</div>
        </div>
      </div>
      <div id="mc-hover-tip" class="mc-tooltip" style="display:none;position:fixed;z-index:115;"></div>
      ${cursorHtml}
    `;

    // Tooltip & cursor-stack tracking
    const tipEl = this.modalEl.querySelector("#mc-hover-tip") as HTMLElement | null;
    const cursorEl = this.modalEl.querySelector("#mc-cursor-stack") as HTMLElement | null;
    this.modalEl.onmousemove = (ev) => {
      if (cursorEl) {
        cursorEl.style.transform = `translate(${ev.clientX + 6}px, ${ev.clientY + 6}px)`;
      }
      const btn = (ev.target as HTMLElement)?.closest?.("[data-tip]") as HTMLElement | null;
      const msg = btn?.getAttribute("data-tip");
      if (tipEl && msg) {
        tipEl.textContent = msg;
        tipEl.style.display = "block";
        tipEl.style.left = `${ev.clientX + 14}px`;
        tipEl.style.top = `${ev.clientY - 22}px`;
      } else if (tipEl) {
        tipEl.style.display = "none";
      }
    };

    const syncAndRefresh = () => {
      r.syncHotbarFromInventory();
      this.updateHud(true);
      this.renderInventoryModal();
    };

    this.modalEl.querySelector("#inv-close")?.addEventListener("click", () => this.setOverlay("none"));
    this.modalEl.querySelectorAll("[data-inv-tab]").forEach((el) => {
      el.addEventListener("click", () => {
        this.invTab = el.getAttribute("data-inv-tab") as InventoryTab;
        this.renderInventoryModal();
      });
    });

    // Main + Hotbar inventory slots (left, right, shift)
    this.modalEl.querySelectorAll("[data-inv-idx]").forEach((el) => {
      const idx = Number(el.getAttribute("data-inv-idx"));
      el.addEventListener("click", (ev) => {
        const me = ev as MouseEvent;
        if (me.shiftKey) {
          ui.shiftClickInventory(idx, this.invTab === "chest");
        } else {
          ui.clickInventorySlot(idx, "left");
        }
        syncAndRefresh();
      });
      el.addEventListener("contextmenu", (ev) => {
        ev.preventDefault();
        ui.clickInventorySlot(idx, "right");
        syncAndRefresh();
      });
    });

    // Armor + offhand
    this.modalEl.querySelectorAll("[data-armor-slot]").forEach((el) => {
      el.addEventListener("click", () => {
        ui.clickArmorSlot(el.getAttribute("data-armor-slot") as ArmorSlot);
        syncAndRefresh();
      });
    });
    this.modalEl.querySelector("[data-offhand]")?.addEventListener("click", () => {
      ui.clickOffhand("left");
      syncAndRefresh();
    });

    // Crafting grid slots + output
    this.modalEl.querySelectorAll("[data-craft-idx]").forEach((el) => {
      const idx = Number(el.getAttribute("data-craft-idx"));
      const isTable = el.getAttribute("data-craft-table") === "1";
      el.addEventListener("click", () => {
        ui.clickCraftSlot(isTable, idx, "left");
        this.renderInventoryModal();
      });
      el.addEventListener("contextmenu", (ev) => {
        ev.preventDefault();
        ui.clickCraftSlot(isTable, idx, "right");
        this.renderInventoryModal();
      });
    });
    this.modalEl.querySelectorAll("[data-craft-out]").forEach((el) => {
      const isTable = el.getAttribute("data-craft-out") === "1";
      el.addEventListener("click", () => {
        if (ui.takeCraftingOutput(isTable)) {
          this.pushChat("Crafted item!");
        }
        syncAndRefresh();
      });
    });

    // Furnace slots
    this.modalEl.querySelectorAll("[data-furnace]").forEach((el) => {
      const kind = el.getAttribute("data-furnace") as "input" | "fuel" | "output";
      el.addEventListener("click", () => {
        ui.clickFurnaceSlot(kind, "left");
        syncAndRefresh();
      });
      el.addEventListener("contextmenu", (ev) => {
        ev.preventDefault();
        ui.clickFurnaceSlot(kind, "right");
        syncAndRefresh();
      });
    });

    // Chest slots
    this.modalEl.querySelectorAll("[data-chest-idx]").forEach((el) => {
      const idx = Number(el.getAttribute("data-chest-idx"));
      el.addEventListener("click", (ev) => {
        if ((ev as MouseEvent).shiftKey) ui.shiftClickChest(idx);
        else ui.clickChestSlot(idx, "left");
        syncAndRefresh();
      });
      el.addEventListener("contextmenu", (ev) => {
        ev.preventDefault();
        ui.clickChestSlot(idx, "right");
        syncAndRefresh();
      });
    });

    // Creative Palette search/categories/assign
    this.modalEl.querySelector("#pal-search")?.addEventListener("input", (ev) => {
      this.paletteQuery = (ev.target as HTMLInputElement).value;
      this.renderInventoryModal();
    });
    this.modalEl.querySelectorAll("[data-pal-cat]").forEach((el) => {
      el.addEventListener("click", () => {
        this.paletteCategory = el.getAttribute("data-pal-cat") as CreativeCategory;
        this.renderInventoryModal();
      });
    });
    this.modalEl.querySelectorAll("[data-palette-id]").forEach((el) => {
      el.addEventListener("click", () => {
        const id = el.getAttribute("data-palette-id")!;
        r.assignPaletteItem(id);
        this.pushChat(`Selected ${formatBlockDisplayName(id)} in hotbar slot ${p.selectedSlot + 1}.`);
        syncAndRefresh();
      });
    });

    // Quick-craft Recipe Book shortcuts & Sim buttons
    this.modalEl.querySelector("#d-planks")?.addEventListener("click", () => {
      const ok = r.craft("oak_planks", false);
      this.pushChat(ok ? "Crafted Oak Planks." : "Need Oak Logs to craft Planks.");
      syncAndRefresh();
    });
    this.modalEl.querySelector("#d-table")?.addEventListener("click", () => {
      const ok = r.craft("crafting_table", false);
      this.pushChat(ok ? "Crafted Crafting Table." : "Need 4 Oak Planks.");
      syncAndRefresh();
    });
    this.modalEl.querySelector("#d-pick")?.addEventListener("click", () => {
      const ok = r.craft("wooden_pickaxe", true);
      this.pushChat(ok ? "Crafted Wooden Pickaxe." : "Need Planks & Sticks.");
      syncAndRefresh();
    });
    this.modalEl.querySelector("#d-smelt")?.addEventListener("click", () => {
      r.loadFurnaceAndSmelt();
      this.pushChat("Loaded Iron Ore + Coal into Furnace.");
      syncAndRefresh();
    });
    this.modalEl.querySelector("#d-tnt")?.addEventListener("click", () => {
      r.igniteTnt(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z) - 2);
      this.pushChat("Primed TNT!");
    });
    this.modalEl.querySelector("#d-sand")?.addEventListener("click", () => {
      r.dropFallingSand(Math.floor(p.x), Math.floor(p.y) + 5, Math.floor(p.z) - 2);
      this.pushChat("Dropped falling sand block.");
    });
    this.modalEl.querySelector("#d-mob")?.addEventListener("click", () => {
      r.spawnMob("pig", p.x + 2, p.y, p.z - 2);
      this.pushChat("Spawned Pig.");
    });
    this.modalEl.querySelector("#d-zombie")?.addEventListener("click", () => {
      r.spawnMob("zombie", p.x + 4, p.y, p.z - 4);
      this.pushChat("Spawned Zombie.");
    });
    this.modalEl.querySelector("#d-arm-leather")?.addEventListener("click", () => {
      ui.grantArmorSet("leather");
      this.pushChat("Added Leather Armor set to Inventory.");
      syncAndRefresh();
    });
    this.modalEl.querySelector("#d-arm-iron")?.addEventListener("click", () => {
      ui.grantArmorSet("iron");
      this.pushChat("Added Iron Armor set to Inventory.");
      syncAndRefresh();
    });
  }

  private renderOptionsModal(): void {
    const s = this.runtime.settings;
    const tabBtn = (id: OptionsTab, label: string) =>
      `<button data-opt-tab="${id}" class="mc-btn mc-btn--sm ${this.optTab === id ? "mc-btn--green" : ""}" type="button">${label}</button>`;

    let body = "";
    if (this.optTab === "video") {
      body = `
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
          <button id="o-rd" class="mc-btn mc-btn--sm" type="button">Render Dist: ${s.renderDistance}</button>
          <button id="o-gs" class="mc-btn mc-btn--sm" type="button">GUI Scale: ${formatGuiScaleLabel(s.guiScale)}</button>
          <button id="o-gfx" class="mc-btn mc-btn--sm" type="button">Graphics: ${s.graphicsQuality === "fancy" ? "Fancy" : "Fast"}</button>
          <button id="o-part" class="mc-btn mc-btn--sm" type="button">Particles: ${s.particles}</button>
        </div>
        <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;">
          FOV: <span id="o-fov-val">${s.fov}</span>
          <input id="o-fov" class="mc-slider" type="range" min="55" max="110" value="${s.fov}" />
        </label>
        <button id="o-fs" class="mc-btn mc-btn--sm" type="button">Toggle Fullscreen</button>
      `;
    } else if (this.optTab === "controls") {
      const rows = (Object.keys(s.keybinds) as GameAction[])
        .map(
          (act) => `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <span style="font-size:12px;">${act}</span>
            <button class="mc-btn mc-btn--sm ${this.rebindTarget === act ? "mc-btn--green" : ""}" data-rebind="${act}" type="button">
              ${this.rebindTarget === act ? "Press key..." : s.keybinds[act]}
            </button>
          </div>`,
        )
        .join("");
      body = `
        <button id="o-autojump" class="mc-btn mc-btn--sm" type="button">Auto-Jump: ${s.autoJump ? "ON" : "OFF"}</button>
        <div style="display:flex;flex-direction:column;gap:4px;max-height:200px;overflow-y:auto;">${rows}</div>
      `;
    } else {
      body = `
        <button id="o-mute" class="mc-btn mc-btn--sm" type="button">Mute Audio: ${s.muted ? "ON" : "OFF"}</button>
        <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;">
          Master Volume: <span id="o-vol-val">${Math.round(s.masterVolume * 100)}%</span>
          <input id="o-vol" class="mc-slider" type="range" min="0" max="100" value="${Math.round(s.masterVolume * 100)}" />
        </label>
      `;
    }

    this.modalEl.innerHTML = `
      <div class="mc-panel" style="width:min(450px,92vw);display:flex;flex-direction:column;gap:10px;">
        <h2 style="margin:0;text-align:center;font-size:18px;text-shadow:2px 2px 0 #1f1f1f;">Options</h2>
        <div style="display:flex;gap:4px;justify-content:center;">
          ${tabBtn("video", "Video Settings")}
          ${tabBtn("controls", "Controls")}
          ${tabBtn("audio", "Music & Sounds")}
        </div>
        ${body}
        <button id="o-done" class="mc-btn mc-btn--green" type="button">Done</button>
      </div>
    `;

    this.modalEl.querySelectorAll("[data-opt-tab]").forEach((el) => {
      el.addEventListener("click", () => {
        this.optTab = el.getAttribute("data-opt-tab") as OptionsTab;
        this.renderOptionsModal();
      });
    });
    this.modalEl.querySelector("#o-done")?.addEventListener("click", () => this.setOverlay("pause"));
    this.modalEl.querySelector("#o-rd")?.addEventListener("click", () => {
      const next: 2 | 4 | 6 = s.renderDistance === 2 ? 4 : s.renderDistance === 4 ? 6 : 2;
      this.applyPatch({ renderDistance: next });
      this.renderOptionsModal();
    });
    this.modalEl.querySelector("#o-gs")?.addEventListener("click", () => {
      const cur = s.guiScale;
      const next: GuiScale = cur === "auto" ? 1 : cur === 1 ? 2 : cur === 2 ? 3 : cur === 3 ? 4 : "auto";
      this.applyPatch({ guiScale: next });
      this.renderOptionsModal();
    });
    this.modalEl.querySelector("#o-gfx")?.addEventListener("click", () => {
      this.applyPatch({ graphicsQuality: s.graphicsQuality === "fast" ? "fancy" : "fast" });
      this.renderOptionsModal();
    });
    this.modalEl.querySelector("#o-part")?.addEventListener("click", () => {
      const order: Array<"all" | "decreased" | "minimal"> = ["all", "decreased", "minimal"];
      this.applyPatch({ particles: order[(order.indexOf(s.particles) + 1) % order.length]! });
      this.renderOptionsModal();
    });
    this.modalEl.querySelector("#o-fov")?.addEventListener("input", (e) => {
      const fov = Number((e.target as HTMLInputElement).value);
      const lbl = this.modalEl.querySelector("#o-fov-val");
      if (lbl) lbl.textContent = String(fov);
      this.applyPatch({ fov });
    });
    this.modalEl.querySelector("#o-fs")?.addEventListener("click", () => {
      if (document.fullscreenElement) void document.exitFullscreen?.();
      else void this.container.requestFullscreen?.();
    });
    this.modalEl.querySelector("#o-autojump")?.addEventListener("click", () => {
      this.applyPatch({ autoJump: !s.autoJump });
      this.renderOptionsModal();
    });
    this.modalEl.querySelector("#o-mute")?.addEventListener("click", () => {
      this.applyPatch({ muted: !s.muted });
      this.renderOptionsModal();
    });
    this.modalEl.querySelector("#o-vol")?.addEventListener("input", (e) => {
      const pct = Number((e.target as HTMLInputElement).value);
      const lbl = this.modalEl.querySelector("#o-vol-val");
      if (lbl) lbl.textContent = `${pct}%`;
      this.applyPatch({ masterVolume: pct / 100 });
    });
    this.modalEl.querySelectorAll("[data-rebind]").forEach((el) => {
      el.addEventListener("click", () => {
        this.rebindTarget = el.getAttribute("data-rebind") as GameAction;
        this.renderOptionsModal();
      });
    });
  }

  private updateF3(): void {
    const r = this.runtime;
    const p = r.world.player;
    const fps = this.smoothedFrameMs > 0 ? Math.round(1000 / this.smoothedFrameMs) : 0;
    const cx = worldToChunkCoord(Math.floor(p.x));
    const cz = worldToChunkCoord(Math.floor(p.z));
    this.f3El.innerHTML = `
      <div class="mc-f3-col">
        <div>ZaCraftntion 0.2.0 (TS Reference)</div>
        <div>${fps} fps (${this.smoothedFrameMs.toFixed(1)} ms/frame)</div>
        <div>XYZ: ${p.x.toFixed(3)} / ${p.y.toFixed(3)} / ${p.z.toFixed(3)}</div>
        <div>Chunk: ${cx} ${cz} | Loaded: ${r.world.store.columns.size} | GPU Meshes: ${this.gpu.activeMeshCount}</div>
        <div>Facing: ${yawToCardinal(p.yawDeg)} (${p.yawDeg.toFixed(1)} / ${p.pitchDeg.toFixed(1)})</div>
        <div>Day Time: ${r.world.dayTime} | Tick: ${r.world.tick} | Entities: ${r.mobs.length + 1}</div>
      </div>
      <div class="mc-f3-col mc-f3-col--right">
        <div>Mode: ${r.world.creative ? "Creative" : "Survival"}</div>
        <div>RD: ${r.settings.renderDistance} | GUI Scale: ${formatGuiScaleLabel(r.settings.guiScale)}</div>
        <div>Graphics: ${r.settings.graphicsQuality}</div>
        <div>Workers: ${this.workers.length}</div>
      </div>
    `;
  }

  private updateHud(force = false): void {
    const r = this.runtime;
    if (!force && r.world.tick === this.lastHudTick) return;
    this.lastHudTick = r.world.tick;
    const p = r.world.player;

    const modeBtn = this.hudRoot.querySelector("#g-mode-btn");
    if (modeBtn) modeBtn.textContent = r.world.creative ? "Creative" : "Survival";

    // Recording boss bar tick label
    if (r.world.recorder.recording) {
      const lbl = this.hudRoot.querySelector("#g-bossbar-label");
      if (lbl) lbl.textContent = `Recording Replay — ${r.world.recorder.deltas.length} ticks (F9 to stop)`;
    }

    // Death screen
    if (r.vitals.dead) {
      this.deathEl.style.display = "flex";
      this.deathEl.innerHTML = `
        <h1 style="font-size:42px;margin:0;">You Died!</h1>
        <div style="font-size:16px;">Score: <span style="color:#ffff55;">${r.xp}</span></div>
        <button id="d-btn-respawn" class="mc-btn mc-btn--wide mc-btn--green" type="button">Respawn</button>
        <button id="d-btn-title" class="mc-btn mc-btn--wide" type="button">Title Screen</button>
      `;
      this.deathEl.querySelector("#d-btn-respawn")?.addEventListener("click", () => {
        r.respawn();
        this.deathEl.style.display = "none";
        this.updateHud(true);
      });
      this.deathEl.querySelector("#d-btn-title")?.addEventListener("click", () => this.onNavigateMode?.("title"));
    } else {
      this.deathEl.style.display = "none";
    }

    // Hearts, armor, hunger, air bubbles
    if (r.world.creative) {
      this.vitalsEl.innerHTML = `<span style="font-size:11px;color:#ffff55;text-shadow:1px 1px 0 #000;">Creative Mode</span>`;
    } else {
      const fullHearts = Math.floor(r.vitals.health / 2);
      const halfHeart = r.vitals.health % 2 === 1;
      const hearts = Array.from({ length: 10 }, (_, i) => {
        if (i < fullHearts) return getHudIconSvg("heartFull");
        if (i === fullHearts && halfHeart) return getHudIconSvg("heartHalf");
        return getHudIconSvg("heartEmpty");
      }).join("");
      const fullFood = Math.floor(r.vitals.hunger / 2);
      const hunger = Array.from({ length: 10 }, (_, i) =>
        i < fullFood ? getHudIconSvg("hungerFull") : getHudIconSvg("hungerEmpty"),
      ).join("");
      const airBubbles =
        r.vitals.airTicks < 300
          ? `<div class="mc-air">${Array.from({ length: Math.ceil((r.vitals.airTicks / 300) * 10) }, () => getHudIconSvg("air")).join("")}</div>`
          : "";
      const armorPts = r.uiState.armorPoints;
      const armorRow =
        armorPts > 0
          ? `<div class="mc-hearts" title="Armor ${armorPts}/20">${Array.from({ length: 10 }, (_, i) => (i < Math.ceil(armorPts / 2) ? getHudIconSvg("armorFull") : getHudIconSvg("armorEmpty"))).join("")}</div>`
          : "";
      this.vitalsEl.innerHTML = `<div style="display:flex;flex-direction:column;gap:1px;">${armorRow}<div class="mc-hearts">${hearts}</div></div>${airBubbles}<div class="mc-hunger">${hunger}</div>`;
    }

    // XP bar
    const level = Math.floor(r.xp / 10);
    const pct = (r.xp % 10) * 10;
    const fill = this.xpEl.querySelector(".mc-xp-fill") as HTMLElement | null;
    const lvl = this.xpEl.querySelector(".mc-xp-level");
    if (fill) fill.style.width = `${pct}%`;
    if (lvl) lvl.textContent = String(level);

    // Hotbar with procedural pixel icons
    const palette = r.world.registry.getPaletteKeys();
    const activeKey = palette[r.world.hotbar[p.selectedSlot] ?? 0] ?? "minecraft:air";
    if (p.selectedSlot !== this.lastItemNameSlot) {
      this.lastItemNameSlot = p.selectedSlot;
      this.itemNameTimer = 60;
    }
    this.itemNameEl.textContent = this.itemNameTimer > 0 ? formatBlockDisplayName(activeKey) : "";
    if (this.itemNameTimer > 0) this.itemNameTimer--;

    this.hotbarEl.innerHTML = r.world.hotbar
      .map((sid, i) => {
        const invStack = r.inventory.slots[i];
        const key = (!r.world.creative && invStack) ? invStack.id : (palette[sid] ?? "minecraft:air");
        const active = i === p.selectedSlot;
        const count = !r.world.creative && invStack && invStack.count > 1 ? `<span class="mc-slot-count">${invStack.count}</span>` : "";
        const def = ITEM_DEFS[key];
        const durPct = invStack?.durability !== undefined && def && def.durability > 0
          ? Math.max(0, Math.min(100, Math.round((invStack.durability / def.durability) * 100)))
          : null;
        return `<button data-slot="${i}" class="mc-slot ${active ? "mc-slot--selected" : ""}" type="button" title="${formatBlockDisplayName(key)}">
          <img class="mc-slot-icon" src="${getBlockIconDataUri(key)}" alt="" />
          <span class="mc-slot-key">${i + 1}</span>
          ${count}
          ${durPct !== null ? `<span class="mc-slot-durability"><span style="width:${durPct}%;"></span></span>` : ""}
        </button>`;
      })
      .join("");
    this.hotbarEl.querySelectorAll("button").forEach((b) => {
      b.addEventListener("click", () => {
        r.world.player.selectedSlot = Number(b.getAttribute("data-slot"));
        this.updateHud(true);
      });
    });

    const bar = this.crackEl.firstElementChild as HTMLElement | null;
    if (r.breakingProgress > 0 && bar) {
      this.crackEl.style.display = "block";
      bar.style.width = `${Math.round(r.breakingProgress * 100)}%`;
    } else {
      this.crackEl.style.display = "none";
    }

    if (this.debugOpen) this.updateF3();
  }

  enqueueChunkMesh(cx: number, cz: number, isPlayerEdit = false): void {
    const runtime = (this as { runtime?: PlayRuntime }).runtime;
    if (!runtime) return;
    const col = runtime.world.store.getChunk(cx, cz);
    if (!col) return;
    for (let sy = 0; sy < col.sectionCount; sy++) {
      const sec = col.sections[sy];
      if (!sec || sec.isEmpty()) continue;
      this.scheduler.enqueue({
        cx,
        cz,
        sy,
        meshVersion: col.meshVersions[sy]!,
        distSq: cx * cx + cz * cz,
        inFrustum: true,
        isPlayerEdit,
      });
    }
  }

  private pumpWorkers(): void {
    const palette = this.runtime.world.registry.getPaletteKeys();
    for (let i = 0; i < 4; i++) {
      const job = this.scheduler.next();
      if (!job) break;
      const input = this.runtime.world.store.buildSectionMeshInput(job.cx, job.cz, job.sy);
      if (!input) continue;
      if (this.workers.length > 0) {
        const w = this.workers[this.workerCursor % this.workers.length]!;
        this.workerCursor++;
        w.postMessage({ input, palette }, [
          input.blocks.buffer,
          input.skyLight.buffer,
          input.blockLight.buffer,
          input.biomes.buffer,
        ]);
      } else {
        const out = meshSection(input, this.runtime.world.registry);
        this.gpu.enqueueUpload(out.cx, out.cz, out.sy, out.layers);
      }
    }
  }

  private syncEntityMeshes(): void {
    const alive = new Set<number>();
    for (const m of this.runtime.mobs) {
      alive.add(m.id);
      let mesh = this.mobMeshes.get(m.id);
      if (!mesh) {
        const color = m.kind === "zombie" ? 0x22c55e : m.kind === "creeper" ? 0x16a34a : m.kind === "pig" ? 0xf472b6 : 0x94a3b8;
        mesh = new THREE.Mesh(
          new THREE.BoxGeometry(0.7, 1.0, 0.7),
          new THREE.MeshBasicMaterial({ color }),
        );
        this.scene.add(mesh);
        this.mobMeshes.set(m.id, mesh);
      }
      mesh.position.set(m.x, m.y + 0.5, m.z);
    }
    for (const [id, mesh] of this.mobMeshes.entries()) {
      if (!alive.has(id)) {
        this.scene.remove(mesh);
        mesh.geometry.dispose();
        (mesh.material as THREE.Material).dispose();
        this.mobMeshes.delete(id);
      }
    }
  }

  private sampleInput(): InputFrame {
    const paused = this.overlay !== "none";
    const moveZ = paused ? 0 : (this.keys.has("KeyS") ? 1 : 0) - (this.keys.has("KeyW") ? 1 : 0);
    const moveX = paused ? 0 : (this.keys.has("KeyD") ? 1 : 0) - (this.keys.has("KeyA") ? 1 : 0);
    const frame: InputFrame = {
      tick: this.runtime.world.tick + 1,
      moveX,
      moveZ,
      yawDeg: this.yawDeg,
      pitchDeg: this.pitchDeg,
      jump: !paused && this.keys.has("Space"),
      sneak: !paused && (this.keys.has("ShiftLeft") || this.keys.has("ShiftRight")),
      sprint: !paused && this.keys.has("ControlLeft"),
      flyToggle: !paused && this.pendingFlyToggle,
      attack: !paused && this.pendingAttack,
      use: !paused && this.pendingUse,
      hotbarSlot: this.runtime.world.player.selectedSlot,
    };
    this.pendingAttack = false;
    this.pendingUse = false;
    this.pendingFlyToggle = false;
    return frame;
  }

  start(): void {
    this.lastFrameMs = performance.now();
    const loop = (now: number) => {
      const dtMs = Math.min(150, Math.max(0, now - this.lastFrameMs));
      this.lastFrameMs = now;
      this.smoothedFrameMs = this.smoothedFrameMs * 0.9 + dtMs * 0.1;
      this.accumulatorMs += dtMs;

      let steps = 0;
      while (this.accumulatorMs >= 50 && steps < 3) {
        if (this.overlay === "none") {
          this.runtime.stepTick(this.sampleInput());
        }
        this.accumulatorMs -= 50;
        steps++;
      }

      this.pumpWorkers();
      this.gpu.flushUploads(2.5);
      this.syncEntityMeshes();

      const dayPhase = (this.runtime.world.dayTime % 24000) / 24000;
      const sun = Math.max(0.08, Math.sin(dayPhase * Math.PI * 2) * 0.5 + 0.5);
      (this.scene.background as THREE.Color).setRGB(0.08 + sun * 0.45, 0.1 + sun * 0.62, 0.18 + sun * 0.75);

      if (this.runtime.lastTarget) {
        const t = this.runtime.lastTarget;
        this.outlineMesh.position.set(t.wx + 0.5, t.wy + 0.5, t.wz + 0.5);
        this.outlineMesh.visible = true;
      } else {
        this.outlineMesh.visible = false;
      }

      const alpha = this.accumulatorMs / 50;
      const pose = interpolatePlayerPose(this.runtime.world.player, alpha);
      const yawRad = (pose.yawDeg * Math.PI) / 180;
      const pitchRad = (pose.pitchDeg * Math.PI) / 180;
      const cosP = Math.cos(pitchRad);
      const fwdX = Math.sin(yawRad) * cosP;
      const fwdY = Math.sin(pitchRad);
      const fwdZ = -Math.cos(yawRad) * cosP;

      this.playerMesh.visible = this.thirdPerson;
      this.playerMesh.position.set(pose.x, pose.y + 0.9, pose.z);

      if (this.thirdPerson) {
        this.camera.position.set(pose.x - fwdX * 4, pose.eyeY - fwdY * 4 + 0.5, pose.z - fwdZ * 4);
      } else {
        this.camera.position.set(pose.x, pose.eyeY, pose.z);
      }
      this.camera.lookAt(pose.x + fwdX * 10, pose.eyeY + fwdY * 10, pose.z + fwdZ * 10);

      if (steps > 0) this.updateHud();
      this.renderer.render(this.scene, this.camera);
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  dispose(): void {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("mousemove", this.onMouseMove);
    window.removeEventListener("mousedown", this.onMouseDown);
    window.removeEventListener("resize", this.onResize);
    this.renderer.domElement.removeEventListener("click", this.onCanvasClick);
    for (const w of this.workers) w.terminate();
    for (const mesh of this.mobMeshes.values()) {
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    }
    this.mobMeshes.clear();
    this.outlineMesh.geometry.dispose();
    (this.outlineMesh.material as THREE.Material).dispose();
    this.playerMesh.geometry.dispose();
    (this.playerMesh.material as THREE.Material).dispose();
    this.hudRoot.remove();
    this.renderer.domElement.remove();
    this.gpu.dispose();
    this.renderer.dispose();
  }
}

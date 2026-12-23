// packages/ui/src/mc/titleScreen.ts
// Full-screen Minecraft Java Edition-inspired Title Menu & Dirt Loading Screen.
// 100% original procedural CSS/SVG assets; zero Mojang textures/fonts/logo/panorama.

import {
  formatGuiScaleLabel,
  pickSplashText,
  SPLASH_TEXTS,
} from "./mcComponents.js";
import type { GameSettings, GuiScale } from "../game/gameSettings.js";

export interface TitleScreenCallbacks {
  onPlayCreative: () => void;
  onPlaySurvival: () => void;
  onOpenEditor: () => void;
  onOpenReplay: () => void;
  onUpdateSettings: (patch: Partial<GameSettings>) => void;
}

export class TitleScreen {
  readonly root: HTMLElement;
  private splashIndex = 0;
  private splashTimer: number | null = null;
  private optionsOpen = false;
  private settings: GameSettings;
  private readonly callbacks: TitleScreenCallbacks;

  constructor(settings: GameSettings, callbacks: TitleScreenCallbacks) {
    this.settings = settings;
    this.callbacks = callbacks;
    this.root = document.createElement("div");
    this.root.id = "mc-title-screen";
    this.root.className = "mc-title-screen";
    this.render();
    if (typeof window !== "undefined") {
      this.splashTimer = window.setInterval(() => {
        this.splashIndex = (this.splashIndex + 1) % SPLASH_TEXTS.length;
        const el = this.root.querySelector("#mc-splash-text");
        if (el) el.textContent = pickSplashText(this.splashIndex);
      }, 4500);
    }
  }

  updateSettings(next: GameSettings): void {
    this.settings = next;
    if (this.optionsOpen) this.render();
  }

  private render(): void {
    const splash = pickSplashText(this.splashIndex);
    const rd = this.settings.renderDistance;
    const gs = this.settings.guiScale;

    const optionsModal = this.optionsOpen
      ? `
        <div class="mc-modal-backdrop" id="mc-title-options-modal">
          <div class="mc-panel" style="width:min(440px,92vw);max-height:calc(100vh - 32px);overflow-y:auto;display:flex;flex-direction:column;gap:10px;">
            <h2 style="margin:0;text-align:center;font-size:18px;text-shadow:2px 2px 0 #1f1f1f;">Options</h2>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
              <button id="t-opt-rd" class="mc-btn mc-btn--sm" type="button">Render Dist: ${rd}</button>
              <button id="t-opt-gs" class="mc-btn mc-btn--sm" type="button">GUI Scale: ${formatGuiScaleLabel(gs)}</button>
              <button id="t-opt-gfx" class="mc-btn mc-btn--sm" type="button">Graphics: ${this.settings.graphicsQuality === "fancy" ? "Fancy" : "Fast"}</button>
              <button id="t-opt-part" class="mc-btn mc-btn--sm" type="button">Particles: ${this.settings.particles}</button>
              <button id="t-opt-mute" class="mc-btn mc-btn--sm" type="button">Audio: ${this.settings.muted ? "OFF" : "ON"}</button>
              <button id="t-opt-autojump" class="mc-btn mc-btn--sm" type="button">Auto-Jump: ${this.settings.autoJump ? "ON" : "OFF"}</button>
            </div>
            <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;">
              FOV: <span id="t-opt-fov-val">${this.settings.fov}</span>
              <input id="t-opt-fov" class="mc-slider" type="range" min="55" max="110" value="${this.settings.fov}" />
            </label>
            <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;">
              Master Volume: <span id="t-opt-vol-val">${Math.round(this.settings.masterVolume * 100)}%</span>
              <input id="t-opt-vol" class="mc-slider" type="range" min="0" max="100" value="${Math.round(this.settings.masterVolume * 100)}" />
            </label>
            <button id="t-opt-done" class="mc-btn mc-btn--green" type="button">Done</button>
          </div>
        </div>
      `
      : "";

    this.root.innerHTML = `
      <div class="mc-pano-layer" aria-hidden="true"></div>
      <div class="mc-logo-wrap">
        <h1 class="mc-logo">ZaCraftntion</h1>
        <div class="mc-logo-sub">VOXEL SANDBOX &amp; REPLAY STUDIO</div>
        <div id="mc-splash-text" class="mc-splash" aria-live="polite">${splash}</div>
      </div>
      <div class="mc-title-menu" role="navigation" aria-label="Main Menu">
        <button id="title-btn-creative" class="mc-btn mc-btn--wide mc-btn--green" type="button">Play (Creative)</button>
        <button id="title-btn-survival" class="mc-btn mc-btn--wide" type="button">Play (Survival)</button>
        <div class="mc-title-row">
          <button id="title-btn-editor" class="mc-btn" type="button">Editor</button>
          <button id="title-btn-replay" class="mc-btn" type="button">Replay Studio</button>
        </div>
        <button id="title-btn-options" class="mc-btn mc-btn--wide" type="button">Options...</button>
      </div>
      <footer class="mc-title-footer">
        <span>ZaCraftntion 0.2.0 (TS Reference)</span>
        <span>Procedural Assets • MIT License</span>
      </footer>
      ${optionsModal}
    `;

    this.root.querySelector("#title-btn-creative")?.addEventListener("click", () => this.callbacks.onPlayCreative());
    this.root.querySelector("#title-btn-survival")?.addEventListener("click", () => this.callbacks.onPlaySurvival());
    this.root.querySelector("#title-btn-editor")?.addEventListener("click", () => this.callbacks.onOpenEditor());
    this.root.querySelector("#title-btn-replay")?.addEventListener("click", () => this.callbacks.onOpenReplay());
    this.root.querySelector("#title-btn-options")?.addEventListener("click", () => {
      this.optionsOpen = true;
      this.render();
    });
    this.root.querySelector(".mc-logo-wrap")?.addEventListener("click", () => {
      this.splashIndex = (this.splashIndex + 1) % SPLASH_TEXTS.length;
      const el = this.root.querySelector("#mc-splash-text");
      if (el) el.textContent = pickSplashText(this.splashIndex);
    });

    if (this.optionsOpen) {
      const nextRd = (cur: 2 | 4 | 6): 2 | 4 | 6 => (cur === 2 ? 4 : cur === 4 ? 6 : 2);
      const nextGs = (cur: GuiScale): GuiScale =>
        cur === "auto" ? 1 : cur === 1 ? 2 : cur === 2 ? 3 : cur === 3 ? 4 : "auto";
      this.root.querySelector("#t-opt-rd")?.addEventListener("click", () => {
        this.callbacks.onUpdateSettings({ renderDistance: nextRd(this.settings.renderDistance) });
      });
      this.root.querySelector("#t-opt-gs")?.addEventListener("click", () => {
        this.callbacks.onUpdateSettings({ guiScale: nextGs(this.settings.guiScale) });
      });
      this.root.querySelector("#t-opt-gfx")?.addEventListener("click", () => {
        this.callbacks.onUpdateSettings({ graphicsQuality: this.settings.graphicsQuality === "fast" ? "fancy" : "fast" });
      });
      this.root.querySelector("#t-opt-part")?.addEventListener("click", () => {
        const order: Array<"all" | "decreased" | "minimal"> = ["all", "decreased", "minimal"];
        const idx = order.indexOf(this.settings.particles);
        this.callbacks.onUpdateSettings({ particles: order[(idx + 1) % order.length]! });
      });
      this.root.querySelector("#t-opt-mute")?.addEventListener("click", () => {
        this.callbacks.onUpdateSettings({ muted: !this.settings.muted });
      });
      this.root.querySelector("#t-opt-autojump")?.addEventListener("click", () => {
        this.callbacks.onUpdateSettings({ autoJump: !this.settings.autoJump });
      });
      this.root.querySelector("#t-opt-fov")?.addEventListener("input", (e) => {
        const fov = Number((e.target as HTMLInputElement).value);
        const lbl = this.root.querySelector("#t-opt-fov-val");
        if (lbl) lbl.textContent = String(fov);
        this.callbacks.onUpdateSettings({ fov });
      });
      this.root.querySelector("#t-opt-vol")?.addEventListener("input", (e) => {
        const pct = Number((e.target as HTMLInputElement).value);
        const lbl = this.root.querySelector("#t-opt-vol-val");
        if (lbl) lbl.textContent = `${pct}%`;
        this.callbacks.onUpdateSettings({ masterVolume: pct / 100 });
      });
      this.root.querySelector("#t-opt-done")?.addEventListener("click", () => {
        this.optionsOpen = false;
        this.render();
      });
    }
  }

  dispose(): void {
    if (this.splashTimer !== null) {
      window.clearInterval(this.splashTimer);
      this.splashTimer = null;
    }
    this.root.remove();
  }
}

export function createLoadingScreen(container: HTMLElement): {
  setProgress: (loaded: number, total: number, statusText: string) => void;
  setError: (message: string, onBack: () => void) => void;
  remove: () => void;
} {
  const el = document.createElement("div");
  el.id = "mc-loading-screen";
  el.className = "mc-loading-screen mc-bg-dirt";
  el.innerHTML = `
    <div id="mc-loading-status" style="font-size:18px;font-weight:700;">Loading world...</div>
    <div class="mc-progress mc-loading-bar">
      <div id="mc-loading-fill" class="mc-progress__fill" style="width:0%;"></div>
    </div>
    <div id="mc-loading-pct" style="font-size:12px;color:#ffff55;">0%</div>
    <div style="font-size:11px;color:#d6d6d6;margin-top:8px;">Tip: Press Esc for Pause, E for Inventory, F3 for Debug, F9 to Record.</div>
  `;
  container.appendChild(el);
  const statusEl = el.querySelector("#mc-loading-status") as HTMLElement;
  const fillEl = el.querySelector("#mc-loading-fill") as HTMLElement;
  const pctEl = el.querySelector("#mc-loading-pct") as HTMLElement;

  return {
    setProgress: (loaded: number, total: number, statusText: string) => {
      const safeTotal = Math.max(1, total);
      const pct = Math.max(0, Math.min(100, Math.round((loaded / safeTotal) * 100)));
      statusEl.textContent = statusText;
      fillEl.style.width = `${pct}%`;
      pctEl.textContent = `${pct}% (${loaded}/${total} chunks)`;
    },
    setError: (message: string, onBack: () => void) => {
      statusEl.textContent = "Failed to start world";
      statusEl.style.color = "#ff8888";
      fillEl.style.width = "0%";
      pctEl.textContent = message;
      pctEl.style.color = "#ffb3b3";
      pctEl.style.maxWidth = "min(720px, 90vw)";
      pctEl.style.whiteSpace = "pre-wrap";
      const back = document.createElement("button");
      back.type = "button";
      back.className = "mc-btn";
      back.textContent = "Back to Title";
      back.style.marginTop = "14px";
      back.addEventListener("click", onBack);
      el.appendChild(back);
    },
    remove: () => el.remove(),
  };
}

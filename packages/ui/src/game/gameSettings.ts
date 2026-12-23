// packages/ui/src/game/gameSettings.ts
// Key rebinding, auto-jump, FOV, render distance, GUI scale, graphics quality,
// particles, audio settings model, and localStorage persistence.

export type GameAction =
  | "forward"
  | "backward"
  | "left"
  | "right"
  | "jump"
  | "sneak"
  | "sprint"
  | "toggleCamera"
  | "toggleInventory";

export type GuiScale = "auto" | 1 | 2 | 3 | 4;
export type GraphicsQuality = "fast" | "fancy";
export type ParticleLevel = "all" | "decreased" | "minimal";

export const DEFAULT_KEYBINDS: Readonly<Record<GameAction, string>> = {
  forward: "KeyW",
  backward: "KeyS",
  left: "KeyA",
  right: "KeyD",
  jump: "Space",
  sneak: "ShiftLeft",
  sprint: "ControlLeft",
  toggleCamera: "F5",
  toggleInventory: "KeyE",
};

export interface GameSettings {
  renderDistance: 2 | 4 | 6;
  fov: number;
  guiScale: GuiScale;
  graphicsQuality: GraphicsQuality;
  particles: ParticleLevel;
  autoJump: boolean;
  masterVolume: number;
  muted: boolean;
  keybinds: Record<GameAction, string>;
}

const SETTINGS_STORAGE_KEY = "zacraftntion.settings.v1";

export function createDefaultSettings(): GameSettings {
  return {
    renderDistance: 4,
    fov: 70,
    guiScale: "auto",
    graphicsQuality: "fast",
    particles: "all",
    autoJump: false,
    masterVolume: 0.7,
    muted: false,
    keybinds: { ...DEFAULT_KEYBINDS },
  };
}

export function rebindKey(settings: GameSettings, action: GameAction, code: string): GameSettings {
  if (!code.trim()) return settings;
  return {
    ...settings,
    keybinds: {
      ...settings.keybinds,
      [action]: code,
    },
  };
}

export function clampSettings(s: GameSettings): GameSettings {
  const rd: 2 | 4 | 6 = s.renderDistance <= 2 ? 2 : s.renderDistance <= 4 ? 4 : 6;
  const gs: GuiScale =
    s.guiScale === "auto" || s.guiScale === 1 || s.guiScale === 2 || s.guiScale === 3 || s.guiScale === 4
      ? s.guiScale
      : "auto";
  const gq: GraphicsQuality = s.graphicsQuality === "fancy" ? "fancy" : "fast";
  const pt: ParticleLevel =
    s.particles === "minimal" || s.particles === "decreased" ? s.particles : "all";
  return {
    ...s,
    renderDistance: rd,
    fov: Math.max(55, Math.min(110, Number.isFinite(s.fov) ? s.fov : 70)),
    guiScale: gs,
    graphicsQuality: gq,
    particles: pt,
    masterVolume: Math.max(0, Math.min(1, Number.isFinite(s.masterVolume) ? s.masterVolume : 0.7)),
  };
}

export function loadPersistedSettings(): GameSettings {
  const defaults = createDefaultSettings();
  if (typeof localStorage === "undefined") return defaults;
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<GameSettings>;
    return clampSettings({
      ...defaults,
      ...parsed,
      keybinds: { ...defaults.keybinds, ...(parsed.keybinds ?? {}) },
    });
  } catch {
    return defaults;
  }
}

export function savePersistedSettings(settings: GameSettings): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(clampSettings(settings)));
  } catch {
    // Ignore quota/privacy storage errors cleanly
  }
}

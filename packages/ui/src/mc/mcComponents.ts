// packages/ui/src/mc/mcComponents.ts
// Shared Minecraft-style UI helpers: button factory, GUI scale applicator,
// splash texts, and formatting utilities. Zero Mojang assets.

import type { GuiScale } from "../game/gameSettings.js";

export const SPLASH_TEXTS: readonly string[] = [
  "100% procedural pixels!",
  "Zero Mojang assets!",
  "Built for Vega GPUs!",
  "Deterministic replays!",
  "Rust-ready pure core!",
  "y = -64 to 191!",
  "Chunk by chunk!",
  "Press F9 to record!",
  "Now with Catmull-Rom!",
  "Sharp bevels only!",
];

export function pickSplashText(index: number): string {
  const safe = ((Math.floor(index) % SPLASH_TEXTS.length) + SPLASH_TEXTS.length) % SPLASH_TEXTS.length;
  return SPLASH_TEXTS[safe]!;
}

export function computeGuiScaleFactor(scale: GuiScale, viewportWidth = 1280): number {
  if (scale !== "auto") return Math.max(0.85, Math.min(1.45, 0.72 + scale * 0.16));
  if (viewportWidth < 900) return 0.88;
  if (viewportWidth < 1400) return 1.0;
  return 1.12;
}

export function applyGuiScale(scale: GuiScale, target?: HTMLElement): number {
  const w = typeof window !== "undefined" ? window.innerWidth || 1280 : 1280;
  const factor = computeGuiScaleFactor(scale, w);
  const el = target ?? (typeof document !== "undefined" ? document.documentElement : null);
  el?.style.setProperty("--mc-scale", factor.toFixed(2));
  return factor;
}

export function formatGuiScaleLabel(scale: GuiScale): string {
  return scale === "auto" ? "Auto" : String(scale);
}

export function createMcButton(
  label: string,
  options: { id?: string; variant?: "default" | "green" | "danger"; size?: "md" | "sm"; wide?: boolean; disabled?: boolean; title?: string } = {},
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  if (options.id) btn.id = options.id;
  const classes = ["mc-btn"];
  if (options.variant === "green") classes.push("mc-btn--green");
  if (options.variant === "danger") classes.push("mc-btn--danger");
  if (options.size === "sm") classes.push("mc-btn--sm");
  if (options.wide) classes.push("mc-btn--wide");
  btn.className = classes.join(" ");
  btn.textContent = label;
  if (options.disabled) btn.disabled = true;
  if (options.title) btn.title = options.title;
  return btn;
}

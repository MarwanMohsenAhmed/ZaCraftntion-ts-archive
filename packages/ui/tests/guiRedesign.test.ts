import { describe, expect, it } from "vitest";
import { parseInitialMode } from "../src/appShell.js";
import { clampSettings, createDefaultSettings } from "../src/game/gameSettings.js";
import { computeGuiScaleFactor, formatGuiScaleLabel, pickSplashText, SPLASH_TEXTS } from "../src/mc/mcComponents.js";
import { formatBlockDisplayName, getBlockIconDataUri, getHudIconSvg } from "../src/mc/mcIcons.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("Final-v5 GUI Redesign — Design System, Routing, Icons & Critical IDs", () => {
  it("routes default entry to Title menu and preserves direct Editor/Play/Replay routes", () => {
    expect(parseInitialMode("", "")).toBe("title");
    expect(parseInitialMode("?mode=title", "")).toBe("title");
    expect(parseInitialMode("", "#title")).toBe("title");
    expect(parseInitialMode("?mode=editor", "")).toBe("editor");
    expect(parseInitialMode("", "#editor")).toBe("editor");
    expect(parseInitialMode("?mode=play", "")).toBe("play");
    expect(parseInitialMode("?mode=replay", "")).toBe("replay");
  });

  it("clamps and formats GUI Scale settings (Auto/1/2/3/4)", () => {
    const def = createDefaultSettings();
    expect(def.guiScale).toBe("auto");
    expect(formatGuiScaleLabel("auto")).toBe("Auto");
    expect(formatGuiScaleLabel(3)).toBe("3");
    expect(clampSettings({ ...def, guiScale: 4 }).guiScale).toBe(4);
    expect(clampSettings({ ...def, guiScale: 99 as never }).guiScale).toBe("auto");
    expect(computeGuiScaleFactor(1, 1280)).toBeLessThan(computeGuiScaleFactor(4, 1280));
    expect(computeGuiScaleFactor("auto", 800)).toBeLessThan(computeGuiScaleFactor("auto", 1600));
  });

  it("generates original procedural SVG pixel icons with zero external/Mojang URLs", () => {
    const grass = getBlockIconDataUri("minecraft:grass_block");
    expect(grass.startsWith("data:image/svg+xml")).toBe(true);
    expect(grass).not.toMatch(/mojang|minecraft\.net|https:\/\//i);

    const heart = getHudIconSvg("heartFull");
    expect(heart).toContain("<svg");
    expect(heart).not.toMatch(/http|mojang/i);

    expect(formatBlockDisplayName("minecraft:oak_planks")).toBe("Oak Planks");
    expect(SPLASH_TEXTS.length).toBeGreaterThanOrEqual(8);
    expect(pickSplashText(0)).toBe(SPLASH_TEXTS[0]);
    expect(pickSplashText(SPLASH_TEXTS.length)).toBe(SPLASH_TEXTS[0]);
  });

  it("retains critical GUI IDs and Minecraft theme classes across Title, Play, Replay & Editor", () => {
    const uiDir = resolve(__dirname, "..");
    const html = readFileSync(resolve(uiDir, "index.html"), "utf8");
    const css = readFileSync(resolve(uiDir, "src/mcTheme.css"), "utf8");
    const titleSrc = readFileSync(resolve(uiDir, "src/mc/titleScreen.ts"), "utf8");
    const gameSrc = readFileSync(resolve(uiDir, "src/game/gameApp.ts"), "utf8");
    const replaySrc = readFileSync(resolve(uiDir, "src/replay/replayStudioApp.ts"), "utf8");

    expect(html).toContain("mcTheme.css");
    expect(html).toContain('id="app"');
    expect(css).toContain(".mc-btn");
    expect(css).toContain(".mc-slot");
    expect(css).toContain(".mc-tooltip");
    expect(css).toContain("prefers-reduced-motion");

    for (const id of ["title-btn-creative", "title-btn-survival", "title-btn-editor", "title-btn-replay", "title-btn-options", "mc-loading-screen"]) {
      expect(titleSrc).toContain(id);
    }
    for (const id of ["g-hotbar", "g-vitals", "g-xp", "g-bossbar", "g-f3", "g-modal", "g-death", "g-chat", "p-back", "p-options", "p-quit", "o-gs"]) {
      expect(gameSrc).toContain(id);
    }
    for (const id of ["rs-ruler", "rs-scrub", "rs-play", "rs-prev", "rs-next", "rs-export-png-zip", "rs-export-webm", "rs-tab-kf", "rs-tab-export"]) {
      expect(replaySrc).toContain(id);
    }
  });
});

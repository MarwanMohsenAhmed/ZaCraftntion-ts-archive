// packages/ui/src/appShell.ts
// Entry router for ZaCraftntion:
//   - Default entry: Minecraft-style full-screen Title Menu ("title")
//   - Direct URL/hash routes: ?mode=title|play|replay|editor or #title|#play|#replay|#editor
//   - Preserves the legacy Editor without modifying main.ts monolith logic
//   - Applies persisted GUI scale setting on boot and on resize

import { GameApp } from "./game/gameApp.js";
import {
  clampSettings,
  loadPersistedSettings,
  savePersistedSettings,
  type GameSettings,
} from "./game/gameSettings.js";
import { applyGuiScale } from "./mc/mcComponents.js";
import { TitleScreen, createLoadingScreen } from "./mc/titleScreen.js";
import { ReplayStudioApp } from "./replay/replayStudioApp.js";

export type AppMode = "title" | "editor" | "play" | "replay";

export function parseInitialMode(search: string, hash: string): AppMode {
  const params = new URLSearchParams(search);
  const m = (params.get("mode") || hash.replace(/^#/, "")).toLowerCase();
  if (m === "play" || m === "replay" || m === "editor" || m === "title") return m;
  return "title";
}

export function mountAppShell(): void {
  const editorApp = document.getElementById("app");
  if (!editorApp) return;

  let settings: GameSettings = loadPersistedSettings();
  applyGuiScale(settings.guiScale);

  const stage = document.createElement("div");
  stage.id = "zacraftntion-mode-stage";
  stage.style.cssText = "display:none;width:100vw;height:100vh;position:relative;overflow:hidden;";
  document.body.appendChild(stage);

  let activeTitle: TitleScreen | null = null;
  let activeGame: GameApp | null = null;
  let activeReplay: ReplayStudioApp | null = null;
  let latestReplayBytes: Uint8Array | null = null;

  const updateSettings = (patch: Partial<GameSettings>) => {
    settings = clampSettings({ ...settings, ...patch });
    savePersistedSettings(settings);
    applyGuiScale(settings.guiScale);
    activeTitle?.updateSettings(settings);
  };

  window.addEventListener("resize", () => applyGuiScale(settings.guiScale));

  // Add subtle Minecraft-beveled "Title" button inside legacy Editor toolbar so users aren't trapped
  const editorTopRight = editorApp.querySelector(".top-bar__right");
  if (editorTopRight && !editorTopRight.querySelector("#editor-btn-title")) {
    const titleBtn = document.createElement("button");
    titleBtn.id = "editor-btn-title";
    titleBtn.type = "button";
    titleBtn.className = "tool-btn tool-btn--compact";
    titleBtn.textContent = "Title";
    titleBtn.title = "Return to ZaCraftntion Title Screen";
    titleBtn.addEventListener("click", () => setMode("title"));
    editorTopRight.appendChild(titleBtn);
  }

  const setMode = (mode: AppMode, opts: { creative?: boolean } = {}) => {
    activeTitle?.dispose();
    activeTitle = null;
    activeGame?.dispose();
    activeGame = null;
    activeReplay?.dispose();
    activeReplay = null;
    stage.innerHTML = "";

    const isEditor = mode === "editor";
    editorApp.style.display = isEditor ? "" : "none";
    stage.style.display = isEditor ? "none" : "block";

    if (mode === "title") {
      activeTitle = new TitleScreen(settings, {
        onPlayCreative: () => setMode("play", { creative: true }),
        onPlaySurvival: () => setMode("play", { creative: false }),
        onOpenEditor: () => setMode("editor"),
        onOpenReplay: () => setMode("replay"),
        onUpdateSettings: updateSettings,
      });
      stage.appendChild(activeTitle.root);
    } else if (mode === "play") {
      const loader = createLoadingScreen(stage);
      loader.setProgress(0, 25, "Building terrain...");
      requestAnimationFrame(() => {
        try {
          activeGame = new GameApp({
            container: stage,
            useWorkers: true,
            creative: opts.creative ?? true,
            initialSettings: settings,
            onSettingsChange: updateSettings,
            onOpenReplay: (bytes) => {
              latestReplayBytes = bytes;
            },
            onNavigateMode: (target) => setMode(target),
          });
          const chunks = activeGame.runtime.world.store.columns.size;
          const rd = Math.min(2, activeGame.runtime.settings.renderDistance);
          const total = (rd * 2 + 1) * (rd * 2 + 1);
          loader.setProgress(chunks, total, "Preparing chunks...");
          activeGame.start();
          loader.remove();
        } catch (error) {
          activeGame = null;
          console.error("ZaCraftntion failed to start Play mode", error);
          loader.setError(
            error instanceof Error ? error.message : String(error),
            () => setMode("title"),
          );
        }
      });
    } else if (mode === "replay") {
      activeReplay = new ReplayStudioApp(stage, undefined, {
        onNavigateMode: (target) => setMode(target),
      });
      if (latestReplayBytes) {
        activeReplay.loadBytes(latestReplayBytes);
      }
      activeReplay.start();
    }
  };

  const initial = parseInitialMode(window.location.search, window.location.hash);
  setMode(initial);
}

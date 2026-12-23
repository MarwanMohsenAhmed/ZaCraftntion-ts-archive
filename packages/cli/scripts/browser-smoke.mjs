#!/usr/bin/env node
// Opt-in headless-browser smoke test for the Minecraft Animation Engine UI.
//
// Drives a real Chrome/Chromium over the DevTools Protocol:
//   - real WebGL UI load (revision badge + WebSocket Connected + live canvas)
//   - playback DOM identity (timeline rows are not rebuilt while playing)
//   - scrub DOM identity (timeline rows / keyframe DOM survive frame slider input)
//   - real timeline keyframe drag (CDP mouse input moves steve.root.pos @ frame 10)
//   - cancel WebM export (no file downloaded)
//   - real WebM export + EBML magic + optional ffprobe/ffmpeg verification
//
// Requires built artifacts (run `npm run build` first):
//   packages/cli/dist, packages/core/dist, packages/ui/dist
//
// Run directly: `node packages/cli/scripts/browser-smoke.mjs`
// or via npm:   `npm run test:browser`
//
// Set CHROME_PATH to point at a specific Chrome/Chromium executable.

import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

import { writeSceneFileAtomic } from "../dist/io.js";
import { startServeServer } from "../dist/serve.js";
import { applyOp, createDefaultScene } from "../../core/dist/index.js";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const CLI_DIR = resolve(SCRIPT_DIR, "..");
const UI_DIST_DIR = resolve(CLI_DIR, "../ui/dist");
const UI_INDEX_HTML = join(UI_DIST_DIR, "index.html");

const TEST_FPS = 24;
const TEST_DURATION_FRAMES = 48;
const ORIGINAL_KF_FRAME = 10;

const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

function log(message) {
  process.stdout.write(`${message}\n`);
}

function fail(message) {
  throw new Error(message);
}

function findOnPath(names) {
  const pathValue = process.env.PATH ?? "";
  const pathDirs = pathValue.split(sep).filter((entry) => entry.length > 0);
  const rawExts =
    process.platform === "win32"
      ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";")
      : [""];
  const exts = rawExts.map((ext) =>
    process.platform === "win32" ? ext.toLowerCase() : ext,
  );
  for (const name of names) {
    const hasExt = extname(name).length > 0;
    for (const dir of pathDirs) {
      if (hasExt) {
        const candidate = join(dir, name);
        if (existsSync(candidate)) return candidate;
      } else {
        for (const ext of exts) {
          const candidate = join(dir, name + ext);
          if (existsSync(candidate)) return candidate;
        }
      }
    }
  }
  return null;
}

function findBrowser() {
  const envPath = process.env.CHROME_PATH;
  if (envPath !== undefined && envPath.trim().length > 0) {
    const trimmed = envPath.trim();
    if (existsSync(trimmed)) return trimmed;
    fail(`CHROME_PATH is set to "${trimmed}" but no executable exists there.`);
  }

  const absoluteCandidates = [];
  if (process.platform === "win32") {
    const programFiles = process.env.PROGRAMFILES ?? "C:\\Program Files";
    const programFilesX86 = process.env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)";
    const localAppData = process.env.LOCALAPPDATA ?? "";
    absoluteCandidates.push(
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
      join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
      join(localAppData, "Google", "Chrome\\Application\\chrome.exe"),
      "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
      join(programFilesX86, "Microsoft", "Edge\\Application\\msedge.exe"),
      join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
    );
  } else if (process.platform === "darwin") {
    absoluteCandidates.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    );
  } else {
    absoluteCandidates.push(
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      "/snap/bin/chromium",
    );
  }
  for (const candidate of absoluteCandidates) {
    if (existsSync(candidate)) return candidate;
  }

  const fromPath = findOnPath([
    "google-chrome",
    "chromium",
    "chromium-browser",
    "chrome",
  ]);
  return fromPath;
}

function sanitizeForConsole(text, limit = 100) {
  const singleLine = String(text).replace(/\s+/g, " ").trim();
  return singleLine.length > limit ? `${singleLine.slice(0, limit)}…` : singleLine;
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.consoleMessages = [];
    this.exceptionMessages = [];
  }

  connect() {
    return new Promise((resolvePromise, rejectPromise) => {
      const ws = new WebSocket(this.wsUrl, { perMessageDeflate: false });
      this.ws = ws;
      let settled = false;
      ws.once("open", () => {
        settled = true;
        resolvePromise();
      });
      ws.once("error", (err) => {
        if (!settled) {
          settled = true;
          rejectPromise(new Error(`CDP WebSocket error: ${err instanceof Error ? err.message : String(err)}`));
        }
      });
      ws.on("message", (data) => {
        this.handleMessage(data);
      });
      ws.on("close", () => {
        for (const [, entry] of this.pending) {
          clearTimeout(entry.timer);
          entry.reject(new Error(`CDP socket closed while waiting for ${entry.method}`));
        }
        this.pending.clear();
      });
    });
  }

  handleMessage(data) {
    let msg;
    try {
      msg = JSON.parse(typeof data === "string" ? data : data.toString("utf8"));
    } catch {
      return;
    }
    if (msg.id !== undefined) {
      const entry = this.pending.get(msg.id);
      if (entry === undefined) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error !== undefined) {
        entry.reject(
          new Error(
            `CDP ${entry.method} failed: ${msg.error.message ?? JSON.stringify(msg.error)}`,
          ),
        );
      } else {
        entry.resolve(msg.result ?? {});
      }
      return;
    }
    if (msg.method === "Runtime.consoleAPICalled") {
      const args = Array.isArray(msg.params?.args) ? msg.params.args : [];
      const text = args
        .map((a) => (typeof a.value === "string" ? a.value : a.description ?? a.type ?? ""))
        .join(" ");
      if (text.length > 0) {
        this.consoleMessages.push(`[${msg.params?.type ?? "log"}] ${text}`);
        if (this.consoleMessages.length > 100) this.consoleMessages.shift();
      }
    } else if (msg.method === "Runtime.exceptionThrown") {
      const details = msg.params?.exceptionDetails;
      const text =
        details?.exception?.description ?? details?.text ?? "Uncaught page exception";
      this.exceptionMessages.push(text);
      if (this.exceptionMessages.length > 50) this.exceptionMessages.shift();
    }
  }

  send(method, params = {}, sessionId, timeoutMs = 30000) {
    if (this.ws === null || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`CDP socket is not open (trying to send ${method})`));
    }
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId !== undefined) payload.sessionId = sessionId;
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectPromise(new Error(`CDP ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer, method });
      this.ws.send(JSON.stringify(payload), (err) => {
        if (err) {
          const entry = this.pending.get(id);
          if (entry !== undefined) {
            this.pending.delete(id);
            clearTimeout(entry.timer);
            rejectPromise(new Error(`CDP ${method} send failed: ${err.message}`));
          }
        }
      });
    });
  }

  close() {
    if (this.ws !== null) {
      try {
        this.ws.terminate();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }
}

async function pollUntil(fn, { timeoutMs, intervalMs = 50, label }) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  let lastValue;
  for (;;) {
    try {
      const value = await fn();
      lastValue = value;
      if (value) return value;
      lastError = null;
    } catch (err) {
      lastError = err;
    }
    if (Date.now() >= deadline) {
      const detail =
        lastError !== null
          ? ` last error: ${lastError instanceof Error ? lastError.message : String(lastError)}`
          : "";
      fail(`Timed out after ${timeoutMs}ms waiting for ${label}.${detail}`);
    }
    await sleep(intervalMs);
  }
}

function listDownloadFiles(downloadsDir) {
  try {
    return readdirSync(downloadsDir);
  } catch {
    return [];
  }
}

function findWebmFiles(downloadsDir) {
  const webms = [];
  for (const name of listDownloadFiles(downloadsDir)) {
    if (!name.toLowerCase().endsWith(".webm")) continue;
    const fullPath = join(downloadsDir, name);
    try {
      const st = statSync(fullPath);
      if (st.isFile()) webms.push({ name, path: fullPath, size: st.size, mtimeMs: st.mtimeMs });
    } catch {
      // File vanished mid-scan; ignore.
    }
  }
  webms.sort((a, b) => a.mtimeMs - b.mtimeMs);
  return webms;
}

function buildTestScene() {
  let scene = createDefaultScene({ fps: TEST_FPS, durationFrames: TEST_DURATION_FRAMES });
  const ops = [
    { type: "meta.set", fps: TEST_FPS, durationFrames: TEST_DURATION_FRAMES },
    { type: "block.set", pos: [0, 0, 0], blockId: "minecraft:stone" },
    { type: "block.set", pos: [1, 0, 0], blockId: "minecraft:oak_planks" },
    {
      type: "kf.set",
      targetPath: "steve.root.pos",
      frame: ORIGINAL_KF_FRAME,
      value: [0, 0, 0],
      easing: "linear",
    },
  ];
  for (const op of ops) {
    const result = applyOp(scene, op);
    if (!result.ok) {
      fail(`Failed to build test scene op ${JSON.stringify(op)}: ${result.error}`);
    }
    scene = result.scene;
  }
  return scene;
}

async function readFirstBytes(filePath, count) {
  const fd = openSync(filePath, "r");
  try {
    const buffer = Buffer.alloc(count);
    const bytesRead = readSync(fd, buffer, 0, count, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    closeSync(fd);
  }
}

function probeWebmWithFfprobe(filePath) {
  const versionCheck = spawnSync("ffprobe", ["-version"], {
    encoding: "utf8",
    timeout: 15000,
  });
  if (versionCheck.error !== undefined) {
    if (versionCheck.error.code === "ENOENT") return { available: false };
    fail(`ffprobe availability check failed: ${versionCheck.error.message}`);
  }
  if (versionCheck.status !== 0) {
    return { available: false, note: `ffprobe -version exited ${versionCheck.status}` };
  }

  const args = [
    "-v",
    "error",
    "-count_frames",
    "-select_streams",
    "v:0",
    "-show_entries",
    "format=duration:stream=codec_name,width,height,nb_read_frames",
    "-of",
    "json",
    filePath,
  ];
  const result = spawnSync("ffprobe", args, { encoding: "utf8", timeout: 60000 });
  if (result.error !== undefined) {
    fail(`ffprobe failed to run: ${result.error.message}`);
  }
  if (result.status !== 0) {
    fail(
      `ffprobe exited ${result.status}: ${sanitizeForConsole(result.stderr ?? "", 400)}`,
    );
  }
  let parsed;
  try {
    parsed = JSON.parse(result.stdout);
  } catch (err) {
    fail(`ffprobe returned invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  return { available: true, parsed };
}

function verifyWebmWithFfprobe(filePath) {
  const probe = probeWebmWithFfprobe(filePath);
  if (!probe.available) {
    log(`NOTE: ffprobe not available on PATH; skipping codec/frame/duration assertions.${probe.note ? ` (${probe.note})` : ""}`);
    return null;
  }
  const stream = Array.isArray(probe.parsed.streams) ? probe.parsed.streams[0] : undefined;
  if (stream === undefined) {
    fail(`ffprobe found no video stream in ${filePath}: ${JSON.stringify(probe.parsed)}`);
  }
  const codec = String(stream.codec_name ?? "");
  if (codec !== "vp8" && codec !== "vp9") {
    fail(`Expected VP8 or VP9 video codec, got "${codec}".`);
  }
  const width = Number(stream.width);
  if (!Number.isFinite(width) || width <= 0) {
    fail(`Expected positive video width, got ${String(stream.width)}.`);
  }
  const nbReadFrames = Number(stream.nb_read_frames);
  if (nbReadFrames !== TEST_DURATION_FRAMES) {
    fail(
      `Expected nb_read_frames == ${TEST_DURATION_FRAMES}, got ${String(stream.nb_read_frames)}.`,
    );
  }
  const duration = Number(probe.parsed.format?.duration);
  const expectedDuration = TEST_DURATION_FRAMES / TEST_FPS;
  if (!Number.isFinite(duration) || Math.abs(duration - expectedDuration) > 0.15) {
    fail(
      `Expected duration ~${expectedDuration.toFixed(2)}s (±0.15), got ${String(probe.parsed.format?.duration)}.`,
    );
  }
  log(
    `PASS: ffprobe verified codec=${codec} width=${width} frames=${nbReadFrames} duration=${duration.toFixed(3)}s`,
  );
  return { codec, width, nbReadFrames, duration };
}

function verifyWebmWithFfmpeg(filePath) {
  const check = spawnSync("ffmpeg", ["-version"], { encoding: "utf8", timeout: 15000 });
  if (check.error !== undefined) {
    if (check.error.code === "ENOENT") {
      log("NOTE: ffmpeg not available on PATH; skipping full decode check.");
      return;
    }
    fail(`ffmpeg availability check failed: ${check.error.message}`);
  }
  if (check.status !== 0) {
    log(`NOTE: ffmpeg -version exited ${check.status}; skipping full decode check.`);
    return;
  }
  const decode = spawnSync(
    "ffmpeg",
    ["-v", "error", "-i", filePath, "-f", "null", "-"],
    { encoding: "utf8", timeout: 60000 },
  );
  if (decode.error !== undefined) {
    fail(`ffmpeg decode failed to run: ${decode.error.message}`);
  }
  if (decode.status !== 0) {
    fail(
      `ffmpeg decode exited ${decode.status}: ${sanitizeForConsole(decode.stderr ?? "", 400)}`,
    );
  }
  const stderr = (decode.stderr ?? "").trim();
  if (stderr.length > 0) {
    fail(`ffmpeg decode reported errors: ${sanitizeForConsole(stderr, 400)}`);
  }
  log("PASS: ffmpeg decoded the WebM to null without errors.");
}

async function stopChrome(child) {
  if (child === null || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        timeout: 15000,
      });
    } catch {
      // Fall through to child.kill below.
    }
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // ignore
  }
  await Promise.race([
    new Promise((resolvePromise) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolvePromise();
        return;
      }
      child.once("exit", () => resolvePromise());
    }),
    sleep(3000),
  ]);
  try {
    child.unref();
  } catch {
    // ignore
  }
}

async function main() {
  if (!existsSync(UI_INDEX_HTML)) {
    process.stderr.write(
      `ERROR: built UI not found at ${UI_INDEX_HTML}.\n` +
        "Run `npm run build` first (from the repository root).\n",
    );
    process.exitCode = 1;
    return;
  }

  const chromePath = findBrowser();
  if (chromePath === null) {
    log("SKIPPED: no Chrome/Chromium found");
    return;
  }
  log(`Using browser: ${chromePath}`);

  const workDir = mkdtempSync(join(tmpdir(), "mc-anim-browser-smoke-"));
  const userDataDir = join(workDir, "user-data");
  const downloadsDir = join(workDir, "downloads");
  const scenePath = join(workDir, "smoke.scene.json");
  mkdirSync(userDataDir, { recursive: true });
  mkdirSync(downloadsDir, { recursive: true });

  let server = null;
  let chrome = null;
  let cdp = null;
  let sessionId = null;
  let chromeStderr = "";
  let stage = "initializing";

  const evaluate = async (expression) => {
    if (cdp === null || sessionId === null) fail("CDP session is not ready.");
    const result = await cdp.send(
      "Runtime.evaluate",
      {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
        includeCommandLineAPI: false,
      },
      sessionId,
    );
    if (result.exceptionDetails !== undefined) {
      const desc =
        result.exceptionDetails.exception?.description ??
        result.exceptionDetails.text ??
        "page evaluation threw";
      fail(`Page evaluation failed: ${desc}`);
    }
    return result.result?.value;
  };

  const clickById = (id) =>
    evaluate(`(() => {
      const el = document.getElementById(${JSON.stringify(id)});
      if (!el) throw new Error('Missing element #' + ${JSON.stringify(id)});
      el.click();
      return true;
    })()`);

  const readButtonText = () =>
    evaluate(
      `(() => { const el = document.getElementById('export-video-btn'); return el ? (el.textContent || '').trim() : null; })()`,
    );

  const readFrameCounterText = () =>
    evaluate(
      `(() => { const el = document.getElementById('frame-counter'); return el ? (el.textContent || '').trim() : null; })()`,
    );

  const visibleErrorBanner = () =>
    evaluate(`(() => {
      const banner = document.getElementById('status-banner');
      if (!banner || banner.hidden) return null;
      const text = (banner.textContent || '').replace(/\\s+/g, ' ').trim();
      return { text, isError: banner.classList.contains('status-banner--error') };
    })()`);

  try {
    // --- Prepare scene + server -------------------------------------------
    stage = "creating test scene and server";
    const scene = buildTestScene();
    await writeSceneFileAtomic(scenePath, scene, { allowOverwrite: true });

    server = await startServeServer({
      filePath: scenePath,
      host: "127.0.0.1",
      port: 0,
      uiDistDir: UI_DIST_DIR,
    });
    log(`Serve server: ${server.url}`);

    // --- Launch headless Chrome -------------------------------------------
    stage = "launching headless Chrome";
    const chromeArgs = [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--window-size=1200,760",
      "--enable-unsafe-swiftshader",
      "--use-angle=swiftshader",
      "--ignore-gpu-blocklist",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-backgrounding-occluded-windows",
      "--disable-dev-shm-usage",
      "--autoplay-policy=no-user-gesture-required",
      "about:blank",
    ];
    if (
      process.platform === "linux" &&
      typeof process.getuid === "function" &&
      process.getuid() === 0
    ) {
      chromeArgs.unshift("--no-sandbox");
    }
    chrome = spawn(chromePath, chromeArgs, {
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: true,
    });
    chrome.stderr?.on("data", (chunk) => {
      chromeStderr += chunk.toString("utf8");
      if (chromeStderr.length > 64000) chromeStderr = chromeStderr.slice(-64000);
    });
    chrome.once("error", (err) => {
      chromeStderr += `\nChrome spawn error: ${err.message}`;
    });

    const portFile = join(userDataDir, "DevToolsActivePort");
    const portInfo = await pollUntil(
      () => {
        if (chrome.exitCode !== null) {
          fail(
            `Chrome exited early with code ${chrome.exitCode}. stderr: ${sanitizeForConsole(chromeStderr.slice(-1000), 1000)}`,
          );
        }
        if (!existsSync(portFile)) return null;
        const raw = readFileSync(portFile, "utf8").trim();
        if (raw.length === 0) return null;
        const lines = raw.split(/\r?\n/).map((l) => l.trim());
        const port = Number(lines[0]);
        if (!Number.isFinite(port) || port <= 0) return null;
        const wsPath = lines[1] && lines[1].startsWith("/") ? lines[1] : "/devtools/browser";
        return { port, wsPath };
      },
      { timeoutMs: 20000, intervalMs: 100, label: "Chrome DevToolsActivePort" },
    );

    const browserWsUrl = `ws://127.0.0.1:${portInfo.port}${portInfo.wsPath}`;
    cdp = new CdpClient(browserWsUrl);
    await cdp.connect();
    log(`CDP connected: ${browserWsUrl}`);

    const created = await cdp.send("Target.createTarget", { url: "about:blank" });
    const targetId = created.targetId;
    if (typeof targetId !== "string") fail("Target.createTarget returned no targetId.");
    const attached = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    sessionId = attached.sessionId;
    if (typeof sessionId !== "string") fail("Target.attachToTarget returned no sessionId.");

    await cdp.send("Page.enable", {}, sessionId);
    await cdp.send("Runtime.enable", {}, sessionId);
    await cdp.send("Browser.setDownloadBehavior", {
      behavior: "allow",
      downloadPath: downloadsDir,
      eventsEnabled: true,
    });

    // --- Load the real UI --------------------------------------------------
    stage = "navigating to UI";
    await cdp.send("Page.navigate", { url: server.url }, sessionId);

    stage = "waiting for UI load";
    await pollUntil(
      async () => {
        const info = await evaluate(`(() => {
          const badge = document.getElementById('revision-badge');
          const status = document.getElementById('status-text');
          return {
            badge: badge ? (badge.textContent || '').trim() : '',
            status: status ? (status.textContent || '').trim() : '',
          };
        })()`);
        return info.badge.startsWith("rev:") && info.status === "Connected";
      },
      { timeoutMs: 20000, intervalMs: 100, label: "UI revision badge + Connected status" },
    );

    const canvasInfo = await pollUntil(
      async () => {
        const info = await evaluate(`(() => {
          const canvas = document.querySelector('canvas');
          if (!canvas) return { exists: false };
          const rect = canvas.getBoundingClientRect();
          return {
            exists: true,
            width: canvas.width,
            height: canvas.height,
            clientWidth: rect.width,
            clientHeight: rect.height,
          };
        })()`);
        return info.exists && info.width > 0 && info.height > 0 ? info : null;
      },
      { timeoutMs: 10000, intervalMs: 100, label: "canvas with non-zero size" },
    );
    const bannerAtLoad = await visibleErrorBanner();
    if (bannerAtLoad !== null && bannerAtLoad.isError) {
      fail(`Error banner visible after load: ${bannerAtLoad.text}`);
    }
    log(
      `PASS: UI loaded (rev badge, Connected, canvas ${canvasInfo.width}x${canvasInfo.height}, no error banner)`,
    );

    // --- Playback DOM identity ---------------------------------------------
    stage = "playback DOM identity check";
    const playState = await evaluate(`(() => {
      const playBtn = document.getElementById('play-pause-btn');
      const initialCounter = (document.getElementById('frame-counter')?.textContent || '').trim();
      window.__rows = [...document.querySelectorAll('.tl-row')];
      return {
        rows: window.__rows.length,
        initialCounter,
        playDisabled: !!playBtn && playBtn.disabled,
      };
    })()`);
    if (playState.rows <= 0) fail("No .tl-row elements rendered before playback.");
    if (playState.playDisabled) fail("#play-pause-btn is disabled after UI load.");

    await clickById("play-pause-btn");
    await pollUntil(
      async () => {
        const counter = await readFrameCounterText();
        return counter !== playState.initialCounter;
      },
      { timeoutMs: 5000, intervalMs: 50, label: "frame counter to change during playback" },
    );
    await clickById("play-pause-btn"); // pause

    const playbackIdentity = await evaluate(`(() => {
      const rows = window.__rows || [];
      return {
        rows: rows.length,
        disconnected: rows.filter((r) => !r.isConnected).length,
      };
    })()`);
    if (playbackIdentity.rows <= 0) fail("Stored playback .tl-row list was empty.");
    if (playbackIdentity.disconnected !== 0) {
      fail(
        `Timeline DOM was rebuilt during playback: ${playbackIdentity.disconnected}/${playbackIdentity.rows} rows disconnected.`,
      );
    }
    log(
      `PASS: playback DOM identity preserved (${playbackIdentity.rows} rows, frame counter changed)`,
    );

    // --- Scrub DOM identity ------------------------------------------------
    stage = "scrub DOM identity check";
    const scrubSetup = await evaluate(`(() => {
      window.__rows2 = [...document.querySelectorAll('.tl-row')];
      window.__kf = document.querySelector('.tl-kf');
      return {
        rows: window.__rows2.length,
        hasKf: !!window.__kf,
        kfTitle: window.__kf ? window.__kf.title : null,
      };
    })()`);
    if (scrubSetup.rows <= 0) fail("No .tl-row elements available before scrub check.");
    if (!scrubSetup.hasKf) fail("No .tl-kf keyframe element available before scrub check.");

    for (const frame of [5, 15, 25]) {
      const counter = await evaluate(`(() => {
        const slider = document.getElementById('frame-slider');
        if (!slider) throw new Error('Missing #frame-slider');
        slider.value = ${JSON.stringify(String(frame))};
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        return (document.getElementById('frame-counter')?.textContent || '').trim();
      })()`);
      const identity = await evaluate(`(() => {
        const rows = window.__rows2 || [];
        return {
          disconnected: rows.filter((r) => !r.isConnected).length,
          kfConnected: !!(window.__kf && window.__kf.isConnected),
        };
      })()`);
      if (identity.disconnected !== 0 || !identity.kfConnected) {
        fail(
          `Timeline DOM rebuilt on scrub to frame ${frame}: ` +
            `${identity.disconnected}/${scrubSetup.rows} rows disconnected, kfConnected=${identity.kfConnected} (counter="${counter}").`,
        );
      }
    }
    log(
      `PASS: scrub DOM identity preserved across frames 5/15/25 (${scrubSetup.rows} rows + .tl-kf connected)`,
    );

    // --- Real timeline keyframe drag ---------------------------------------
    stage = "timeline keyframe drag";
    const dragTarget = await evaluate(`(() => {
      const kfs = [...document.querySelectorAll('.tl-kf')];
      const el = kfs.find((e) => (e.title || '').startsWith('steve.root.pos @ frame ${ORIGINAL_KF_FRAME}'));
      if (!el) return { found: false, titles: kfs.map((e) => e.title) };
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const rect = el.getBoundingClientRect();
      const lane = el.parentElement ? el.parentElement.getBoundingClientRect() : null;
      return {
        found: true,
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
        lane: lane ? { left: lane.left, width: lane.width, top: lane.top, height: lane.height } : null,
      };
    })()`);
    if (!dragTarget.found) {
      fail(
        `Could not find .tl-kf titled "steve.root.pos @ frame ${ORIGINAL_KF_FRAME}"; available titles: ${JSON.stringify(dragTarget.titles)}`,
      );
    }
    if (!dragTarget.lane || dragTarget.lane.width <= 0) {
      fail("Could not read parent lane geometry for keyframe drag.");
    }

    const startX = dragTarget.x;
    const startY = dragTarget.y;
    const dropX = dragTarget.lane.left + dragTarget.lane.width * 0.7;
    const dropY = dragTarget.lane.top + dragTarget.lane.height / 2;

    const sendMouse = (type, x, y, extra) =>
      cdp.send(
        "Input.dispatchMouseEvent",
        {
          type,
          x,
          y,
          button: "left",
          clickCount: 1,
          ...extra,
        },
        sessionId,
      );

    await sendMouse("mouseMoved", startX, startY, { button: "none", buttons: 0 });
    await sendMouse("mousePressed", startX, startY, { buttons: 1 });
    for (const t of [0.25, 0.5]) {
      await sendMouse("mouseMoved", startX + (dropX - startX) * t, startY + (dropY - startY) * t, {
        buttons: 1,
      });
      await sleep(25);
    }
    await sendMouse("mouseMoved", dropX, dropY, { buttons: 1 });
    await sleep(25);
    await sendMouse("mouseReleased", dropX, dropY, { buttons: 0 });

    const movedFrames = await pollUntil(
      async () => {
        const response = await fetch(`${server.url}/api/scene`);
        if (!response.ok) fail(`GET /api/scene returned ${response.status}`);
        const body = await response.json();
        const tracks = Array.isArray(body.scene?.tracks) ? body.scene.tracks : [];
        const track = tracks.find((t) => t.targetPath === "steve.root.pos");
        if (!track) return null;
        const frames = (track.keyframes ?? []).map((kf) => kf.frame);
        const moved = frames.filter((f) => Math.round(f) !== ORIGINAL_KF_FRAME);
        return moved.length > 0 ? { frames, moved } : null;
      },
      { timeoutMs: 5000, intervalMs: 100, label: "steve.root.pos keyframe move via /api/scene" },
    );
    const movedFrame = movedFrames.moved[0];
    if (!(movedFrame > ORIGINAL_KF_FRAME && movedFrame <= TEST_DURATION_FRAMES)) {
      fail(
        `Dragged keyframe landed at frame ${movedFrame}; expected > ${ORIGINAL_KF_FRAME} and <= ${TEST_DURATION_FRAMES} (frames=${JSON.stringify(movedFrames.frames)}).`,
      );
    }
    log(
      `PASS: real timeline drag moved steve.root.pos keyframe ${ORIGINAL_KF_FRAME} -> ${movedFrame}`,
    );

    // --- Cancel WebM export ------------------------------------------------
    stage = "cancel WebM export";
    const beforeCancelFiles = findWebmFiles(downloadsDir);
    if (beforeCancelFiles.length > 0) {
      fail(`Unexpected .webm file(s) before export: ${beforeCancelFiles.map((f) => f.name).join(", ")}`);
    }
    await clickById("export-video-btn");
    await pollUntil(
      async () => {
        const text = await readButtonText();
        return typeof text === "string" && text.includes("Cancel Export");
      },
      { timeoutMs: 2000, intervalMs: 20, label: "export button to show Cancel Export" },
    );
    await clickById("export-video-btn");
    await pollUntil(
      async () => (await readButtonText()) === "Export WebM",
      { timeoutMs: 10000, intervalMs: 50, label: "export button to return to Export WebM after cancel" },
    );
    await sleep(300);
    const afterCancelFiles = findWebmFiles(downloadsDir);
    if (afterCancelFiles.length > 0) {
      fail(
        `Cancelled export still produced file(s): ${afterCancelFiles.map((f) => `${f.name} (${f.size} bytes)`).join(", ")}`,
      );
    }
    const afterCancelBanner = await visibleErrorBanner();
    if (afterCancelBanner !== null && afterCancelBanner.isError) {
      fail(`Error banner visible after cancelling export: ${afterCancelBanner.text}`);
    }
    log("PASS: WebM export cancelled with no downloaded file");

    // --- Real WebM export --------------------------------------------------
    stage = "real WebM export";
    const frameBeforeExport = await readFrameCounterText();
    await clickById("export-video-btn");

    const exportStart = Date.now();
    let idleSince = null;
    let exported = null;
    for (;;) {
      const files = findWebmFiles(downloadsDir).filter((f) => f.size > 0);
      const buttonText = await readButtonText();
      const idle = buttonText === "Export WebM";
      if (files.length > 0 && idle) {
        exported = files[files.length - 1];
        break;
      }
      if (idle) {
        if (idleSince === null) idleSince = Date.now();
        if (Date.now() - idleSince > 3000) {
          const banner = await visibleErrorBanner();
          fail(
            `Export button returned to idle without producing a .webm file.` +
              (banner ? ` Banner: ${banner.text}` : ""),
          );
        }
      } else {
        idleSince = null;
      }
      if (Date.now() - exportStart > 90000) {
        const banner = await visibleErrorBanner();
        fail(
          `Timed out after 90s waiting for WebM export (button="${buttonText}", files=${JSON.stringify(
            listDownloadFiles(downloadsDir),
          )}).` + (banner ? ` Banner: ${banner.text}` : ""),
        );
      }
      await sleep(150);
    }

    // Wait for download file size to settle (browser may still be flushing).
    let lastSize = exported.size;
    for (let i = 0; i < 20; i += 1) {
      await sleep(100);
      const current = findWebmFiles(downloadsDir).find((f) => f.name === exported.name);
      if (current === undefined) break;
      if (current.size === lastSize && current.size > 0) break;
      lastSize = current.size;
    }
    const finalFile = findWebmFiles(downloadsDir).find((f) => f.name === exported.name) ?? exported;
    if (!(finalFile.size > 0)) fail(`Exported WebM file is empty: ${finalFile.path}`);

    const frameAfterExport = await readFrameCounterText();
    if (frameAfterExport !== frameBeforeExport) {
      fail(
        `Frame counter was not restored after export: before="${frameBeforeExport}", after="${frameAfterExport}".`,
      );
    }
    const afterExportBanner = await visibleErrorBanner();
    if (afterExportBanner !== null && afterExportBanner.isError) {
      fail(`Error banner visible after export: ${afterExportBanner.text}`);
    }

    const magic = await readFirstBytes(finalFile.path, 4);
    const expectedMagic = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);
    if (magic.length < 4 || !magic.subarray(0, 4).equals(expectedMagic)) {
      fail(
        `Exported file does not start with EBML magic 1A 45 DF A3 (got ${magic.toString("hex")}).`,
      );
    }
    log(
      `PASS: WebM exported (${finalFile.name}, ${finalFile.size} bytes, EBML magic ok, frame counter restored)`,
    );

    verifyWebmWithFfprobe(finalFile.path);
    verifyWebmWithFfmpeg(finalFile.path);

    stage = "complete";
    log("PASS: browser smoke test completed successfully.");
  } catch (err) {
    process.stderr.write(
      `FAIL [${stage}]: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`,
    );
    try {
      if (cdp !== null && sessionId !== null) {
        const snapshot = await evaluate(`(() => {
          const badge = document.getElementById('revision-badge');
          const status = document.getElementById('status-text');
          const banner = document.getElementById('status-banner');
          const counter = document.getElementById('frame-counter');
          const exportBtn = document.getElementById('export-video-btn');
          const canvas = document.querySelector('canvas');
          return {
            badge: badge ? (badge.textContent || '').trim() : null,
            status: status ? (status.textContent || '').trim() : null,
            bannerHidden: banner ? banner.hidden : null,
            bannerError: banner ? banner.classList.contains('status-banner--error') : null,
            bannerText: banner ? (banner.textContent || '').replace(/\\s+/g, ' ').trim() : null,
            frameCounter: counter ? (counter.textContent || '').trim() : null,
            exportButton: exportBtn ? (exportBtn.textContent || '').trim() : null,
            canvas: canvas ? { width: canvas.width, height: canvas.height } : null,
            rows: document.querySelectorAll('.tl-row').length,
            keyframes: [...document.querySelectorAll('.tl-kf')].map((e) => e.title),
          };
        })()`);
        process.stderr.write(`Page snapshot: ${JSON.stringify(snapshot)}\n`);
      }
    } catch {
      // ignore snapshot errors
    }
    if (cdp !== null) {
      if (cdp.exceptionMessages.length > 0) {
        process.stderr.write(
          `Page exceptions:\n${cdp.exceptionMessages.slice(-10).map((m) => `  ${sanitizeForConsole(m, 300)}`).join("\n")}\n`,
        );
      }
      if (cdp.consoleMessages.length > 0) {
        process.stderr.write(
          `Page console (last 15):\n${cdp.consoleMessages.slice(-15).map((m) => `  ${sanitizeForConsole(m, 300)}`).join("\n")}\n`,
        );
      }
    }
    if (chromeStderr.trim().length > 0) {
      const tail = chromeStderr.trim().split(/\r?\n/).slice(-15).join("\n");
      process.stderr.write(`Chrome stderr (tail):\n${tail}\n`);
    }
    process.exitCode = 1;
  } finally {
    if (cdp !== null) cdp.close();
    await stopChrome(chrome);
    if (server !== null) {
      try {
        await Promise.race([server.close(), sleep(3000)]);
      } catch {
        // ignore close errors
      }
    }
    try {
      rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // Temp dir cleanup is best-effort.
    }
  }
}

await main();

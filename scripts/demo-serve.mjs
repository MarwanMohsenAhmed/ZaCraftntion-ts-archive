import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { buildVillageScene } from "./generate-samples.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..");
const cliBin = resolve(repoRoot, "packages/cli/dist/bin.js");
const smokeMode = process.argv.includes("--smoke");

function runCli(args) {
  execFileSync(process.execPath, [cliBin, ...args], {
    cwd: repoRoot,
    stdio: smokeMode ? "pipe" : "inherit",
  });
}

function buildDemoScene(scenePath) {
  const village = buildVillageScene();
  writeFileSync(scenePath, `${JSON.stringify(village, null, 2)}\n`, "utf8");
}

async function runSmoke() {
  const require = createRequire(import.meta.url);
  const WebSocket = require("ws");

  const tempDir = await mkdtemp(join(tmpdir(), "mc-anim-demo-smoke-"));
  const scenePath = join(tempDir, "demo-serve.scene.json");
  buildDemoScene(scenePath);

  const child = spawn(process.execPath, [cliBin, "serve", scenePath, "--port", "0", "--json"], {
    cwd: repoRoot,
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    const startInfo = await new Promise((resolvePromise, rejectPromise) => {
      let stdoutBuf = "";
      let stderrBuf = "";
      const timer = setTimeout(() => {
        rejectPromise(new Error(`Timed out waiting for serve startup. stderr=${stderrBuf}`));
      }, 5000);

      child.stdout.on("data", (chunk) => {
        stdoutBuf += chunk.toString("utf8");
        const nl = stdoutBuf.indexOf("\n");
        if (nl >= 0) {
          clearTimeout(timer);
          try {
            resolvePromise(JSON.parse(stdoutBuf.slice(0, nl)));
          } catch (err) {
            rejectPromise(err);
          }
        }
      });

      child.stderr.on("data", (chunk) => {
        stderrBuf += chunk.toString("utf8");
      });

      child.once("exit", (code) => {
        clearTimeout(timer);
        rejectPromise(new Error(`serve exited early with code ${code}. stderr=${stderrBuf}`));
      });
    });

    const baseUrl = startInfo.url;
    const healthRes = await fetch(`${baseUrl}/api/health`);
    if (healthRes.status !== 200) throw new Error(`/api/health returned ${healthRes.status}`);
    const health = await healthRes.json();

    const sceneRes = await fetch(`${baseUrl}/api/scene`);
    if (sceneRes.status !== 200) throw new Error(`/api/scene returned ${sceneRes.status}`);
    const scenePayload = await sceneRes.json();

    const uiRes = await fetch(`${baseUrl}/`);
    if (uiRes.status !== 200) throw new Error(`/ returned ${uiRes.status}`);
    const html = await uiRes.text();
    if (!html.includes("Minecraft Animation Engine")) {
      throw new Error("Built UI index.html did not contain expected title.");
    }

    const wsUrl = baseUrl.replace("http://", "ws://") + "/ws";
    const hello = await new Promise((res, rej) => {
      const ws = new WebSocket(wsUrl);
      const t = setTimeout(() => rej(new Error("WS hello timeout")), 3000);
      ws.on("message", (data) => {
        clearTimeout(t);
        ws.close();
        res(JSON.parse(data.toString("utf8")));
      });
      ws.on("error", (err) => {
        clearTimeout(t);
        rej(err);
      });
    });

    if (hello.type !== "hello" || hello.revision !== health.revision) {
      throw new Error("WS hello message mismatch.");
    }

    const exitCode = await new Promise((res) => {
      child.once("exit", (code) => res(code));
      child.kill("SIGINT");
    });

    console.log(
      JSON.stringify(
        {
          smoke: "PASS",
          url: baseUrl,
          blocks: scenePayload.scene.world.storage.blocks.length,
          tracks: scenePayload.scene.tracks.length,
          revision: health.revision.slice(0, 12),
          wsHello: true,
          uiServed: true,
          cleanExitCode: exitCode,
        },
        null,
        2,
      ),
    );
  } finally {
    if (!child.killed) {
      child.kill("SIGTERM");
    }
    await rm(tempDir, { recursive: true, force: true });
  }
}

async function runInteractiveDemo() {
  const demoScene = resolve(repoRoot, "demo-serve.scene.json");
  buildDemoScene(demoScene);

  console.log("\n=== Phase 3 Demo Scene Created ===");
  console.log(`File: ${demoScene}\n`);
  console.log("1. Start the Live Reload server & 3D viewport in Terminal 1:");
  console.log(`   node packages/cli/dist/bin.js serve "${demoScene}"\n`);
  console.log("2. Open http://127.0.0.1:4173 in your browser, click Play, and toggle Editor/Scene camera.\n");
  console.log("3. Run these commands in Terminal 2 to watch Live Reload update the viewport instantly:");
  console.log(`   node packages/cli/dist/bin.js block set "${demoScene}" 0 0 2 minecraft:emerald_block`);
  console.log(`   node packages/cli/dist/bin.js block fill "${demoScene}" 3 0 -3 3 3 -3 minecraft:obsidian`);
  console.log(`   node packages/cli/dist/bin.js kf set "${demoScene}" steve.head.rot --frame 24 --value 0,35,0 --easing easeInOut`);
  console.log("");
}

if (smokeMode) {
  await runSmoke();
} else {
  await runInteractiveDemo();
}

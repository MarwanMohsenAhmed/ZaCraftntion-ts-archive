#!/usr/bin/env node
// scripts/demo-phase4.mjs
// End-to-end automated Phase 4 smoke & verification script exercising POST /api/ops,
// atomic keyframe move, 409 conflict rejection without disk write, camera edit,
// undo/redo inverse sequence, and CLI validate + eval parity.

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");
const CLI_BIN = path.join(ROOT_DIR, "packages", "cli", "dist", "bin.js");

function assert(condition, message) {
  if (!condition) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}

function runCli(args) {
  const res = spawnSync(process.execPath, [CLI_BIN, ...args], {
    cwd: ROOT_DIR,
    encoding: "utf8",
  });
  if (res.status !== 0) {
    throw new Error(
      `CLI failed (mc-anim ${args.join(" ")}): exit=${res.status}\nstdout=${res.stdout}\nstderr=${res.stderr}`,
    );
  }
  return res.stdout.trim();
}

function startServe(scenePath) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [CLI_BIN, "serve", scenePath, "--port", "0", "--host", "127.0.0.1", "--json"],
      {
        cwd: ROOT_DIR,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    let stdoutBuf = "";
    let stderrBuf = "";
    let settled = false;

    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill("SIGTERM");
        reject(new Error(`Timed out waiting for serve startup. stderr=${stderrBuf}`));
      }
    }, 10000);

    child.stdout.on("data", (chunk) => {
      stdoutBuf += chunk.toString("utf8");
      const newlineIdx = stdoutBuf.indexOf("\n");
      if (newlineIdx !== -1 && !settled) {
        const firstLine = stdoutBuf.slice(0, newlineIdx).trim();
        try {
          const info = JSON.parse(firstLine);
          if (info && typeof info.url === "string") {
            settled = true;
            clearTimeout(timeout);
            resolve({ child, url: info.url, revision: info.revision });
          }
        } catch {
          // Wait for valid JSON line
        }
      }
    });

    child.stderr.on("data", (chunk) => {
      stderrBuf += chunk.toString("utf8");
    });

    child.on("exit", (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        reject(new Error(`serve exited early with code ${code}. stderr=${stderrBuf}`));
      }
    });
  });
}

async function stopServe(child) {
  if (child.exitCode !== null) return;
  await new Promise((resolve) => {
    child.once("exit", () => resolve());
    child.kill("SIGINT");
    setTimeout(() => {
      if (child.exitCode === null) child.kill("SIGTERM");
      resolve();
    }, 3000);
  });
}

async function postOp(baseUrl, baseRevision, op) {
  const res = await fetch(`${baseUrl}/api/ops`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ baseRevision, op }),
  });
  const body = await res.json();
  return { status: res.status, body };
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mc-anim-phase4-demo-"));
  const scenePath = path.join(tmpDir, "phase4-scene.json");
  let serveChild = null;

  try {
    console.log("=== Phase 4 Interactive GUI API Smoke Demo ===");

    // 1. Initialize scene via CLI
    runCli(["scene", "init", scenePath, "--fps", "30", "--duration-frames", "90"]);
    console.log("[1/9] Initialized scene via CLI");

    // 2. Start serve on ephemeral port
    const started = await startServe(scenePath);
    serveChild = started.child;
    const baseUrl = started.url;
    let rev = started.revision;
    console.log(`[2/9] Started mc-anim serve at ${baseUrl} (rev=${rev.slice(0, 12)})`);

    // 3. Place permanent block + temporary block, then remove temporary block
    let r = await postOp(baseUrl, rev, {
      type: "block.set",
      pos: [0, -1, 0],
      blockId: "minecraft:grass_block",
    });
    assert(r.status === 200 && r.body.ok, "Place grass_block should succeed");
    rev = r.body.revision;

    r = await postOp(baseUrl, rev, {
      type: "block.set",
      pos: [1, 0, 0],
      blockId: "minecraft:glowstone",
    });
    assert(r.status === 200 && r.body.ok, "Place temp glowstone should succeed");
    rev = r.body.revision;

    r = await postOp(baseUrl, rev, {
      type: "block.remove",
      pos: [1, 0, 0],
    });
    assert(r.status === 200 && r.body.ok, "Remove temp glowstone should succeed");
    rev = r.body.revision;
    console.log("[3/9] Placed grass_block and placed/removed temp glowstone");

    // 4. Set keyframe on steve.head.rot at frame 10 and move it atomically to frame 20
    r = await postOp(baseUrl, rev, {
      type: "kf.set",
      targetPath: "steve.head.rot",
      frame: 10,
      value: [0, 45, 0],
      easing: "easeInOut",
    });
    assert(r.status === 200 && r.body.ok, "Set head keyframe at frame 10 should succeed");
    rev = r.body.revision;

    const moveOp = {
      type: "batch",
      ops: [
        { type: "kf.remove", targetPath: "steve.head.rot", frame: 10 },
        {
          type: "kf.set",
          targetPath: "steve.head.rot",
          frame: 20,
          value: [0, 45, 0],
          easing: "easeInOut",
        },
      ],
    };
    r = await postOp(baseUrl, rev, moveOp);
    assert(r.status === 200 && r.body.ok, "Atomic move keyframe 10->20 should succeed");
    rev = r.body.revision;
    console.log("[4/9] Created keyframe at f10 and moved atomically to f20");

    // 5. Verify 409 Conflict with stale baseRevision does not write to disk
    const rawBeforeConflict = fs.readFileSync(scenePath, "utf8");
    const staleRes = await postOp(baseUrl, "stale_revision_token", {
      type: "block.set",
      pos: [9, 9, 9],
      blockId: "minecraft:obsidian",
    });
    assert(staleRes.status === 409, `Expected 409 on stale revision, got ${staleRes.status}`);
    assert(staleRes.body.revision === rev, "409 payload must return latest revision");
    const rawAfterConflict = fs.readFileSync(scenePath, "utf8");
    assert(rawBeforeConflict === rawAfterConflict, "409 conflict must NOT modify scene file on disk");
    console.log("[5/9] Verified 409 conflict returns latest revision with zero disk write");

    // 6. Camera default edit
    r = await postOp(baseUrl, rev, {
      type: "camera.setDefault",
      pos: [8, 5, 10],
      target: [0, 1, 0],
      fov: 55,
    });
    assert(r.status === 200 && r.body.ok, "Camera default update should succeed");
    rev = r.body.revision;
    console.log("[6/9] Updated camera default pos/target/fov");

    // 7. Undo/Redo inverse op sequence (place emerald -> undo remove -> redo place)
    const placeEmerald = {
      type: "block.set",
      pos: [2, 0, 2],
      blockId: "minecraft:emerald_block",
    };
    const undoEmerald = {
      type: "block.remove",
      pos: [2, 0, 2],
    };
    r = await postOp(baseUrl, rev, placeEmerald);
    assert(r.status === 200 && r.body.ok, "Place emerald should succeed");
    rev = r.body.revision;

    r = await postOp(baseUrl, rev, undoEmerald);
    assert(r.status === 200 && r.body.ok, "Undo emerald should succeed");
    rev = r.body.revision;
    assert(r.body.scene.world.storage.blocks.length === 1, "After undo only grass_block should remain");

    r = await postOp(baseUrl, rev, placeEmerald);
    assert(r.status === 200 && r.body.ok, "Redo emerald should succeed");
    rev = r.body.revision;
    assert(r.body.scene.world.storage.blocks.length === 2, "After redo 2 blocks should exist");
    console.log("[7/9] Verified undo/redo inverse op sequence via POST /api/ops");

    // 8. Verify static UI HTML is served from same origin
    const uiRes = await fetch(`${baseUrl}/`);
    assert(uiRes.status === 200, `Expected 200 for UI root, got ${uiRes.status}`);
    const html = await uiRes.text();
    assert(html.includes("tool-place-btn") && html.includes("undo-btn"), "Served UI must include Phase 4 editor controls");
    console.log("[8/9] Verified built Phase 4 UI served cleanly from same origin");

    // 9. Validate and evaluate final scene via CLI
    runCli(["validate", scenePath]);
    const evalJson = runCli(["eval", scenePath, "--frame", "20", "--json"]);
    const evalOut = JSON.parse(evalJson);
    assert(
      evalOut.evaluated.rig.head.localRotationDeg[1] === 45,
      `Expected head yaw 45 at frame 20, got ${JSON.stringify(evalOut.evaluated.rig.head.localRotationDeg)}`,
    );
    assert(evalOut.evaluated.camera.fov === 55, `Expected camera fov 55, got ${evalOut.evaluated.camera.fov}`);
    console.log("[9/9] CLI validate + eval --frame 20 parity verified!");
    console.log("PASS: Phase 4 interactive GUI smoke demo completed cleanly.");
  } finally {
    if (serveChild) {
      await stopServe(serveChild);
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});

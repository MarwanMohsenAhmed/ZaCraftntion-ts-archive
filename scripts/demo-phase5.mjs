#!/usr/bin/env node
// scripts/demo-phase5.mjs
// Phase 5 Hardening & Schema v1 Freeze summary verification script:
// 1. Golden v1 fixture CLI validate + eval determinism parity
// 2. CLI -> serve/GUI API -> CLI round trip + 409 conflict rejection
// 3. 50 consecutive external Live Reload writes + latency measurement
// 4. 2,000-block instancing data logic build & picking verification

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyOp,
  createDefaultScene,
  evaluateScene,
  validateScene,
} from "../packages/core/dist/index.js";
import {
  buildBlockInstanceData,
  resolveBlockInstanceHit,
} from "../packages/renderer-three/dist/index.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");
const CLI_BIN = path.join(ROOT_DIR, "packages", "cli", "dist", "bin.js");
const GOLDEN_PATH = path.join(ROOT_DIR, "fixtures", "golden-v1.scene.json");

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

function sha256(str) {
  return createHash("sha256").update(str, "utf8").digest("hex");
}

function runCli(args) {
  const res = spawnSync(process.execPath, [CLI_BIN, ...args], {
    cwd: ROOT_DIR,
    encoding: "utf8",
  });
  if (res.status !== 0) {
    throw new Error(
      `CLI failed (mc-anim ${args.join(" ")}): exit=${res.status}\nstderr=${res.stderr}`,
    );
  }
  return res.stdout.trim();
}

function startServe(scenePath) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [CLI_BIN, "serve", scenePath, "--port", "0", "--host", "127.0.0.1", "--json"],
      { cwd: ROOT_DIR, stdio: ["ignore", "pipe", "pipe"] },
    );
    let out = "";
    let err = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill("SIGTERM");
        reject(new Error(`Timed out waiting for serve. stderr=${err}`));
      }
    }, 10000);
    child.stdout.on("data", (chunk) => {
      out += chunk.toString("utf8");
      const nl = out.indexOf("\n");
      if (nl !== -1 && !settled) {
        try {
          const info = JSON.parse(out.slice(0, nl).trim());
          if (info && typeof info.url === "string") {
            settled = true;
            clearTimeout(timer);
            resolve({ child, url: info.url, revision: info.revision });
          }
        } catch {
          // wait
        }
      }
    });
    child.stderr.on("data", (c) => (err += c.toString("utf8")));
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
  return { status: res.status, body: await res.json() };
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mc-anim-phase5-demo-"));
  const scenePath = path.join(tmpDir, "phase5-roundtrip.json");
  let serveChild = null;

  try {
    console.log("=== Phase 5 Hardening & Schema v1 Freeze Demo ===");

    // 1. Golden v1 fixture verification
    const goldenScene = JSON.parse(fs.readFileSync(GOLDEN_PATH, "utf8"));
    assert(validateScene(goldenScene).valid, "Golden fixture must validate cleanly");
    runCli(["validate", GOLDEN_PATH, "--json"]);
    const evalA = runCli(["eval", GOLDEN_PATH, "--frame", "24", "--json"]);
    const evalB = runCli(["eval", GOLDEN_PATH, "--frame", "24", "--json"]);
    assert(evalA === evalB, "Golden fixture eval output must be byte-deterministic");
    const parsedEval = JSON.parse(evalA);
    assert(
      JSON.stringify(parsedEval.evaluated) === JSON.stringify(evaluateScene(goldenScene, 24)),
      "CLI eval must match core.evaluateScene verbatim on golden fixture",
    );
    console.log(`[1/4] Golden v1 fixture verified (frame 24 sha256=${sha256(evalA).slice(0, 12)})`);

    // 2. CLI -> serve/GUI API -> CLI round trip
    runCli(["scene", "init", scenePath, "--fps", "30", "--duration-frames", "90"]);
    runCli(["block", "set", scenePath, "0", "-1", "0", "minecraft:grass_block"]);
    runCli(["kf", "set", scenePath, "steve.head.rot", "--frame", "0", "--value", "0,0,0", "--easing", "easeInOut"]);

    const started = await startServe(scenePath);
    serveChild = started.child;
    let rev = started.revision;

    let r = await postOp(started.url, rev, {
      type: "block.set",
      pos: [1, 0, 0],
      blockId: "minecraft:emerald_block",
    });
    assert(r.status === 200 && r.body.ok, "GUI place block failed");
    rev = r.body.revision;

    r = await postOp(started.url, rev, {
      type: "kf.set",
      targetPath: "steve.head.rot",
      frame: 30,
      value: [0, 60, 0],
      easing: "linear",
    });
    assert(r.status === 200 && r.body.ok, "GUI kf.set failed");
    rev = r.body.revision;

    // 409 conflict rejection
    const stale = await postOp(started.url, "stale_rev_token", {
      type: "block.remove",
      pos: [1, 0, 0],
    });
    assert(stale.status === 409, "Expected 409 on stale revision");

    await stopServe(serveChild);
    serveChild = null;

    runCli(["validate", scenePath, "--json"]);
    const rtEval = JSON.parse(runCli(["eval", scenePath, "--frame", "15", "--json"]));
    const diskScene = JSON.parse(fs.readFileSync(scenePath, "utf8"));
    assert(
      JSON.stringify(rtEval.evaluated) === JSON.stringify(evaluateScene(diskScene, 15)),
      "Round-trip CLI eval must match core.evaluateScene verbatim",
    );
    console.log("[2/4] CLI -> serve/GUI API -> CLI round trip + 409 check verified");

    // 3. 50 consecutive external writes while serve is running
    const started2 = await startServe(scenePath);
    serveChild = started2.child;
    let currentScene = diskScene;
    for (let i = 0; i < 50; i += 1) {
      const res = applyOp(currentScene, {
        type: "block.set",
        pos: [i, 1, 0],
        blockId: i % 2 === 0 ? "minecraft:stone" : "minecraft:oak_planks",
      });
      assert(res.ok, "applyOp failed in 50-write loop");
      currentScene = res.scene;
      const tmpFile = `${scenePath}.tmp.${i}`;
      fs.writeFileSync(tmpFile, JSON.stringify(currentScene, null, 2) + "\n", "utf8");
      fs.renameSync(tmpFile, scenePath);
    }
    const lastWriteMs = performance.now();
    const expectedRev = sha256(fs.readFileSync(scenePath, "utf8"));
    let converged = false;
    let convergeMs = 0;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const apiRes = await fetch(`${started2.url}/api/scene`);
      const body = await apiRes.json();
      if (body.revision === expectedRev) {
        converged = true;
        convergeMs = Math.round(performance.now() - lastWriteMs);
        break;
      }
      await new Promise((res) => setTimeout(res, 25));
    }
    assert(converged, "serve did not converge to final revision after 50 external writes");
    await stopServe(serveChild);
    serveChild = null;
    console.log(`[3/4] 50 consecutive external writes converged cleanly (final latency ~${convergeMs}ms)`);

    // 4. 2,000-block instancing & picking logic check (test-environment CPU timing only)
    const fillRes = applyOp(createDefaultScene(), {
      type: "block.fill",
      from: [-10, -5, -10],
      to: [9, -1, 9],
      blockId: "minecraft:stone_bricks",
    });
    assert(fillRes.ok, "2,000-block fill failed");
    const t0 = performance.now();
    const instData = buildBlockInstanceData(fillRes.scene);
    const buildMs = performance.now() - t0;
    assert(instData.count === 2000, `Expected 2000 instances, got ${instData.count}`);
    for (const idx of [0, 1000, 1999]) {
      const hit = resolveBlockInstanceHit(instData.entries, idx, [0, 1, 0]);
      assert(hit !== null && hit.blockId === "minecraft:stone_bricks", `Picking failed at index ${idx}`);
    }
    console.log(`[4/4] 2,000-block instancing + picking logic verified (CPU build ${buildMs.toFixed(2)}ms; not GPU FPS)`);

    console.log("PASS: Phase 5 hardening & schema freeze demo completed cleanly.");
  } finally {
    if (serveChild) await stopServe(serveChild);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});

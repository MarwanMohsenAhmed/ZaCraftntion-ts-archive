import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const BIN_PATH = resolve(THIS_DIR, "../packages/cli/dist/bin.js");

function sha256Hex(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function runMcAnim(args, cwd) {
  const proc = spawnSync(process.execPath, [BIN_PATH, ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });

  if (proc.error) {
    throw proc.error;
  }

  if (proc.status !== 0) {
    const details = (proc.stderr || proc.stdout || "").trim();
    throw new Error(
      `mc-anim command failed (exit ${proc.status}): ${args.join(" ")}\n${details}`
    );
  }

  return proc.stdout ?? "";
}

function main() {
  if (!existsSync(BIN_PATH)) {
    console.error(
      `Built CLI binary not found at ${BIN_PATH}.\nRun "npm run build" before running this demo.`
    );
    process.exit(1);
  }

  const workDir = mkdtempSync(join(tmpdir(), "mc-anim-demo-"));
  const scenePath = join(workDir, "demo-scene.json");

  try {
    console.log(`[demo] Temporary workspace: ${workDir}`);

    console.log("[demo] 1. Initializing scene (30 fps, 90 frames)...");
    runMcAnim(
      ["scene", "init", scenePath, "--fps", "30", "--duration-frames", "90", "--json"],
      workDir
    );

    console.log("[demo] 2. Building block floor (-4..4, y=-1, -4..4) and accent blocks...");
    const fillOut = JSON.parse(
      runMcAnim(
        ["block", "fill", scenePath, "-4", "-1", "-4", "4", "-1", "4", "minecraft:grass_block", "--json"],
        workDir
      )
    );
    runMcAnim(["block", "set", scenePath, "-2", "0", "-2", "minecraft:oak_log", "--json"], workDir);
    runMcAnim(["block", "set", scenePath, "2", "0", "-2", "minecraft:oak_log", "--json"], workDir);
    const lastBlockOut = JSON.parse(
      runMcAnim(["block", "set", scenePath, "0", "0", "-3", "minecraft:glowstone", "--json"], workDir)
    );
    console.log(`[demo]    Floor blocks=${fillOut.blockCount}, total blocks after accents=${lastBlockOut.blockCount}`);

    console.log("[demo] 3. Keyframing Steve root position and rightArm rotation (degrees)...");
    const steveKeyframes = [
      ["kf", "set", scenePath, "steve.root.pos", "--frame", "0", "--value", "-2,0,1", "--easing", "easeInOut", "--json"],
      ["kf", "set", scenePath, "steve.root.pos", "--frame", "45", "--value", "2,0,0", "--easing", "easeInOut", "--json"],
      ["kf", "set", scenePath, "steve.root.pos", "--frame", "90", "--value", "0,0,-1", "--easing", "linear", "--json"],
      ["kf", "set", scenePath, "steve.rightArm.rot", "--frame", "0", "--value", "0,0,0", "--easing", "easeInOut", "--json"],
      ["kf", "set", scenePath, "steve.rightArm.rot", "--frame", "30", "--value", "90,0,0", "--easing", "easeInOut", "--json"],
      ["kf", "set", scenePath, "steve.rightArm.rot", "--frame", "60", "--value", "-45,0,0", "--easing", "linear", "--json"],
    ];
    for (const cmd of steveKeyframes) {
      runMcAnim(cmd, workDir);
    }

    console.log("[demo] 4. Setting default camera and camera position + target keyframes...");
    runMcAnim(
      ["camera", "set", scenePath, "--pos", "7,4,8", "--target", "0,1.2,0", "--fov", "55", "--json"],
      workDir
    );
    const cameraKeyframes = [
      ["kf", "set", scenePath, "camera.pos", "--frame", "0", "--value", "7,4,8", "--easing", "easeInOut", "--json"],
      ["kf", "set", scenePath, "camera.pos", "--frame", "90", "--value", "-6,3.5,7", "--easing", "linear", "--json"],
      ["kf", "set", scenePath, "camera.target", "--frame", "0", "--value", "-2,1.2,1", "--easing", "easeInOut", "--json"],
      ["kf", "set", scenePath, "camera.target", "--frame", "90", "--value", "0,1.2,-1", "--easing", "linear", "--json"],
    ];
    for (const cmd of cameraKeyframes) {
      runMcAnim(cmd, workDir);
    }

    console.log("[demo] 5. Validating scene...");
    const validation = JSON.parse(runMcAnim(["validate", scenePath, "--json"], workDir));
    console.log(`[demo]    validate: valid=${validation.valid}, issues=${validation.issues.length}`);

    const sampleFrames = [0, 30, 45.5, 90];
    console.log(`[demo] 6. Evaluating frames [${sampleFrames.join(", ")}]...`);
    for (const frame of sampleFrames) {
      const out = runMcAnim(["eval", scenePath, "--frame", String(frame), "--json"], workDir);
      const parsed = JSON.parse(out);
      const rootPos = parsed.evaluated.rig.root.pivotWorldPosition.map((n) => Number(n.toFixed(4)));
      const armMesh = parsed.evaluated.rig.rightArm.meshWorldPosition.map((n) => Number(n.toFixed(4)));
      const camPos = parsed.evaluated.camera.pos.map((n) => Number(n.toFixed(4)));
      console.log(
        `[demo]    frame=${frame} (t=${parsed.evaluated.timeSeconds.toFixed(3)}s) root=${JSON.stringify(rootPos)} rightArmMesh=${JSON.stringify(armMesh)} camPos=${JSON.stringify(camPos)}`
      );
    }

    const checkFrame = "45.5";
    console.log(`[demo] 7. Determinism check at frame ${checkFrame}...`);
    const evalA = runMcAnim(["eval", scenePath, "--frame", checkFrame, "--json"], workDir);
    const evalB = runMcAnim(["eval", scenePath, "--frame", checkFrame, "--json"], workDir);
    const hashA = sha256Hex(evalA);
    const hashB = sha256Hex(evalB);

    if (evalA !== evalB || hashA !== hashB) {
      throw new Error(`Determinism check FAILED: hashA=${hashA}, hashB=${hashB}`);
    }

    console.log(`[demo]    Determinism PASSED (exact stdout match, sha256=${hashA})`);
    console.log("[demo] Done.");
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

main();

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Scene } from "@minecraft-animation-engine/core";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const BIN_PATH = resolve(THIS_DIR, "../dist/bin.js");

interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function runCli(args: string[], cwd: string): CliResult {
  const proc = spawnSync(process.execPath, [BIN_PATH, ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });

  if (proc.error) {
    throw proc.error;
  }

  return {
    status: proc.status,
    stdout: proc.stdout ?? "",
    stderr: proc.stderr ?? "",
  };
}

function parseJsonStdout<T = Record<string, unknown>>(res: CliResult): T {
  expect(res.stdout.trim().length).toBeGreaterThan(0);
  return JSON.parse(res.stdout) as T;
}

function readSceneRaw(filePath: string): Buffer {
  return readFileSync(filePath);
}

function readSceneJson(filePath: string): Scene {
  return JSON.parse(readFileSync(filePath, "utf8")) as Scene;
}

describe("mc-anim CLI integration", () => {
  let workDir: string;

  beforeAll(() => {
    expect(
      existsSync(BIN_PATH),
      `Built CLI binary not found at ${BIN_PATH}. Build packages/cli before running integration tests.`
    ).toBe(true);
  });

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), "mc-anim-cli-test-"));
  });

  afterEach(() => {
    if (workDir && existsSync(workDir)) {
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  it("1. supports --help and --version with exit 0 and clean output", () => {
    const help = runCli(["--help"], workDir);
    expect(help.status).toBe(0);
    expect(help.stderr).toBe("");
    expect(help.stdout).toContain("scene init");
    expect(help.stdout).toContain("block fill");
    expect(help.stdout).toContain("kf set");
    expect(help.stdout).toContain("camera set");
    expect(help.stdout).toContain("apply");
    expect(help.stdout).toContain("validate");
    expect(help.stdout).toContain("eval");

    const version = runCli(["--version"], workDir);
    expect(version.status).toBe(0);
    expect(version.stdout.trim()).toBe("0.1.0");
    expect(version.stderr).toBe("");
  });

  it("2. scene init creates a valid scene, refuses overwrite without --force, and supports --force", () => {
    const scenePath = join(workDir, "scene.json");

    const init = runCli(
      ["scene", "init", scenePath, "--fps", "30", "--duration-frames", "120", "--json"],
      workDir
    );
    expect(init.status).toBe(0);
    const initJson = parseJsonStdout(init);
    expect(initJson["ok"]).toBe(true);
    expect(existsSync(scenePath)).toBe(true);

    const rawText = readFileSync(scenePath, "utf8");
    expect(rawText.endsWith("\n")).toBe(true);

    const originalBytes = readSceneRaw(scenePath);
    const parsed = readSceneJson(scenePath);
    expect(parsed.meta.fps).toBe(30);
    expect(parsed.meta.durationFrames).toBe(120);

    const refused = runCli(
      ["scene", "init", scenePath, "--fps", "60", "--duration-frames", "240"],
      workDir
    );
    expect(refused.status).not.toBe(0);
    expect(refused.stderr.trim().length).toBeGreaterThan(0);
    expect(readSceneRaw(scenePath).equals(originalBytes)).toBe(true);

    const forced = runCli(
      [
        "scene",
        "init",
        scenePath,
        "--fps",
        "60",
        "--duration-frames",
        "240",
        "--force",
        "--json",
      ],
      workDir
    );
    expect(forced.status).toBe(0);
    parseJsonStdout(forced);

    const updated = readSceneJson(scenePath);
    expect(updated.meta.fps).toBe(60);
    expect(updated.meta.durationFrames).toBe(240);
  });

  it("3. scene meta reads with no flags, updates with flags, and refuses shrinking durationFrames below an existing keyframe", () => {
    const scenePath = join(workDir, "meta-scene.json");
    expect(
      runCli(["scene", "init", scenePath, "--fps", "24", "--duration-frames", "100"], workDir).status
    ).toBe(0);

    const readRes = runCli(["scene", "meta", scenePath, "--json"], workDir);
    expect(readRes.status).toBe(0);
    const readJson = parseJsonStdout<{ meta: { fps: number; durationFrames: number } }>(readRes);
    expect(readJson.meta.fps).toBe(24);
    expect(readJson.meta.durationFrames).toBe(100);

    const updateRes = runCli(
      ["scene", "meta", scenePath, "--fps", "30", "--duration-frames", "90", "--json"],
      workDir
    );
    expect(updateRes.status).toBe(0);
    parseJsonStdout(updateRes);

    const afterUpdate = readSceneJson(scenePath);
    expect(afterUpdate.meta.fps).toBe(30);
    expect(afterUpdate.meta.durationFrames).toBe(90);

    expect(
      runCli(
        ["kf", "set", scenePath, "steve.root.pos", "--frame", "60", "--value", "1,2,3"],
        workDir
      ).status
    ).toBe(0);

    const beforeShrinkBytes = readSceneRaw(scenePath);
    const shrinkRes = runCli(["scene", "meta", scenePath, "--duration-frames", "40"], workDir);
    expect(shrinkRes.status).not.toBe(0);
    expect(shrinkRes.stderr.trim().length).toBeGreaterThan(0);
    expect(readSceneRaw(scenePath).equals(beforeShrinkBytes)).toBe(true);
  });

  it("4. block set, block remove, and block fill handle negative coords, reversed bounds, air deletion, and palette preservation", () => {
    const scenePath = join(workDir, "blocks-scene.json");
    expect(runCli(["scene", "init", scenePath], workDir).status).toBe(0);

    const setNeg = runCli(
      ["block", "set", scenePath, "-10", "-64", "5", "minecraft:obsidian", "--json"],
      workDir
    );
    expect(setNeg.status).toBe(0);
    parseJsonStdout(setNeg);

    const fillRev = runCli(
      ["block", "fill", scenePath, "1", "0", "1", "-1", "0", "-1", "minecraft:stone", "--json"],
      workDir
    );
    expect(fillRev.status).toBe(0);
    parseJsonStdout(fillRev);

    const paletteBeforeDelete = readSceneJson(scenePath).world.palette;

    const setAir = runCli(
      ["block", "set", scenePath, "0", "0", "0", "minecraft:air", "--json"],
      workDir
    );
    expect(setAir.status).toBe(0);
    parseJsonStdout(setAir);

    const rem = runCli(["block", "remove", scenePath, "-1", "0", "-1", "--json"], workDir);
    expect(rem.status).toBe(0);
    parseJsonStdout(rem);

    const scene = readSceneJson(scenePath);
    expect(scene.world.palette).toEqual(paletteBeforeDelete);
    expect(scene.world.palette[0]?.id).toBe("minecraft:air");
    expect(scene.world.storage.blocks).toHaveLength(8);
    expect(scene.world.storage.blocks.every((b) => b[3] > 0)).toBe(true);

    const validate = runCli(["validate", scenePath, "--json"], workDir);
    expect(validate.status).toBe(0);
    expect(parseJsonStdout(validate)["valid"]).toBe(true);
  });

  it("5. kf set, kf remove, and kf list support vec3/scalar tracks, negative values, out-of-order insertion, and filtering", () => {
    const scenePath = join(workDir, "kf-scene.json");
    expect(
      runCli(["scene", "init", scenePath, "--fps", "30", "--duration-frames", "120"], workDir).status
    ).toBe(0);

    const calls: string[][] = [
      ["kf", "set", scenePath, "steve.root.pos", "--frame", "30", "--value", "2,0,4", "--easing", "linear", "--json"],
      ["kf", "set", scenePath, "steve.root.pos", "--frame", "0", "--value", "-3,1.5,-2", "--easing", "easeInOut", "--json"],
      ["kf", "set", scenePath, "steve.rightArm.rot", "--frame", "20", "--value", "90,0,0", "--json"],
      ["kf", "set", scenePath, "camera.pos", "--frame", "10", "--value", "6,4,8", "--json"],
      ["kf", "set", scenePath, "camera.target", "--frame", "10", "--value", "0,1.5,0", "--json"],
      ["kf", "set", scenePath, "camera.fov", "--frame", "40", "--value", "55", "--json"],
      ["kf", "set", scenePath, "camera.fov", "--frame", "5", "--value", "45", "--json"],
    ];

    for (const args of calls) {
      const res = runCli(args, workDir);
      expect(res.status, `Failed: ${args.join(" ")}\n${res.stderr}`).toBe(0);
      parseJsonStdout(res);
    }

    const listAll = runCli(["kf", "list", scenePath, "--json"], workDir);
    expect(listAll.status).toBe(0);
    const allText = JSON.stringify(parseJsonStdout(listAll));
    expect(allText).toContain("steve.root.pos");
    expect(allText).toContain("steve.rightArm.rot");
    expect(allText).toContain("camera.pos");
    expect(allText).toContain("camera.target");
    expect(allText).toContain("camera.fov");

    const listFiltered = runCli(["kf", "list", scenePath, "camera.fov", "--json"], workDir);
    expect(listFiltered.status).toBe(0);
    const filtered = parseJsonStdout<{ tracks: Array<{ keyframes: Array<{ frame: number }> }> }>(
      listFiltered
    );
    expect(filtered.tracks).toHaveLength(1);
    expect(filtered.tracks[0]?.keyframes.map((k) => k.frame)).toEqual([5, 40]);

    const removeRes = runCli(
      ["kf", "remove", scenePath, "camera.fov", "--frame", "40", "--json"],
      workDir
    );
    expect(removeRes.status).toBe(0);
    parseJsonStdout(removeRes);

    const afterRemove = runCli(["kf", "list", scenePath, "camera.fov", "--json"], workDir);
    expect(afterRemove.status).toBe(0);
    const afterFiltered = parseJsonStdout<{ tracks: Array<{ keyframes: Array<{ frame: number }> }> }>(
      afterRemove
    );
    expect(afterFiltered.tracks[0]?.keyframes.map((k) => k.frame)).toEqual([5]);
  });

  it("6. camera set reads default camera with no flags, updates with flags, and rejects pos == target without modifying file", () => {
    const scenePath = join(workDir, "camera-scene.json");
    expect(runCli(["scene", "init", scenePath], workDir).status).toBe(0);

    const readDefault = runCli(["camera", "set", scenePath, "--json"], workDir);
    expect(readDefault.status).toBe(0);
    const camRead = parseJsonStdout<{ camera: { fov: number } }>(readDefault);
    expect(camRead.camera.fov).toBe(50);

    const updateCam = runCli(
      ["camera", "set", scenePath, "--pos", "8,5,10", "--target", "0,1.5,0", "--fov", "60", "--json"],
      workDir
    );
    expect(updateCam.status).toBe(0);
    parseJsonStdout(updateCam);

    const beforeInvalidBytes = readSceneRaw(scenePath);
    const samePosTarget = runCli(
      ["camera", "set", scenePath, "--pos", "2,2,2", "--target", "2,2,2"],
      workDir
    );
    expect(samePosTarget.status).not.toBe(0);
    expect(samePosTarget.stderr.trim().length).toBeGreaterThan(0);
    expect(readSceneRaw(scenePath).equals(beforeInvalidBytes)).toBe(true);
  });

  it("7. apply supports array and { ops } formats, is atomic on failure, and rejects nested batches", () => {
    const scenePath = join(workDir, "apply-scene.json");
    expect(
      runCli(["scene", "init", scenePath, "--fps", "30", "--duration-frames", "120"], workDir).status
    ).toBe(0);

    const arrayOpsPath = join(workDir, "ops-array.json");
    writeFileSync(
      arrayOpsPath,
      JSON.stringify([
        { type: "block.set", pos: [0, 0, 0], blockId: "minecraft:grass_block" },
        { type: "kf.set", targetPath: "steve.root.pos", frame: 0, value: [0, 1, 0], easing: "linear" },
      ]),
      "utf8"
    );
    const applyArr = runCli(["apply", scenePath, arrayOpsPath, "--json"], workDir);
    expect(applyArr.status).toBe(0);
    expect(parseJsonStdout(applyArr)["appliedCount"]).toBe(2);

    const wrappedOpsPath = join(workDir, "ops-wrapped.json");
    writeFileSync(
      wrappedOpsPath,
      JSON.stringify({
        ops: [
          { type: "block.set", pos: [1, 0, 0], blockId: "minecraft:gold_block" },
          { type: "kf.set", targetPath: "camera.fov", frame: 0, value: 55 },
        ],
      }),
      "utf8"
    );
    const applyWrapped = runCli(["apply", scenePath, wrappedOpsPath, "--json"], workDir);
    expect(applyWrapped.status).toBe(0);
    expect(parseJsonStdout(applyWrapped)["appliedCount"]).toBe(2);

    const beforeInvalidBytes = readSceneRaw(scenePath);

    const invalidOpsPath = join(workDir, "ops-invalid.json");
    writeFileSync(
      invalidOpsPath,
      JSON.stringify({
        ops: [
          { type: "block.set", pos: [2, 0, 0], blockId: "minecraft:diamond_block" },
          { type: "kf.set", targetPath: "steve.head.rot", frame: 999, value: [0, 0, 0] },
        ],
      }),
      "utf8"
    );
    const applyInvalid = runCli(["apply", scenePath, invalidOpsPath], workDir);
    expect(applyInvalid.status).not.toBe(0);
    expect(applyInvalid.stderr.trim().length).toBeGreaterThan(0);
    expect(readSceneRaw(scenePath).equals(beforeInvalidBytes)).toBe(true);

    const nestedOpsPath = join(workDir, "ops-nested.json");
    writeFileSync(
      nestedOpsPath,
      JSON.stringify({
        ops: [
          {
            type: "batch",
            ops: [{ type: "block.set", pos: [3, 0, 0], blockId: "minecraft:stone" }],
          },
        ],
      }),
      "utf8"
    );
    const applyNested = runCli(["apply", scenePath, nestedOpsPath], workDir);
    expect(applyNested.status).not.toBe(0);
    expect(applyNested.stderr.trim().length).toBeGreaterThan(0);
    expect(readSceneRaw(scenePath).equals(beforeInvalidBytes)).toBe(true);
  });

  it("8. validate passes on a valid scene and fails on corrupted schema", () => {
    const validPath = join(workDir, "valid.json");
    expect(runCli(["scene", "init", validPath], workDir).status).toBe(0);

    const pass = runCli(["validate", validPath, "--json"], workDir);
    expect(pass.status).toBe(0);
    expect(parseJsonStdout(pass)["valid"]).toBe(true);

    const corruptPath = join(workDir, "corrupt-schema.json");
    writeFileSync(
      corruptPath,
      JSON.stringify({ schemaVersion: 1, meta: { fps: -1, durationFrames: "bad" } }),
      "utf8"
    );
    const fail = runCli(["validate", corruptPath], workDir);
    expect(fail.status).not.toBe(0);
    expect(fail.stderr.trim().length).toBeGreaterThan(0);
  });

  it("9. eval evaluates integer and fractional frames deterministically with --json", () => {
    const scenePath = join(workDir, "eval-scene.json");
    expect(
      runCli(["scene", "init", scenePath, "--fps", "30", "--duration-frames", "120"], workDir).status
    ).toBe(0);
    expect(
      runCli(
        ["kf", "set", scenePath, "steve.root.pos", "--frame", "0", "--value", "0,0,0", "--easing", "linear"],
        workDir
      ).status
    ).toBe(0);
    expect(
      runCli(
        ["kf", "set", scenePath, "steve.root.pos", "--frame", "10", "--value", "10,0,0", "--easing", "linear"],
        workDir
      ).status
    ).toBe(0);

    const intFrame = runCli(["eval", scenePath, "--frame", "5", "--json"], workDir);
    expect(intFrame.status).toBe(0);
    const intParsed = parseJsonStdout<{
      evaluated: { rig: { root: { pivotWorldPosition: number[] } } };
    }>(intFrame);
    expect(intParsed.evaluated.rig.root.pivotWorldPosition[0]).toBeCloseTo(5, 6);

    const fracRun1 = runCli(["eval", scenePath, "--frame", "2.5", "--json"], workDir);
    const fracRun2 = runCli(["eval", scenePath, "--frame", "2.5", "--json"], workDir);
    expect(fracRun1.status).toBe(0);
    expect(fracRun2.status).toBe(0);
    expect(fracRun1.stdout).toBe(fracRun2.stdout);
  });

  it("10. adversarial parsing and file errors exit non-zero with helpful stderr without modifying files", () => {
    const missingPath = join(workDir, "does-not-exist.json");
    const missingRes = runCli(["validate", missingPath], workDir);
    expect(missingRes.status).not.toBe(0);
    expect(missingRes.stderr.trim().length).toBeGreaterThan(0);
    expect(existsSync(missingPath)).toBe(false);

    const badJsonPath = join(workDir, "bad.json");
    const badJsonRaw = "{ not valid json ::: ";
    writeFileSync(badJsonPath, badJsonRaw, "utf8");
    const badJsonRes = runCli(
      ["block", "set", badJsonPath, "0", "0", "0", "minecraft:stone"],
      workDir
    );
    expect(badJsonRes.status).not.toBe(0);
    expect(badJsonRes.stderr.trim().length).toBeGreaterThan(0);
    expect(readFileSync(badJsonPath, "utf8")).toBe(badJsonRaw);

    const scenePath = join(workDir, "valid-parse.json");
    expect(runCli(["scene", "init", scenePath], workDir).status).toBe(0);
    const pristineBytes = readSceneRaw(scenePath);

    const invalidCases: Array<{ label: string; args: string[] }> = [
      { label: "unknown flag", args: ["scene", "meta", scenePath, "--nope"] },
      { label: "missing required flag (--frame)", args: ["eval", scenePath] },
      { label: "non-integer block coord", args: ["block", "set", scenePath, "1.5", "0", "0", "minecraft:stone"] },
      {
        label: "invalid easing",
        args: ["kf", "set", scenePath, "steve.root.pos", "--frame", "0", "--value", "0,0,0", "--easing", "bounce"],
      },
      { label: "extra positional argument", args: ["validate", scenePath, "extra-arg"] },
    ];

    for (const tc of invalidCases) {
      const res = runCli(tc.args, workDir);
      expect(res.status, `Expected non-zero exit for ${tc.label}`).not.toBe(0);
      expect(res.stderr.trim().length, `Expected stderr for ${tc.label}`).toBeGreaterThan(0);
      expect(readSceneRaw(scenePath).equals(pristineBytes), `File mutated on ${tc.label}`).toBe(true);
    }
  });

  it("11. block set/fill --props creates distinct palette entries, echoes props, and rejects invalid props without modifying files", () => {
    const scenePath = join(workDir, "props-scene.json");
    expect(runCli(["scene", "init", scenePath], workDir).status).toBe(0);

    const setPropsX = runCli(
      ["block", "set", scenePath, "0", "0", "0", "minecraft:stone", "--props", '{"axis":"x"}', "--json"],
      workDir,
    );
    expect(setPropsX.status).toBe(0);
    const setPropsXJson = parseJsonStdout<{ props?: Record<string, string> }>(setPropsX);
    expect(setPropsXJson.props).toEqual({ axis: "x" });

    const setPlain = runCli(
      ["block", "set", scenePath, "1", "0", "0", "minecraft:stone", "--json"],
      workDir,
    );
    expect(setPlain.status).toBe(0);
    expect(parseJsonStdout(setPlain)["props"]).toBeUndefined();

    const setPropsY = runCli(
      ["block", "set", scenePath, "2", "0", "0", "minecraft:stone", "--props", '{"axis":"y"}', "--json"],
      workDir,
    );
    expect(setPropsY.status).toBe(0);

    const fillProps = runCli(
      [
        "block",
        "fill",
        scenePath,
        "10",
        "0",
        "10",
        "10",
        "0",
        "10",
        "minecraft:oak_log",
        "--props",
        '{"axis":"z"}',
        "--json",
      ],
      workDir,
    );
    expect(fillProps.status).toBe(0);
    const fillPropsJson = parseJsonStdout<{ props?: Record<string, string> }>(fillProps);
    expect(fillPropsJson.props).toEqual({ axis: "z" });

    const scene = readSceneJson(scenePath);
    const stoneEntries = scene.world.palette.filter((entry) => entry.id === "minecraft:stone");
    expect(stoneEntries).toHaveLength(3);
    expect(stoneEntries.map((entry) => entry.props)).toEqual([
      { axis: "x" },
      undefined,
      { axis: "y" },
    ]);

    const stoneBlocks = scene.world.storage.blocks
      .filter((tuple) => scene.world.palette[tuple[3]]?.id === "minecraft:stone")
      .map((tuple) => tuple[3]);
    expect(new Set(stoneBlocks).size).toBe(3);

    const logEntry = scene.world.palette.find((entry) => entry.id === "minecraft:oak_log");
    expect(logEntry?.props).toEqual({ axis: "z" });

    const beforeInvalidBytes = readSceneRaw(scenePath);
    const invalidProps = ["not json", "[1]", '{"a":1}', "null"];
    for (const rawProps of invalidProps) {
      for (const subcommand of ["set", "fill"] as const) {
        const args =
          subcommand === "set"
            ? ["block", "set", scenePath, "5", "5", "5", "minecraft:dirt", "--props", rawProps]
            : [
                "block",
                "fill",
                scenePath,
                "5",
                "5",
                "5",
                "6",
                "5",
                "6",
                "minecraft:dirt",
                "--props",
                rawProps,
              ];
        const res = runCli(args, workDir);
        expect(res.status, `${subcommand} should reject --props ${rawProps}`).not.toBe(0);
        expect(res.stderr.trim().length).toBeGreaterThan(0);
        expect(readSceneRaw(scenePath).equals(beforeInvalidBytes), `File mutated on --props ${rawProps}`).toBe(true);
      }
    }

    const emptyProps = runCli(
      ["block", "set", scenePath, "7", "0", "0", "minecraft:dirt", "--props", "{}", "--json"],
      workDir,
    );
    expect(emptyProps.status).toBe(0);
    expect(readSceneJson(scenePath).world.palette.some((entry) => entry.id === "minecraft:dirt")).toBe(true);
  });
});

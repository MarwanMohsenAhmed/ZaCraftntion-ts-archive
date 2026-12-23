import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
  if (proc.error) throw proc.error;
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

function readSceneJson(filePath: string): Scene {
  return JSON.parse(readFileSync(filePath, "utf8")) as Scene;
}

function blockAt(scene: Scene, pos: readonly [number, number, number]) {
  for (const block of scene.world.storage.blocks) {
    if (block[0] === pos[0] && block[1] === pos[1] && block[2] === pos[2]) {
      return scene.world.palette[block[3]];
    }
  }
  return undefined;
}

describe("mc-anim simulation commands (physics, fluid, redstone)", () => {
  let workDir: string;

  beforeAll(() => {
    expect(
      existsSync(BIN_PATH),
      `Built CLI binary not found at ${BIN_PATH}. Build packages/cli before running integration tests.`
    ).toBe(true);
  });

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), "mc-anim-sim-test-"));
  });

  afterEach(() => {
    if (workDir && existsSync(workDir)) {
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  function initScene(name: string): string {
    const file = join(workDir, name);
    const res = runCli(
      ["scene", "init", file, "--fps", "20", "--duration-frames", "40", "--json"],
      workDir
    );
    expect(res.status).toBe(0);
    return file;
  }

  it("help lists the new physics, fluid, and redstone usage strings", () => {
    const help = runCli(["--help"], workDir);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("mc-anim physics");
    expect(help.stdout).toContain("mc-anim physics bake");
    expect(help.stdout).toContain("mc-anim fluid");
    expect(help.stdout).toContain("mc-anim fluid simulate");
    expect(help.stdout).toContain("mc-anim redstone");
    expect(help.stdout).toContain("mc-anim redstone simulate");
  });

  it("physics bake writes valid keyframes near the waypoint and rejects bad flags without modifying the file", () => {
    const file = initScene("physics.scene.json");
    expect(
      runCli(
        ["block", "fill", file, "-2", "-1", "-2", "2", "-1", "2", "minecraft:stone", "--json"],
        workDir
      ).status
    ).toBe(0);

    const beforeBad = readFileSync(file);
    const missingStart = runCli(["physics", "bake", file, "--json"], workDir);
    expect(missingStart.status).not.toBe(0);
    const unknownFlag = runCli(
      ["physics", "bake", file, "--start", "0,0,0", "--bogus", "1", "--json"],
      workDir
    );
    expect(unknownFlag.status).not.toBe(0);
    const badVec = runCli(
      ["physics", "bake", file, "--start", "NaN,0,0", "--json"],
      workDir
    );
    expect(badVec.status).not.toBe(0);
    const badJump = runCli(
      ["physics", "bake", file, "--start", "0,0,0", "--jump-tick", "-1", "--json"],
      workDir
    );
    expect(badJump.status).not.toBe(0);
    const badKnockback = runCli(
      ["physics", "bake", file, "--start", "0,0,0", "--knockback", "1:0,0", "--json"],
      workDir
    );
    expect(badKnockback.status).not.toBe(0);
    expect(readFileSync(file).equals(beforeBad)).toBe(true);

    const baked = runCli(
      [
        "physics",
        "bake",
        file,
        "--start",
        "0,0,0",
        "--waypoint",
        "2,0,0",
        "--duration-ticks",
        "20",
        "--json",
      ],
      workDir
    );
    expect(baked.status, baked.stderr).toBe(0);
    const json = parseJsonStdout<{
      ok: boolean;
      command: string;
      sampleCount: number;
      opCount: number;
      durationTicks: number;
      events: unknown[];
      batch: { type: string; opCount: number };
    }>(baked);
    expect(json.ok).toBe(true);
    expect(json.command).toBe("physics bake");
    expect(json.sampleCount).toBeGreaterThan(0);
    expect(json.opCount).toBeGreaterThan(0);
    expect(json.durationTicks).toBe(20);
    expect(Array.isArray(json.events)).toBe(true);
    expect(json.batch).toEqual({ type: "batch", opCount: json.opCount });

    const valid = runCli(["validate", file, "--json"], workDir);
    expect(valid.status).toBe(0);
    expect(parseJsonStdout(valid)["valid"]).toBe(true);

    const scene = readSceneJson(file);
    const rootTrack = scene.tracks.find((t) => t.targetPath === "steve.root.pos");
    expect(rootTrack).toBeDefined();
    expect(rootTrack?.keyframes.length ?? 0).toBeGreaterThan(0);

    const evaluated = runCli(["eval", file, "--frame", "20", "--json"], workDir);
    expect(evaluated.status).toBe(0);
    const evalJson = parseJsonStdout<{
      evaluated: { rig: { root: { pivotWorldPosition: [number, number, number] } } };
    }>(evaluated);
    const rootPos = evalJson.evaluated.rig.root.pivotWorldPosition;
    expect(rootPos[0]).toBeGreaterThan(1.5);
    expect(rootPos[0]).toBeLessThan(2.6);
  });

  it("fluid simulate reports snapshots, leaves the file unchanged without --apply, and applies flowing water with --apply", () => {
    const file = initScene("fluid.scene.json");
    expect(
      runCli(
        ["block", "fill", file, "-1", "-1", "-1", "2", "-1", "1", "minecraft:stone", "--json"],
        workDir
      ).status
    ).toBe(0);
    expect(
      runCli(["block", "set", file, "0", "0", "0", "minecraft:water", "--json"], workDir).status
    ).toBe(0);

    const beforeBad = readFileSync(file);
    const badDimension = runCli(
      ["fluid", "simulate", file, "--dimension", "end", "--json"],
      workDir
    );
    expect(badDimension.status).not.toBe(0);
    const badTicks = runCli(
      ["fluid", "simulate", file, "--max-ticks", "0", "--json"],
      workDir
    );
    expect(badTicks.status).not.toBe(0);
    expect(readFileSync(file).equals(beforeBad)).toBe(true);

    const dryRun = runCli(
      ["fluid", "simulate", file, "--max-ticks", "20", "--json"],
      workDir
    );
    expect(dryRun.status, dryRun.stderr).toBe(0);
    const json = parseJsonStdout<{
      ok: boolean;
      command: string;
      applied: boolean;
      snapshotCount: number;
      finalOpCount: number;
      events: unknown[];
      finalOps: unknown[];
      snapshots: unknown[];
    }>(dryRun);
    expect(json.ok).toBe(true);
    expect(json.command).toBe("fluid simulate");
    expect(json.applied).toBe(false);
    expect(json.snapshotCount).toBeGreaterThan(0);
    expect(json.finalOpCount).toBeGreaterThan(0);
    expect(json.finalOps.length).toBe(json.finalOpCount);
    expect(json.snapshots.length).toBe(json.snapshotCount);
    expect(Array.isArray(json.events)).toBe(true);
    expect(readFileSync(file).equals(beforeBad)).toBe(true);

    const applied = runCli(
      ["fluid", "simulate", file, "--max-ticks", "20", "--apply", "--json"],
      workDir
    );
    expect(applied.status, applied.stderr).toBe(0);
    expect(parseJsonStdout(applied)["applied"]).toBe(true);
    expect(runCli(["validate", file, "--json"], workDir).status).toBe(0);

    const scene = readSceneJson(file);
    const neighbor = blockAt(scene, [1, 0, 0]);
    expect(neighbor?.id).toBe("minecraft:water");
    expect(neighbor?.props?.["level"]).toBe("1");
    const source = blockAt(scene, [0, 0, 0]);
    expect(source?.id).toBe("minecraft:water");
    expect(source?.props?.["level"]).toBeUndefined();
  });

  it("redstone simulate reports lamp events, applies lamp state, and supports lever input", () => {
    const file = initScene("redstone.scene.json");
    expect(
      runCli(
        ["block", "set", file, "0", "0", "0", "minecraft:redstone_block", "--json"],
        workDir
      ).status
    ).toBe(0);
    expect(
      runCli(
        [
          "block",
          "set",
          file,
          "1",
          "0",
          "0",
          "minecraft:redstone_lamp",
          "--props",
          '{"lit":"false"}',
          "--json",
        ],
        workDir
      ).status
    ).toBe(0);

    const before = readFileSync(file);
    const dryRun = runCli(
      ["redstone", "simulate", file, "--max-ticks", "5", "--json"],
      workDir
    );
    expect(dryRun.status, dryRun.stderr).toBe(0);
    const json = parseJsonStdout<{
      ok: boolean;
      command: string;
      applied: boolean;
      snapshotCount: number;
      finalOpCount: number;
      eventCount: number;
      events: { type: string; details?: string }[];
      snapshots: unknown[];
    }>(dryRun);
    expect(json.ok).toBe(true);
    expect(json.command).toBe("redstone simulate");
    expect(json.applied).toBe(false);
    expect(json.snapshotCount).toBeGreaterThan(0);
    expect(json.finalOpCount).toBeGreaterThan(0);
    expect(json.eventCount).toBe(json.events.length);
    expect(json.events.some((e) => e.type === "lamp" && e.details === "lit")).toBe(true);
    expect(json.snapshots.length).toBe(json.snapshotCount);
    expect(readFileSync(file).equals(before)).toBe(true);

    const applied = runCli(
      ["redstone", "simulate", file, "--max-ticks", "5", "--apply", "--json"],
      workDir
    );
    expect(applied.status, applied.stderr).toBe(0);
    expect(runCli(["validate", file, "--json"], workDir).status).toBe(0);
    const scene = readSceneJson(file);
    expect(blockAt(scene, [1, 0, 0])?.props?.["lit"]).toBe("true");

    const leverFile = initScene("redstone-lever.scene.json");
    expect(
      runCli(
        [
          "block",
          "set",
          leverFile,
          "0",
          "0",
          "0",
          "minecraft:oak_lever",
          "--props",
          '{"powered":"false"}',
          "--json",
        ],
        workDir
      ).status
    ).toBe(0);
    expect(
      runCli(
        ["block", "set", leverFile, "1", "0", "0", "minecraft:redstone_wire", "--json"],
        workDir
      ).status
    ).toBe(0);
    expect(
      runCli(
        [
          "block",
          "set",
          leverFile,
          "2",
          "0",
          "0",
          "minecraft:redstone_lamp",
          "--props",
          '{"lit":"false"}',
          "--json",
        ],
        workDir
      ).status
    ).toBe(0);

    const leverBefore = readFileSync(leverFile);
    const badInput = runCli(
      ["redstone", "simulate", leverFile, "--input", "1:0,0:boom", "--json"],
      workDir
    );
    expect(badInput.status).not.toBe(0);
    expect(readFileSync(leverFile).equals(leverBefore)).toBe(true);

    const leverRun = runCli(
      [
        "redstone",
        "simulate",
        leverFile,
        "--max-ticks",
        "10",
        "--input",
        "1:0,0,0:toggle",
        "--json",
      ],
      workDir
    );
    expect(leverRun.status, leverRun.stderr).toBe(0);
    const leverJson = parseJsonStdout<{
      events: { type: string; details?: string }[];
    }>(leverRun);
    expect(leverJson.events.some((e) => e.type === "lamp" && e.details === "lit")).toBe(true);
  });
});

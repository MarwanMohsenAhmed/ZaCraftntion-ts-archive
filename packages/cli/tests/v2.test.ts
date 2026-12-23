import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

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

function parseJsonStderr<T = Record<string, unknown>>(res: CliResult): T {
  expect(res.stderr.trim().length).toBeGreaterThan(0);
  return JSON.parse(res.stderr) as T;
}

function readRaw(filePath: string): Buffer {
  return readFileSync(filePath);
}

function readJson<T = Record<string, unknown>>(filePath: string): T {
  return JSON.parse(readFileSync(filePath, "utf8")) as T;
}

describe("mc-anim CLI schemaVersion 2 (entities)", () => {
  let workDir: string;

  beforeAll(() => {
    expect(
      existsSync(BIN_PATH),
      `Built CLI binary not found at ${BIN_PATH}. Build packages/cli before running integration tests.`
    ).toBe(true);
  });

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), "mc-anim-cli-v2-test-"));
  });

  afterEach(() => {
    if (workDir && existsSync(workDir)) {
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  it("supports scene upgrade-v2, entity add/list/kf/remove, validate, and eval end to end", () => {
    const file = join(workDir, "scene.json");
    expect(
      runCli(["scene", "init", file, "--fps", "30", "--duration-frames", "120", "--json"], workDir)
        .status
    ).toBe(0);

    const upgrade = runCli(["scene", "upgrade-v2", file, "--json"], workDir);
    expect(upgrade.status, upgrade.stderr).toBe(0);
    const upgradeJson = parseJsonStdout<{
      ok: boolean;
      schemaVersion: number;
      entityCount: number;
    }>(upgrade);
    expect(upgradeJson.ok).toBe(true);
    expect(upgradeJson.schemaVersion).toBe(2);
    expect(upgradeJson.entityCount).toBe(1);

    const upgraded = readJson<{
      schemaVersion: number;
      entities: Array<{ id: string; kind: string; skin?: string; rig: { parts: unknown[] } }>;
      tracks: unknown[];
    }>(file);
    expect(upgraded.schemaVersion).toBe(2);
    expect(upgraded.entities).toHaveLength(1);
    expect(upgraded.entities[0]?.id).toBe("steve");
    expect(upgraded.entities[0]?.skin).toBe("steve");
    expect(upgraded.entities[0]?.rig.parts.length).toBeGreaterThan(0);
    expect(upgraded.tracks).toEqual([]);

    // Already v2: error without modifying the file.
    const beforeSecondUpgrade = readRaw(file);
    const again = runCli(["scene", "upgrade-v2", file, "--json"], workDir);
    expect(again.status).not.toBe(0);
    expect(parseJsonStderr<{ error: { message: string } }>(again).error.message).toContain(
      "already schemaVersion 2"
    );
    expect(readRaw(file).equals(beforeSecondUpgrade)).toBe(true);

    const addCreeper = runCli(
      [
        "entity",
        "add",
        file,
        "--id",
        "creeper1",
        "--kind",
        "creeper",
        "--pos",
        "2,0,-3",
        "--skin",
        "creeper",
        "--held-item",
        "minecraft:diamond_sword",
        "--expression",
        "angry",
        "--cape",
        "cape",
        "--variant",
        "classic",
        "--json",
      ],
      workDir
    );
    expect(addCreeper.status, addCreeper.stderr).toBe(0);
    const addCreeperJson = parseJsonStdout<{
      ok: boolean;
      entityCount: number;
      entity: {
        id: string;
        kind: string;
        position: number[];
        skin: string;
        heldItem: string;
        expression: string;
        cape: string;
        variant: string;
        partCount: number;
      };
    }>(addCreeper);
    expect(addCreeperJson.ok).toBe(true);
    expect(addCreeperJson.entityCount).toBe(2);
    expect(addCreeperJson.entity.id).toBe("creeper1");
    expect(addCreeperJson.entity.kind).toBe("creeper");
    expect(addCreeperJson.entity.position).toEqual([2, 0, -3]);
    expect(addCreeperJson.entity.skin).toBe("creeper");
    expect(addCreeperJson.entity.heldItem).toBe("minecraft:diamond_sword");
    expect(addCreeperJson.entity.expression).toBe("angry");
    expect(addCreeperJson.entity.cape).toBe("cape");
    expect(addCreeperJson.entity.variant).toBe("classic");
    expect(addCreeperJson.entity.partCount).toBe(7);

    const addVillager = runCli(
      ["entity", "add", file, "--id", "villager1", "--kind", "villager", "--json"],
      workDir
    );
    expect(addVillager.status, addVillager.stderr).toBe(0);
    expect(parseJsonStdout<{ entityCount: number }>(addVillager).entityCount).toBe(3);

    const listJsonRes = runCli(["entity", "list", file, "--json"], workDir);
    expect(listJsonRes.status, listJsonRes.stderr).toBe(0);
    const listJson = parseJsonStdout<{
      ok: boolean;
      command: string;
      file: string;
      entities: Array<{ id: string; kind: string; position: number[]; skin?: string }>;
    }>(listJsonRes);
    expect(listJson.ok).toBe(true);
    expect(listJson.command).toBe("entity list");
    expect(listJson.entities.map((e) => e.id)).toEqual(["steve", "creeper1", "villager1"]);
    expect(listJson.entities[1]?.position).toEqual([2, 0, -3]);
    expect(listJson.entities[1]?.skin).toBe("creeper");

    const listHuman = runCli(["entity", "list", file], workDir);
    expect(listHuman.status).toBe(0);
    expect(listHuman.stdout).toContain("creeper1 kind=creeper");
    expect(listHuman.stdout).toContain("villager1 kind=villager");

    const kfCalls: string[][] = [
      ["entity", "kf", "set", file, "--id", "creeper1", "--part", "root", "pos", "--frame", "0", "--value", "0,0,0", "--easing", "linear", "--json"],
      ["entity", "kf", "set", file, "--id", "creeper1", "--part", "root", "pos", "--frame", "30", "--value", "2,0,0", "--json"],
      ["entity", "kf", "set", file, "--id", "creeper1", "--part", "head", "rot", "--frame", "0", "--value", "0,0,0", "--json"],
      ["entity", "kf", "set", file, "--id", "creeper1", "--part", "head", "rot", "--frame", "30", "--value", "0,90,0", "--json"],
    ];
    for (const args of kfCalls) {
      const res = runCli(args, workDir);
      expect(res.status, `Failed: ${args.join(" ")}\n${res.stderr}`).toBe(0);
      parseJsonStdout(res);
    }

    const kfLast = runCli(
      [
        "entity",
        "kf",
        "set",
        file,
        "--id",
        "creeper1",
        "--part",
        "head",
        "rot",
        "--frame",
        "15",
        "--value",
        "0,30,0",
        "--json",
      ],
      workDir
    );
    expect(kfLast.status, kfLast.stderr).toBe(0);
    const kfLastJson = parseJsonStdout<{
      targetPath: string;
      mode: string;
      easing: string;
      value: number[];
    }>(kfLast);
    expect(kfLastJson.targetPath).toBe("entities.creeper1.head.rot");
    expect(kfLastJson.mode).toBe("rot");
    expect(kfLastJson.easing).toBe("linear");
    expect(kfLastJson.value).toEqual([0, 30, 0]);

    const stored = readJson<{
      entities: Array<{
        id: string;
        tracks: Array<{ targetPath: string; keyframes: Array<{ frame: number }> }>;
      }>;
    }>(file);
    const creeper = stored.entities.find((e) => e.id === "creeper1")!;
    const headTrack = creeper.tracks.find((t) => t.targetPath === "entities.creeper1.head.rot")!;
    expect(headTrack.keyframes.map((k) => k.frame)).toEqual([0, 15, 30]);

    const validate = runCli(["validate", file, "--json"], workDir);
    expect(validate.status, validate.stderr).toBe(0);
    expect(parseJsonStdout<{ valid: boolean; issues: unknown[] }>(validate)).toMatchObject({
      ok: true,
      valid: true,
      issues: [],
    });

    const evalRes = runCli(["eval", file, "--frame", "15", "--json"], workDir);
    expect(evalRes.status, evalRes.stderr).toBe(0);
    const evalJson = parseJsonStdout<{
      ok: boolean;
      schemaVersion: number;
      frame: number;
      timeSeconds: number;
      camera: {
        pos: number[];
        target: number[];
        fov: number;
        forward: number[];
        right: number[];
        up: number[];
        usedVerticalFallback: boolean;
        viewMatrix: number[];
        worldMatrix: number[];
      };
      entities: Record<
        string,
        {
          id: string;
          kind: string;
          rootWorldPosition: number[];
          rootRotationDeg: number[];
          rig: Record<
            string,
            {
              id: string;
              parentId: string | null;
              meshWorldPosition: number[];
              localRotationDeg: number[];
              meshWorldMatrix: number[];
            }
          >;
        }
      >;
    }>(evalRes);
    expect(evalJson.ok).toBe(true);
    expect(evalJson.schemaVersion).toBe(2);
    expect(evalJson.frame).toBe(15);
    expect(evalJson.timeSeconds).toBeCloseTo(0.5, 12);
    expect(evalJson.camera.pos).toEqual([3, 2.5, 4]);
    expect(evalJson.camera.target).toEqual([0, 1, 0]);
    expect(evalJson.camera.fov).toBe(50);
    expect(evalJson.camera.worldMatrix).toHaveLength(16);
    expect(evalJson.camera.viewMatrix).toHaveLength(16);
    expect(Object.keys(evalJson.entities).sort()).toEqual(["creeper1", "steve", "villager1"]);

    const creeperEval = evalJson.entities["creeper1"]!;
    expect(creeperEval.kind).toBe("creeper");
    expect(creeperEval.rootWorldPosition[0]).toBeCloseTo(3, 9);
    expect(creeperEval.rootWorldPosition[1]).toBeCloseTo(0.6, 9);
    expect(creeperEval.rootWorldPosition[2]).toBeCloseTo(-3, 9);
    expect(creeperEval.rig["head"]?.localRotationDeg[1]).toBeCloseTo(30, 9);
    expect(creeperEval.rig["head"]?.meshWorldPosition[1]).toBeCloseTo(1.45, 9);
    expect(creeperEval.rig["head"]?.meshWorldPosition[0]).toBeCloseTo(3, 9);
    expect(creeperEval.rig["head"]?.meshWorldPosition[2]).toBeCloseTo(-3, 9);
    expect(evalJson.entities["villager1"]?.rootWorldPosition[1]).toBeCloseTo(0.7, 9);
    expect(evalJson.entities["steve"]?.rig["root"]?.id).toBe("root");

    const evalHuman = runCli(["eval", file, "--frame", "15"], workDir);
    expect(evalHuman.status).toBe(0);
    expect(evalHuman.stdout).toContain("schemaVersion 2");
    expect(evalHuman.stdout).toContain("entity creeper1 (creeper)");

    const remove = runCli(["entity", "remove", file, "--id", "creeper1", "--json"], workDir);
    expect(remove.status, remove.stderr).toBe(0);
    const removeJson = parseJsonStdout<{
      ok: boolean;
      id: string;
      removed: boolean;
      entityCount: number;
    }>(remove);
    expect(removeJson).toMatchObject({
      ok: true,
      id: "creeper1",
      removed: true,
      entityCount: 2,
    });
    const afterRemove = readJson<{ entities: Array<{ id: string }> }>(file);
    expect(afterRemove.entities.map((e) => e.id)).toEqual(["steve", "villager1"]);

    // Removing the last remaining entity would make the scene invalid and must not write.
    expect(runCli(["entity", "remove", file, "--id", "villager1", "--json"], workDir).status).toBe(0);
    const beforeLastRemove = readRaw(file);
    const lastRemove = runCli(["entity", "remove", file, "--id", "steve", "--json"], workDir);
    expect(lastRemove.status).not.toBe(0);
    expect(readRaw(file).equals(beforeLastRemove)).toBe(true);
    expect(readJson<{ entities: Array<{ id: string }> }>(file).entities.map((e) => e.id)).toEqual([
      "steve",
    ]);
  });

  it("reports clean errors for duplicate/missing entities, invalid kinds, bad flags, and bad kf targets", () => {
    const file = join(workDir, "scene.json");
    expect(runCli(["scene", "init", file], workDir).status).toBe(0);
    expect(runCli(["scene", "upgrade-v2", file], workDir).status).toBe(0);
    const baseline = readRaw(file);

    const dup = runCli(["entity", "add", file, "--id", "steve", "--kind", "steve"], workDir);
    expect(dup.status).not.toBe(0);
    expect(dup.stderr).toContain('Entity "steve" already exists');
    expect(readRaw(file).equals(baseline)).toBe(true);

    const dupJson = runCli(
      ["entity", "add", file, "--id", "steve", "--kind", "steve", "--json"],
      workDir
    );
    expect(dupJson.status).not.toBe(0);
    expect(parseJsonStderr<{ error: { code: string } }>(dupJson).error.code).toBe(
      "DUPLICATE_ENTITY_ID"
    );

    const missingId = runCli(["entity", "add", file, "--kind", "creeper"], workDir);
    expect(missingId.status).not.toBe(0);
    expect(missingId.stderr).toContain("Missing required flag '--id'");

    const badId = runCli(
      ["entity", "add", file, "--id", "9bad", "--kind", "creeper", "--json"],
      workDir
    );
    expect(badId.status).not.toBe(0);
    expect(parseJsonStderr<{ error: { code: string } }>(badId).error.code).toBe(
      "INVALID_ENTITY_ID"
    );

    const invalidKind = runCli(
      ["entity", "add", file, "--id", "dragon1", "--kind", "dragon"],
      workDir
    );
    expect(invalidKind.status).not.toBe(0);
    expect(invalidKind.stderr).toContain("Invalid --kind 'dragon'");

    const badFlag = runCli(
      ["entity", "add", file, "--id", "x1", "--kind", "creeper", "--bogus", "1"],
      workDir
    );
    expect(badFlag.status).not.toBe(0);
    expect(badFlag.stderr).toContain("Unknown flag: '--bogus'");

    const badCape = runCli(
      ["entity", "add", file, "--id", "x1", "--kind", "creeper", "--cape", "wings"],
      workDir
    );
    expect(badCape.status).not.toBe(0);
    expect(badCape.stderr).toContain("Invalid --cape 'wings'");

    const badPos = runCli(
      ["entity", "add", file, "--id", "x1", "--kind", "creeper", "--pos", "1,2"],
      workDir
    );
    expect(badPos.status).not.toBe(0);
    expect(badPos.stderr).toContain("Invalid vec3 for --pos");

    const missingRemove = runCli(["entity", "remove", file, "--id", "ghost", "--json"], workDir);
    expect(missingRemove.status).not.toBe(0);
    expect(parseJsonStderr<{ error: { code: string } }>(missingRemove).error.code).toBe(
      "ENTITY_NOT_FOUND"
    );

    const unknownEntityKf = runCli(
      [
        "entity", "kf", "set", file,
        "--id", "ghost", "--part", "root", "pos",
        "--frame", "0", "--value", "0,0,0", "--json",
      ],
      workDir
    );
    expect(unknownEntityKf.status).not.toBe(0);
    expect(parseJsonStderr<{ error: { code: string } }>(unknownEntityKf).error.code).toBe(
      "ENTITY_NOT_FOUND"
    );

    const unknownPart = runCli(
      [
        "entity", "kf", "set", file,
        "--id", "steve", "--part", "tail", "rot",
        "--frame", "0", "--value", "0,0,0", "--json",
      ],
      workDir
    );
    expect(unknownPart.status).not.toBe(0);
    expect(parseJsonStderr<{ error: { code: string } }>(unknownPart).error.code).toBe(
      "UNKNOWN_PART"
    );

    const posNonRoot = runCli(
      [
        "entity", "kf", "set", file,
        "--id", "steve", "--part", "head", "pos",
        "--frame", "0", "--value", "0,0,0", "--json",
      ],
      workDir
    );
    expect(posNonRoot.status).not.toBe(0);
    expect(parseJsonStderr<{ error: { code: string } }>(posNonRoot).error.code).toBe(
      "INVALID_TARGET_PATH"
    );

    const badFrame = runCli(
      [
        "entity", "kf", "set", file,
        "--id", "steve", "--part", "head", "rot",
        "--frame", "999", "--value", "0,0,0", "--json",
      ],
      workDir
    );
    expect(badFrame.status).not.toBe(0);
    expect(parseJsonStderr<{ error: { code: string } }>(badFrame).error.code).toBe(
      "INVALID_FRAME"
    );

    const badEasing = runCli(
      [
        "entity", "kf", "set", file,
        "--id", "steve", "--part", "head", "rot",
        "--frame", "0", "--value", "0,0,0", "--easing", "bounce", "--json",
      ],
      workDir
    );
    expect(badEasing.status).not.toBe(0);
    expect(parseJsonStderr<{ error: { code: string } }>(badEasing).error.code).toBe(
      "INVALID_EASING"
    );

    const badMode = runCli(
      [
        "entity", "kf", "set", file,
        "--id", "steve", "--part", "root", "scale",
        "--frame", "0", "--value", "0,0,0",
      ],
      workDir
    );
    expect(badMode.status).not.toBe(0);
    expect(badMode.stderr).toContain("Expected 'pos' or 'rot'");

    const missingFlag = runCli(
      ["entity", "kf", "set", file, "--id", "steve", "--part", "root", "pos", "--value", "0,0,0"],
      workDir
    );
    expect(missingFlag.status).not.toBe(0);
    expect(missingFlag.stderr).toContain("Missing required flag '--frame'");

    expect(readRaw(file).equals(baseline)).toBe(true);
  });

  it("guards schema versions: v1-only commands reject v2, entity commands reject v1", () => {
    const file = join(workDir, "scene.json");
    expect(runCli(["scene", "init", file], workDir).status).toBe(0);
    const v1Bytes = readRaw(file);

    const addOnV1 = runCli(
      ["entity", "add", file, "--id", "creeper1", "--kind", "creeper", "--json"],
      workDir
    );
    expect(addOnV1.status).not.toBe(0);
    expect(parseJsonStderr<{ error: { message: string } }>(addOnV1).error.message).toContain(
      "schemaVersion 1"
    );
    expect(readRaw(file).equals(v1Bytes)).toBe(true);

    const listOnV1 = runCli(["entity", "list", file], workDir);
    expect(listOnV1.status).not.toBe(0);
    expect(listOnV1.stderr).toContain("schemaVersion 1");
    expect(readRaw(file).equals(v1Bytes)).toBe(true);

    expect(runCli(["scene", "upgrade-v2", file], workDir).status).toBe(0);
    const v2Bytes = readRaw(file);

    for (const args of [
      ["scene", "meta", file],
      ["block", "set", file, "0", "0", "0", "minecraft:stone"],
      ["kf", "set", file, "camera.fov", "--frame", "0", "--value", "50"],
      ["camera", "set", file, "--fov", "45"],
    ]) {
      const res = runCli(args, workDir);
      expect(res.status, `Expected v1-only command to fail: ${args.join(" ")}`).not.toBe(0);
      expect(res.stderr).toContain(
        "Scene is schemaVersion 2; this command supports v1 only"
      );
      expect(readRaw(file).equals(v2Bytes)).toBe(true);
    }
  });

  it("validate and eval report v2 issues clearly", () => {
    const file = join(workDir, "broken.json");
    expect(runCli(["scene", "init", join(workDir, "base.json")], workDir).status).toBe(0);
    expect(runCli(["scene", "upgrade-v2", join(workDir, "base.json")], workDir).status).toBe(0);
    const scene = readJson<Record<string, unknown>>(join(workDir, "base.json"));
    scene["entities"] = [];
    writeFileSync(file, `${JSON.stringify(scene, null, 2)}\n`, "utf8");

    const validateJson = runCli(["validate", file, "--json"], workDir);
    expect(validateJson.status).toBe(1);
    const out = parseJsonStdout<{
      ok: boolean;
      valid: boolean;
      issues: Array<{ path: string; message: string }>;
    }>(validateJson);
    expect(out.ok).toBe(false);
    expect(out.valid).toBe(false);
    expect(out.issues.some((i) => i.path === "entities")).toBe(true);
    expect(validateJson.stderr).toContain("Invalid scene");

    const validateHuman = runCli(["validate", file], workDir);
    expect(validateHuman.status).toBe(1);
    expect(validateHuman.stderr).toContain("entities");

    const invalidEval = runCli(["eval", file, "--frame", "0"], workDir);
    expect(invalidEval.status).not.toBe(0);
    expect(invalidEval.stderr).toContain("Invalid scene");

    const missingFile = runCli(["validate", join(workDir, "nope.json"), "--json"], workDir);
    expect(missingFile.status).not.toBe(0);
    expect(parseJsonStderr<{ error: { code: string } }>(missingFile).error.code).toBe(
      "FILE_NOT_FOUND"
    );
  });

  it("provides help/usage for v2 commands", () => {
    const help = runCli(["--help"], workDir);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("scene upgrade-v2");
    expect(help.stdout).toContain("entity add");
    expect(help.stdout).toContain("entity kf set");

    const entityHelp = runCli(["entity", "--help"], workDir);
    expect(entityHelp.status).toBe(0);
    expect(entityHelp.stdout).toContain("mc-anim entity <add|list|remove|kf>");
    expect(entityHelp.stdout).toContain("add");
    expect(entityHelp.stdout).toContain("kf");

    const kfHelp = runCli(["entity", "kf", "set", "--help"], workDir);
    expect(kfHelp.status).toBe(0);
    expect(kfHelp.stdout).toContain("--part");
    expect(kfHelp.stdout).toContain("--value");

    const upgradeHelp = runCli(["scene", "upgrade-v2", "--help"], workDir);
    expect(upgradeHelp.status).toBe(0);
    expect(upgradeHelp.stdout).toContain("scene upgrade-v2");
  });
});

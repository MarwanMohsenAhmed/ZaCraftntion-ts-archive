import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Scene } from "@minecraft-animation-engine/core";
import { buildFfmpegArgs } from "../src/videoExport.js";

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

function parseJson<T = Record<string, unknown>>(text: string): T {
  expect(text.trim().length).toBeGreaterThan(0);
  return JSON.parse(text) as T;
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

/** Minimal big-endian NBT encoder for synthetic test fixtures. */
class NbtWriter {
  public readonly bytes: number[] = [];

  public u8(value: number): void {
    this.bytes.push(value & 0xff);
  }

  public u16(value: number): void {
    this.bytes.push((value >>> 8) & 0xff, value & 0xff);
  }

  public i16(value: number): void {
    this.u16(value & 0xffff);
  }

  public i32(value: number): void {
    this.bytes.push(
      (value >>> 24) & 0xff,
      (value >>> 16) & 0xff,
      (value >>> 8) & 0xff,
      value & 0xff
    );
  }

  public raw(values: readonly number[]): void {
    for (const value of values) this.bytes.push(value & 0xff);
  }

  public string(value: string): void {
    const encoded = Buffer.from(value, "utf8");
    this.u16(encoded.length);
    this.raw(encoded);
  }
}

function writeTag(
  writer: NbtWriter,
  type: number,
  name: string,
  writePayload: (w: NbtWriter) => void
): void {
  writer.u8(type);
  writer.string(name);
  writePayload(writer);
}

function writeRoot(writeChildren: (w: NbtWriter) => void): Uint8Array {
  const writer = new NbtWriter();
  writer.u8(10);
  writer.string("");
  writeChildren(writer);
  writer.u8(0);
  return Uint8Array.from(writer.bytes);
}

function writeSpongeSchem(): Uint8Array {
  const root = writeRoot((w) => {
    writeTag(w, 2, "Width", (p) => p.i16(2));
    writeTag(w, 2, "Height", (p) => p.i16(1));
    writeTag(w, 2, "Length", (p) => p.i16(2));
    writeTag(w, 10, "Palette", (p) => {
      writeTag(p, 3, "minecraft:stone", (q) => q.i32(0));
      writeTag(p, 3, "minecraft:oak_stairs[facing=east,half=bottom]", (q) => q.i32(1));
      writeTag(p, 3, "minecraft:air", (q) => q.i32(2));
      p.u8(0);
    });
    writeTag(w, 7, "BlockData", (p) => {
      p.i32(4);
      p.raw([1, 0, 2, 1]);
    });
  });
  return gzipSync(Buffer.from(root));
}

function writeStructureNbt(): Uint8Array {
  const root = writeRoot((w) => {
    writeTag(w, 9, "size", (p) => {
      p.u8(3);
      p.i32(3);
      p.i32(2);
      p.i32(1);
      p.i32(1);
    });
    writeTag(w, 9, "palette", (p) => {
      p.u8(10);
      p.i32(2);
      // palette[0] = minecraft:stone
      p.u8(8);
      p.string("Name");
      p.string("minecraft:stone");
      p.u8(0);
      // palette[1] = minecraft:oak_log[axis=x]
      p.u8(8);
      p.string("Name");
      p.string("minecraft:oak_log");
      p.u8(10);
      p.string("Properties");
      p.u8(8);
      p.string("axis");
      p.string("x");
      p.u8(0);
      p.u8(0);
    });
    writeTag(w, 9, "blocks", (p) => {
      p.u8(10);
      p.i32(2);
      // blocks[0] = pos [0,0,0], state 0
      p.u8(9);
      p.string("pos");
      p.u8(3);
      p.i32(3);
      p.i32(0);
      p.i32(0);
      p.i32(0);
      p.u8(3);
      p.string("state");
      p.i32(0);
      p.u8(0);
      // blocks[1] = pos [1,0,0], state 1
      p.u8(9);
      p.string("pos");
      p.u8(3);
      p.i32(3);
      p.i32(1);
      p.i32(0);
      p.i32(0);
      p.u8(3);
      p.string("state");
      p.i32(1);
      p.u8(0);
    });
  });
  return gzipSync(Buffer.from(root));
}

function ffmpegAvailable(): boolean {
  const check = spawnSync("ffmpeg", ["-version"], {
    encoding: "utf8",
    windowsHide: true,
    shell: false,
  });
  return check.error === undefined && check.status === 0;
}

describe("phase 7: schematic import and MP4 export", () => {
  let workDir: string;

  beforeAll(() => {
    expect(
      existsSync(BIN_PATH),
      `Built CLI binary not found at ${BIN_PATH}. Build packages/cli before running integration tests.`
    ).toBe(true);
  });

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), "mc-anim-phase7-test-"));
  });

  afterEach(() => {
    if (workDir && existsSync(workDir)) {
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  it("imports a gzipped Sponge .schem v2 with palette props and validates", () => {
    const schemPath = join(workDir, "house.schem");
    writeFileSync(schemPath, writeSpongeSchem());
    const outPath = join(workDir, "house.scene.json");

    const res = runCli(["import", schemPath, outPath, "--json"], workDir);
    expect(res.status).toBe(0);
    const summary = parseJson(res.stdout);
    expect(summary).toMatchObject({
      ok: true,
      command: "import",
      file: schemPath,
      out: outPath,
      format: "sponge-schem",
      width: 2,
      height: 1,
      length: 2,
      blockCount: 3,
      paletteSize: 3,
      origin: [0, 0, 0],
      bounds: { min: [0, 0, 0], max: [1, 0, 1] },
    });

    const validate = runCli(["validate", outPath, "--json"], workDir);
    expect(validate.status).toBe(0);

    const scene = readSceneJson(outPath);
    expect(scene.world.storage.blocks).toHaveLength(3);
    const stairs = blockAt(scene, [0, 0, 0]);
    expect(stairs?.id).toBe("minecraft:oak_stairs");
    expect(stairs?.props).toEqual({ facing: "east", half: "bottom" });
    const stone = blockAt(scene, [1, 0, 0]);
    expect(stone?.id).toBe("minecraft:stone");
    expect(stone?.props).toBeUndefined();
    const farStairs = blockAt(scene, [1, 0, 1]);
    expect(farStairs?.id).toBe("minecraft:oak_stairs");
    expect(farStairs?.props).toEqual({ facing: "east", half: "bottom" });
    expect(blockAt(scene, [0, 0, 1])).toBeUndefined();
  });

  it("applies --origin, --fps, and --duration-frames on import", () => {
    const schemPath = join(workDir, "offset.schem");
    writeFileSync(schemPath, writeSpongeSchem());
    const outPath = join(workDir, "offset.scene.json");

    const res = runCli(
      [
        "import",
        schemPath,
        outPath,
        "--origin",
        "-2,5,3",
        "--fps",
        "24",
        "--duration-frames",
        "48",
        "--json",
      ],
      workDir
    );
    expect(res.status).toBe(0);
    const summary = parseJson(res.stdout);
    expect(summary).toMatchObject({
      origin: [-2, 5, 3],
      bounds: { min: [-2, 5, 3], max: [-1, 5, 4] },
      meta: { fps: 24, durationFrames: 48 },
    });

    const scene = readSceneJson(outPath);
    expect(scene.meta.fps).toBe(24);
    expect(scene.meta.durationFrames).toBe(48);
    expect(blockAt(scene, [-2, 5, 3])?.id).toBe("minecraft:oak_stairs");
    expect(blockAt(scene, [-1, 5, 3])?.id).toBe("minecraft:stone");
    expect(blockAt(scene, [-1, 5, 4])?.id).toBe("minecraft:oak_stairs");
  });

  it("refuses to overwrite an existing scene without --force and succeeds with it", () => {
    const schemPath = join(workDir, "force.schem");
    writeFileSync(schemPath, writeSpongeSchem());
    const outPath = join(workDir, "force.scene.json");
    writeFileSync(outPath, "SENTINEL");

    const refused = runCli(["import", schemPath, outPath, "--json"], workDir);
    expect(refused.status).not.toBe(0);
    expect(readFileSync(outPath, "utf8")).toBe("SENTINEL");
    const err = parseJson<{ ok: boolean; error: { code: string; message: string } }>(refused.stderr);
    expect(err.ok).toBe(false);
    expect(err.error.code).toBe("FILE_EXISTS");

    const forced = runCli(["import", schemPath, outPath, "--force", "--json"], workDir);
    expect(forced.status).toBe(0);
    expect(readSceneJson(outPath).world.storage.blocks).toHaveLength(3);
  });

  it("rejects truncated gzip, truncated raw NBT, and unsupported schematics without writing output", () => {
    const outPath = join(workDir, "bad.scene.json");
    const truncatedGzip = join(workDir, "truncated.schem");
    const full = writeSpongeSchem();
    writeFileSync(truncatedGzip, full.subarray(0, 12));
    const gzipRes = runCli(["import", truncatedGzip, outPath, "--json"], workDir);
    expect(gzipRes.status).not.toBe(0);
    expect(existsSync(outPath)).toBe(false);
    expect(gzipRes.stderr).toMatch(/gzip|NBT/i);

    const truncatedRaw = join(workDir, "truncated.nbt");
    writeFileSync(truncatedRaw, Uint8Array.from([10, 0, 0]));
    const rawRes = runCli(["import", truncatedRaw, outPath, "--json"], workDir);
    expect(rawRes.status).not.toBe(0);
    expect(existsSync(outPath)).toBe(false);
    expect(rawRes.stderr).toMatch(/truncated|NBT/i);

    const unsupported = join(workDir, "unsupported.nbt");
    const badRoot = new NbtWriter();
    badRoot.u8(10);
    badRoot.string("");
    writeTag(badRoot, 3, "Foo", (p) => p.i32(1));
    badRoot.u8(0);
    writeFileSync(unsupported, Uint8Array.from(badRoot.bytes));
    const unsupportedRes = runCli(["import", unsupported, outPath, "--json"], workDir);
    expect(unsupportedRes.status).not.toBe(0);
    expect(existsSync(outPath)).toBe(false);
    expect(unsupportedRes.stderr).toMatch(/Unsupported schematic/i);
  });

  it("imports a vanilla structure .nbt with palette properties", () => {
    const nbtPath = join(workDir, "structure.nbt");
    writeFileSync(nbtPath, writeStructureNbt());
    const outPath = join(workDir, "structure.scene.json");

    const res = runCli(["import", nbtPath, outPath, "--json"], workDir);
    expect(res.status).toBe(0);
    const summary = parseJson(res.stdout);
    expect(summary).toMatchObject({
      ok: true,
      command: "import",
      format: "structure-nbt",
      width: 2,
      height: 1,
      length: 1,
      blockCount: 2,
      paletteSize: 2,
    });
    expect(runCli(["validate", outPath, "--json"], workDir).status).toBe(0);

    const scene = readSceneJson(outPath);
    expect(blockAt(scene, [0, 0, 0])?.id).toBe("minecraft:stone");
    const log = blockAt(scene, [1, 0, 0]);
    expect(log?.id).toBe("minecraft:oak_log");
    expect(log?.props).toEqual({ axis: "x" });
  });

  it("builds deterministic ffmpeg arguments", () => {
    expect(
      buildFfmpegArgs({
        framesPattern: "/tmp/frames/frame_%04d.png",
        fps: 30,
        outFile: "/tmp/out.mp4",
      })
    ).toEqual([
      "-y",
      "-framerate",
      "30",
      "-i",
      "/tmp/frames/frame_%04d.png",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-crf",
      "18",
      "/tmp/out.mp4",
    ]);
    expect(
      buildFfmpegArgs({
        framesPattern: "frames/f_%d.png",
        fps: 29.97,
        outFile: "render.mp4",
        crf: 23,
      })
    ).toEqual([
      "-y",
      "-framerate",
      "29.97",
      "-i",
      "frames/f_%d.png",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-crf",
      "23",
      "render.mp4",
    ]);
  });

  it("export mp4 errors clearly for missing frames dir, missing frame 0, bad ffmpeg, and invalid flags", () => {
    const outPath = join(workDir, "out.mp4");
    const missingDir = runCli(
      ["export", "mp4", "--frames", join(workDir, "nope"), "--fps", "30", "--out", outPath, "--json"],
      workDir
    );
    expect(missingDir.status).not.toBe(0);
    expect(parseJson<{ error: { code: string } }>(missingDir.stderr).error.code).toBe(
      "FRAMES_DIR_NOT_FOUND"
    );

    const framesDir = join(workDir, "frames");
    mkdirSync(framesDir);
    writeFileSync(join(framesDir, "frame_0001.png"), Buffer.from("not-a-real-png"));
    const missingZero = runCli(
      ["export", "mp4", "--frames", framesDir, "--fps", "30", "--out", outPath, "--json"],
      workDir
    );
    expect(missingZero.status).not.toBe(0);
    expect(missingZero.stderr).toMatch(/frame_0000\.png/);

    writeFileSync(join(framesDir, "frame_0000.png"), Buffer.from("not-a-real-png"));
    const badFfmpeg = runCli(
      [
        "export",
        "mp4",
        "--frames",
        framesDir,
        "--fps",
        "30",
        "--out",
        outPath,
        "--ffmpeg",
        "definitely-not-a-real-binary-xyz",
        "--json",
      ],
      workDir
    );
    expect(badFfmpeg.status).not.toBe(0);
    const badFfmpegErr = parseJson<{ error: { code: string; message: string } }>(badFfmpeg.stderr);
    expect(badFfmpegErr.error.code).toBe("FFMPEG_NOT_FOUND");
    expect(badFfmpegErr.error.message).toMatch(/ffmpeg/i);
    expect(badFfmpegErr.error.message).toMatch(/--ffmpeg/);
    expect(existsSync(outPath)).toBe(false);

    const badCrf = runCli(
      [
        "export",
        "mp4",
        "--frames",
        framesDir,
        "--fps",
        "30",
        "--out",
        outPath,
        "--crf",
        "52",
      ],
      workDir
    );
    expect(badCrf.status).not.toBe(0);
    expect(badCrf.stderr).toMatch(/--crf/);

    const badFps = runCli(
      ["export", "mp4", "--frames", framesDir, "--fps", "0", "--out", outPath],
      workDir
    );
    expect(badFps.status).not.toBe(0);
    expect(badFps.stderr).toMatch(/--fps/);

    const badPattern = runCli(
      [
        "export",
        "mp4",
        "--frames",
        framesDir,
        "--fps",
        "30",
        "--out",
        outPath,
        "--pattern",
        "frame.png",
      ],
      workDir
    );
    expect(badPattern.status).not.toBe(0);
    expect(badPattern.stderr).toMatch(/--pattern/);

    const unknownFlag = runCli(
      [
        "export",
        "mp4",
        "--frames",
        framesDir,
        "--fps",
        "30",
        "--out",
        outPath,
        "--bogus",
        "1",
      ],
      workDir
    );
    expect(unknownFlag.status).not.toBe(0);
    expect(unknownFlag.stderr).toMatch(/Unknown flag/);
  });

  it("encodes 3 PNG frames to MP4 with ffmpeg when available", () => {
    if (!ffmpegAvailable()) {
      console.log("phase7: ffmpeg not available on PATH; skipping real MP4 encode test.");
      return;
    }
    const framesDir = join(workDir, "render");
    mkdirSync(framesDir);
    for (let i = 0; i < 3; i++) {
      const framePath = join(framesDir, `frame_${String(i).padStart(4, "0")}.png`);
      const gen = spawnSync(
        "ffmpeg",
        [
          "-y",
          "-f",
          "lavfi",
          "-i",
          "color=c=red:s=16x16",
          "-frames:v",
          "1",
          framePath,
        ],
        { encoding: "utf8", windowsHide: true, shell: false }
      );
      expect(gen.error).toBeUndefined();
      expect(gen.status).toBe(0);
      expect(statSync(framePath).size).toBeGreaterThan(0);
    }

    const outPath = join(workDir, "render.mp4");
    const res = runCli(
      ["export", "mp4", "--frames", framesDir, "--fps", "30", "--out", outPath, "--json"],
      workDir
    );
    expect(res.status).toBe(0);
    const summary = parseJson(res.stdout);
    expect(summary).toMatchObject({
      ok: true,
      command: "export mp4",
      out: outPath,
      framesDir,
      pattern: "frame_%04d.png",
      fps: 30,
      crf: 18,
      frameCount: 3,
    });
    expect(typeof summary.bytes).toBe("number");
    expect(summary.bytes as number).toBeGreaterThan(0);
    expect(existsSync(outPath)).toBe(true);
    expect(statSync(outPath).size).toBeGreaterThan(0);
  });

  it("help output documents import and export mp4", () => {
    const help = runCli(["--help"], workDir);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("mc-anim import <schematic-file>");
    expect(help.stdout).toContain("mc-anim export mp4");

    const importHelp = runCli(["import", "--help"], workDir);
    expect(importHelp.status).toBe(0);
    expect(importHelp.stdout).toContain("--origin");

    const exportHelp = runCli(["export", "mp4", "--help"], workDir);
    expect(exportHelp.status).toBe(0);
    expect(exportHelp.stdout).toContain("--pattern");
    expect(exportHelp.stdout).toContain("--crf");

    const exportTopic = runCli(["export", "--help"], workDir);
    expect(exportTopic.status).toBe(0);
    expect(exportTopic.stdout).toContain("mp4");
  });
});

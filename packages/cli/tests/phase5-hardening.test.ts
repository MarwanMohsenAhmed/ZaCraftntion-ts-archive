// packages/cli/tests/phase5-hardening.test.ts
// Phase 5 Hardening integration tests:
// CLI -> serve/GUI API -> CLI round trip, conflicts, concurrency, invalid JSON recovery,
// oversized/invalid/traversal rejections, and 50 consecutive external Live Reload writes.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  applyOp,
  evaluateScene,
  validateScene,
  type Operation,
  type Scene,
} from "@minecraft-animation-engine/core";
import WebSocket from "ws";
import { writeSceneFileAtomic } from "../src/io.js";
import { startServeServer, type ServeServerHandle } from "../src/serve.js";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const BIN_PATH = resolve(THIS_DIR, "../dist/bin.js");

interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

interface WsMsg {
  type: "hello" | "scene" | "error";
  source?: "api" | "external";
  file?: string;
  revision?: string;
  scene?: Scene;
  clientId?: string;
  message?: string;
  details?: string[];
}

interface OpsSuccessBody {
  ok: true;
  revision: string;
  scene: Scene;
}

interface OpsConflictBody {
  ok: false;
  error: string;
  revision: string;
  scene: Scene;
}

function sha256Hex(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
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

function parseJsonStdout<T>(res: CliResult): T {
  expect(res.stdout.trim().length).toBeGreaterThan(0);
  return JSON.parse(res.stdout) as T;
}

function connectWs(wsUrl: string): Promise<{
  ws: WebSocket;
  received: WsMsg[];
  nextMessage: (timeoutMs?: number) => Promise<WsMsg>;
  waitFor: (predicate: (msg: WsMsg) => boolean, timeoutMs?: number) => Promise<WsMsg>;
  close: () => Promise<void>;
}> {
  return new Promise((resolvePromise, rejectPromise) => {
    const ws = new WebSocket(wsUrl);
    const queue: WsMsg[] = [];
    const received: WsMsg[] = [];
    const waiters: Array<(msg: WsMsg) => void> = [];

    ws.on("message", (data) => {
      const parsed = JSON.parse(data.toString("utf8")) as WsMsg;
      received.push(parsed);
      const waiter = waiters.shift();
      if (waiter) {
        waiter(parsed);
      } else {
        queue.push(parsed);
      }
    });

    const nextMessage = (timeoutMs = 3000): Promise<WsMsg> => {
      const queued = queue.shift();
      if (queued !== undefined) {
        return Promise.resolve(queued);
      }
      return new Promise<WsMsg>((res, rej) => {
        const timer = setTimeout(() => {
          const idx = waiters.indexOf(onMsg);
          if (idx >= 0) waiters.splice(idx, 1);
          rej(new Error(`Timed out waiting for WebSocket message after ${timeoutMs}ms`));
        }, timeoutMs);
        const onMsg = (msg: WsMsg): void => {
          clearTimeout(timer);
          res(msg);
        };
        waiters.push(onMsg);
      });
    };

    const waitFor = async (
      predicate: (msg: WsMsg) => boolean,
      timeoutMs = 3000,
    ): Promise<WsMsg> => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const remaining = Math.max(50, deadline - Date.now());
        const msg = await nextMessage(remaining);
        if (predicate(msg)) {
          return msg;
        }
      }
      throw new Error(`Timed out waiting for matching WebSocket message after ${timeoutMs}ms`);
    };

    const close = (): Promise<void> =>
      new Promise<void>((res) => {
        if (ws.readyState === WebSocket.CLOSED) {
          res();
          return;
        }
        ws.once("close", () => res());
        ws.close();
      });

    ws.once("open", () => {
      resolvePromise({ ws, received, nextMessage, waitFor, close });
    });
    ws.once("error", (err) => {
      rejectPromise(err);
    });
  });
}

async function postOp(
  baseUrl: string,
  baseRevision: string,
  op: Operation,
  clientId?: string,
): Promise<Response> {
  return fetch(`${baseUrl}/api/ops`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      baseRevision,
      op,
      ...(clientId !== undefined ? { clientId } : {}),
    }),
  });
}

function isSortedStrings(values: readonly string[]): boolean {
  for (let i = 1; i < values.length; i += 1) {
    if ((values[i - 1] ?? "") > (values[i] ?? "")) {
      return false;
    }
  }
  return true;
}

describe("Phase 5 hardening: round trip, conflicts, concurrency, and Live Reload stress", () => {
  let workDir: string;
  let uiDistDir: string;
  let sceneFile: string;
  let serverHandle: ServeServerHandle | null = null;

  beforeAll(() => {
    expect(
      existsSync(BIN_PATH),
      `Built CLI binary not found at ${BIN_PATH}. Build packages/cli before running Phase 5 tests.`,
    ).toBe(true);
  });

  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), "mc-anim-phase5-"));
    uiDistDir = join(workDir, "ui-dist");
    sceneFile = join(workDir, "scene.json");

    await writeFile(join(workDir, "secret.txt"), "TOP_SECRET_PHASE5", "utf8");
    await mkdir(uiDistDir, { recursive: true });
    await writeFile(
      join(uiDistDir, "index.html"),
      "<!doctype html><html><body>mc-anim-phase5</body></html>",
      "utf8",
    );
  });

  afterEach(async () => {
    if (serverHandle !== null) {
      await serverHandle.close();
      serverHandle = null;
    }
    await rm(workDir, { recursive: true, force: true });
  });

  it("completes CLI -> serve/GUI API -> CLI round trip with deterministic ordering and exact eval parity", async () => {
    // 1. Create scene via real CLI with multiple block types and Steve/camera keyframes with easing
    expect(
      runCli(["scene", "init", sceneFile, "--fps", "30", "--duration-frames", "120", "--json"], workDir).status,
    ).toBe(0);
    expect(
      runCli(["block", "set", sceneFile, "0", "0", "0", "minecraft:stone", "--json"], workDir).status,
    ).toBe(0);
    expect(
      runCli(["block", "set", sceneFile, "-2", "1", "3", "minecraft:obsidian", "--json"], workDir).status,
    ).toBe(0);
    expect(
      runCli(["block", "set", sceneFile, "1", "0", "-1", "minecraft:diamond_block", "--json"], workDir).status,
    ).toBe(0);
    expect(
      runCli(
        ["kf", "set", sceneFile, "steve.root.pos", "--frame", "0", "--value", "0,0,0", "--easing", "linear", "--json"],
        workDir,
      ).status,
    ).toBe(0);
    expect(
      runCli(
        ["kf", "set", sceneFile, "steve.root.pos", "--frame", "60", "--value", "4,1,-2", "--easing", "easeInOut", "--json"],
        workDir,
      ).status,
    ).toBe(0);
    expect(
      runCli(
        ["kf", "set", sceneFile, "camera.pos", "--frame", "0", "--value", "8,6,8", "--easing", "easeOut", "--json"],
        workDir,
      ).status,
    ).toBe(0);
    expect(
      runCli(
        ["kf", "set", sceneFile, "camera.fov", "--frame", "30", "--value", "65", "--easing", "easeIn", "--json"],
        workDir,
      ).status,
    ).toBe(0);

    // 2. Start serve on ephemeral port 0
    serverHandle = await startServeServer({
      filePath: sceneFile,
      host: "127.0.0.1",
      port: 0,
      uiDistDir,
    });

    let rev = serverHandle.revision;

    // 3. Apply GUI-equivalent POST /api/ops sequence
    const applyOk = async (op: Operation): Promise<OpsSuccessBody> => {
      const res = await postOp(serverHandle!.url, rev, op, "test-gui-client");
      expect(res.status).toBe(200);
      const body = (await res.json()) as OpsSuccessBody;
      expect(body.ok).toBe(true);
      rev = body.revision;
      return body;
    };

    await applyOk({ type: "block.set", pos: [2, 2, 2], blockId: "minecraft:gold_block" });
    await applyOk({ type: "block.remove", pos: [-2, 1, 3] });

    await applyOk({
      type: "kf.set",
      targetPath: "steve.rightArm.rot",
      frame: 20,
      value: [-45, 0, 10],
      easing: "easeInOut",
    });

    // Atomic batch keyframe move (20 -> 40)
    await applyOk({
      type: "batch",
      ops: [
        { type: "kf.remove", targetPath: "steve.rightArm.rot", frame: 20 },
        {
          type: "kf.set",
          targetPath: "steve.rightArm.rot",
          frame: 40,
          value: [-45, 0, 10],
          easing: "easeInOut",
        },
      ],
    });

    await applyOk({ type: "kf.remove", targetPath: "camera.fov", frame: 30 });
    await applyOk({
      type: "camera.setDefault",
      pos: [10, 7, 10],
      target: [0, 1, 0],
      fov: 55,
    });

    // Undo/redo inverse sequence
    const forwardBlockOp: Operation = {
      type: "block.set",
      pos: [5, 0, -5],
      blockId: "minecraft:emerald_block",
    };
    const inverseBlockOp: Operation = {
      type: "block.remove",
      pos: [5, 0, -5],
    };
    const afterPlace = await applyOk(forwardBlockOp);
    expect(afterPlace.scene.world.storage.blocks.some(([x, y, z]) => x === 5 && y === 0 && z === -5)).toBe(true);

    const afterUndo = await applyOk(inverseBlockOp);
    expect(afterUndo.scene.world.storage.blocks.some(([x, y, z]) => x === 5 && y === 0 && z === -5)).toBe(false);

    const afterRedo = await applyOk(forwardBlockOp);
    expect(afterRedo.scene.world.storage.blocks.some(([x, y, z]) => x === 5 && y === 0 && z === -5)).toBe(true);

    const finalRevision = rev;
    const finalScene = afterRedo.scene;

    // 4. Close serve
    await serverHandle.close();
    serverHandle = null;

    // 5. CLI validate --json
    const validateRes = runCli(["validate", sceneFile, "--json"], workDir);
    expect(validateRes.status).toBe(0);
    const validateJson = parseJsonStdout<{ ok: boolean; valid: boolean; issues: unknown[] }>(validateRes);
    expect(validateJson.ok).toBe(true);
    expect(validateJson.valid).toBe(true);
    expect(validateJson.issues).toHaveLength(0);

    // 6. CLI eval --frame ... --json matches core.evaluateScene verbatim across multiple frames
    const diskScene = JSON.parse(await readFile(sceneFile, "utf8")) as Scene;
    for (const frame of [0, 15, 30, 40, 60, 120]) {
      const evalRes = runCli(["eval", sceneFile, "--frame", String(frame), "--json"], workDir);
      expect(evalRes.status).toBe(0);
      const evalJson = parseJsonStdout<{ ok: boolean; evaluated: ReturnType<typeof evaluateScene> }>(evalRes);
      expect(evalJson.ok).toBe(true);
      expect(evalJson.evaluated).toEqual(JSON.parse(JSON.stringify(evaluateScene(diskScene, frame))));
    }

    // 7. Deterministic palette (stable insertion order), tracks, and ascending keyframes
    expect(diskScene.world.palette.map((p) => p.id)).toEqual([
      "minecraft:air",
      "minecraft:stone",
      "minecraft:obsidian",
      "minecraft:diamond_block",
      "minecraft:gold_block",
      "minecraft:emerald_block",
    ]);

    expect(diskScene.tracks.map((t) => t.targetPath)).toEqual([
      "steve.root.pos",
      "camera.pos",
      "steve.rightArm.rot",
    ]);
    for (const track of diskScene.tracks) {
      const frames = track.keyframes.map((kf) => kf.frame);
      for (let i = 1; i < frames.length; i += 1) {
        expect(frames[i]!).toBeGreaterThan(frames[i - 1]!);
      }
    }

    // 8. Reopen serve on the same file and verify identical revision & scene
    serverHandle = await startServeServer({
      filePath: sceneFile,
      host: "127.0.0.1",
      port: 0,
      uiDistDir,
    });
    expect(serverHandle.revision).toBe(finalRevision);

    const sceneRes = await fetch(`${serverHandle.url}/api/scene`);
    expect(sceneRes.status).toBe(200);
    const reopened = (await sceneRes.json()) as { revision: string; scene: Scene };
    expect(reopened.revision).toBe(finalRevision);
    expect(reopened.scene).toEqual(finalScene);
  });

  it("enforces 409 conflicts, concurrent POST serialization, invalid JSON recovery, and input rejections without writes", async () => {
    expect(runCli(["scene", "init", sceneFile, "--json"], workDir).status).toBe(0);

    serverHandle = await startServeServer({
      filePath: sceneFile,
      host: "127.0.0.1",
      port: 0,
      uiDistDir,
      watchDebounceMs: 40,
    });

    const wsUrl = serverHandle.url.replace("http://", "ws://") + "/ws";
    const client = await connectWs(wsUrl);
    try {
      const hello = await client.nextMessage();
      expect(hello.type).toBe("hello");
      const initialRev = hello.revision!;

      // 1. External CLI edit -> Live Reload -> stale baseRevision gets 409 with zero disk write
      expect(
        runCli(["block", "set", sceneFile, "0", "0", "0", "minecraft:stone", "--json"], workDir).status,
      ).toBe(0);
      const extMsg = await client.waitFor((m) => m.type === "scene" && m.source === "external");
      const afterExtRev = extMsg.revision!;
      expect(afterExtRev).not.toBe(initialRev);

      const diskBeforeConflict = await readFile(sceneFile, "utf8");
      const staleRes = await postOp(serverHandle.url, initialRev, {
        type: "block.set",
        pos: [9, 9, 9],
        blockId: "minecraft:obsidian",
      });
      expect(staleRes.status).toBe(409);
      const staleBody = (await staleRes.json()) as OpsConflictBody;
      expect(staleBody.ok).toBe(false);
      expect(staleBody.revision).toBe(afterExtRev);
      expect(staleBody.scene).toEqual(extMsg.scene);
      expect(await readFile(sceneFile, "utf8")).toBe(diskBeforeConflict);

      // 2. Two concurrent POST /api/ops from the same baseRevision -> 1x 200, 1x 409, valid file on disk
      const [resA, resB] = await Promise.all([
        postOp(serverHandle.url, afterExtRev, {
          type: "block.set",
          pos: [1, 0, 0],
          blockId: "minecraft:gold_block",
        }, "client-A"),
        postOp(serverHandle.url, afterExtRev, {
          type: "block.set",
          pos: [2, 0, 0],
          blockId: "minecraft:diamond_block",
        }, "client-B"),
      ]);
      const statuses = [resA.status, resB.status].sort((a, b) => a - b);
      expect(statuses).toEqual([200, 409]);

      const winBody = (await (resA.status === 200 ? resA : resB).json()) as OpsSuccessBody;
      const loseBody = (await (resA.status === 409 ? resA : resB).json()) as OpsConflictBody;
      expect(loseBody.revision).toBe(winBody.revision);

      const afterRaceRaw = await readFile(sceneFile, "utf8");
      expect(sha256Hex(afterRaceRaw)).toBe(winBody.revision);
      expect(validateScene(JSON.parse(afterRaceRaw)).valid).toBe(true);

      const validRev = winBody.revision;

      // Verify WS echoed clientId on the winning API broadcast
      const apiMsg = await client.waitFor((m) => m.type === "scene" && m.revision === validRev);
      expect(apiMsg.source).toBe("api");
      expect(["client-A", "client-B"]).toContain(apiMsg.clientId);

      // 3. Invalid op (400), oversized body (413), path traversal (403/404) -> zero write
      const beforeRejectRaw = afterRaceRaw;

      const badOpRes = await postOp(serverHandle.url, validRev, {
        type: "block.set",
        pos: [0, 0, 0],
        blockId: "INVALID BLOCK ID",
      });
      expect(badOpRes.status).toBe(400);
      expect(await readFile(sceneFile, "utf8")).toBe(beforeRejectRaw);

      const hugeBody = JSON.stringify({
        baseRevision: validRev,
        op: { type: "block.set", pos: [0, 0, 0], blockId: "x".repeat(1_100_000) },
      });
      const hugeRes = await fetch(`${serverHandle.url}/api/ops`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: hugeBody,
      });
      expect(hugeRes.status).toBe(413);
      expect(await readFile(sceneFile, "utf8")).toBe(beforeRejectRaw);

      for (const path of ["/%2e%2e/secret.txt", "/../secret.txt", "/%5c../secret.txt"]) {
        const travRes = await fetch(`${serverHandle.url}${path}`);
        expect([403, 404]).toContain(travRes.status);
        expect(await travRes.text()).not.toContain("TOP_SECRET_PHASE5");
      }

      // 4. Invalid JSON on disk -> WS error + server stays alive + keeps last valid scene -> recovery
      await writeFile(sceneFile, "{ not valid json", "utf8");
      const errMsg = await client.waitFor((m) => m.type === "error");
      expect(errMsg.revision).toBe(validRev);

      const stillAlive = await fetch(`${serverHandle.url}/api/scene`);
      expect(stillAlive.status).toBe(200);
      const retained = (await stillAlive.json()) as { revision: string; scene: Scene };
      expect(retained.revision).toBe(validRev);
      expect(retained.scene).toEqual(winBody.scene);

      // Restore exact valid bytes -> must emit WS recovery scene
      await writeFile(sceneFile, beforeRejectRaw, "utf8");
      const recovered = await client.waitFor((m) => m.type === "scene" && m.source === "external");
      expect(recovered.revision).toBe(validRev);
    } finally {
      await client.close();
    }
  });

  it("coalesces 50 consecutive external file writes via Live Reload and reaches exact final revision", async () => {
    expect(runCli(["scene", "init", sceneFile, "--json"], workDir).status).toBe(0);
    const debounceMs = 80;

    serverHandle = await startServeServer({
      filePath: sceneFile,
      host: "127.0.0.1",
      port: 0,
      uiDistDir,
      watchDebounceMs: debounceMs,
    });

    const wsUrl = serverHandle.url.replace("http://", "ws://") + "/ws";
    const client = await connectWs(wsUrl);
    try {
      const hello = await client.nextMessage();
      expect(hello.type).toBe("hello");

      let scene = hello.scene!;
      for (let i = 0; i < 50; i += 1) {
        const applied = applyOp(scene, {
          type: "block.set",
          pos: [i, 0, 0],
          blockId: i % 2 === 0 ? "minecraft:stone" : "minecraft:oak_planks",
        });
        if (!applied.ok) {
          throw new Error(applied.error);
        }
        scene = applied.scene;
        await writeSceneFileAtomic(sceneFile, scene);
      }

      const lastWriteDoneMs = performance.now();
      const finalRaw = await readFile(sceneFile, "utf8");
      const expectedFinalRevision = sha256Hex(finalRaw);

      const finalMsg = await client.waitFor(
        (m) => m.type === "scene" && m.revision === expectedFinalRevision,
        4000,
      );
      const finalUpdateLatencyMs = Math.round(performance.now() - lastWriteDoneMs);

      const externalUpdates = client.received.filter(
        (m) => m.type === "scene" && m.source === "external",
      );
      console.log(
        `[Phase 5 Live Reload 50-write burst] coalescedBroadcasts=${externalUpdates.length}/50, finalUpdateLatency=${finalUpdateLatencyMs}ms (debounce=${debounceMs}ms)`,
      );

      expect(finalMsg.revision).toBe(expectedFinalRevision);
      expect(finalMsg.scene?.world.storage.blocks.length).toBe(50);
      expect(externalUpdates.length).toBeGreaterThanOrEqual(1);
      expect(externalUpdates.length).toBeLessThanOrEqual(50);
      expect(finalUpdateLatencyMs).toBeLessThan(1000);

      const sceneRes = await fetch(`${serverHandle.url}/api/scene`);
      expect(sceneRes.status).toBe(200);
      const apiScene = (await sceneRes.json()) as { revision: string; scene: Scene };
      expect(apiScene.revision).toBe(expectedFinalRevision);
      expect(apiScene.scene).toEqual(scene);
    } finally {
      await client.close();
    }
  });
});

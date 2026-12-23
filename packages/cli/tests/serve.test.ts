import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyOp,
  createDefaultScene,
  type Operation,
  type Scene,
} from "@minecraft-animation-engine/core";
import WebSocket from "ws";
import { CliError, writeSceneFileAtomic } from "../src/io.js";
import { startServeServer, type ServeServerHandle } from "../src/serve.js";

interface WsMsg {
  type: string;
  source?: string;
  file?: string;
  revision?: string;
  scene?: Scene;
  message?: string;
  details?: string[];
}

function rawHttpGet(
  port: number,
  path: string,
  headers: Record<string, string>,
): Promise<{ status: number; body: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const req = httpRequest(
      { host: "127.0.0.1", port, path, method: "GET", headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolvePromise({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", rejectPromise);
    req.end();
  });
}

function postOversizedBody(
  port: number,
  requestHeaders: Record<string, string>,
  body: string,
  chunkSize?: number,
): Promise<{
  status: number;
  body: string;
  connection: string | undefined;
  socketClosed: boolean;
}> {
  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    let responseEnded = false;
    let requestClosed = false;
    let status = 0;
    let connection: string | undefined;
    const chunks: Buffer[] = [];

    const finish = (): void => {
      if (settled || !responseEnded || !requestClosed) return;
      settled = true;
      resolvePromise({
        status,
        body: Buffer.concat(chunks).toString("utf8"),
        connection,
        socketClosed: requestClosed,
      });
    };

    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path: "/api/ops",
        method: "POST",
        headers: requestHeaders,
      },
      (res) => {
        status = res.statusCode ?? 0;
        connection = res.headers.connection;
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          responseEnded = true;
          finish();
        });
      },
    );

    req.on("error", (err) => {
      if (responseEnded) {
        requestClosed = true;
        finish();
        return;
      }
      if (settled) return;
      settled = true;
      rejectPromise(err);
    });
    req.on("close", () => {
      requestClosed = true;
      finish();
    });

    if (chunkSize === undefined) {
      req.end(body, "utf8");
    } else {
      for (let offset = 0; offset < body.length; offset += chunkSize) {
        req.write(body.slice(offset, offset + chunkSize), "utf8");
      }
      req.end();
    }
  });
}

function connectWs(wsUrl: string): Promise<{
  ws: WebSocket;
  nextMessage: (timeoutMs?: number) => Promise<WsMsg>;
  close: () => Promise<void>;
}> {
  return new Promise((resolvePromise, rejectPromise) => {
    const ws = new WebSocket(wsUrl);
    const queue: WsMsg[] = [];
    const waiters: Array<(msg: WsMsg) => void> = [];

    ws.on("message", (data) => {
      const parsed = JSON.parse(data.toString("utf8")) as WsMsg;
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
      resolvePromise({ ws, nextMessage, close });
    });
    ws.once("error", (err) => {
      rejectPromise(err);
    });
  });
}

describe("mc-anim serve HTTP/WS server and Live Reload", () => {
  let workDir: string;
  let uiDistDir: string;
  let sceneFile: string;
  let serverHandle: ServeServerHandle | null = null;

  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), "mc-anim-serve-test-"));
    uiDistDir = join(workDir, "ui-dist");
    sceneFile = join(workDir, "scene.json");

    // Write a secret sibling file outside uiDistDir to test path traversal protection
    await writeFile(join(workDir, "secret.txt"), "TOP_SECRET", "utf8");

    // Create minimal built UI directory
    const { mkdir } = await import("node:fs/promises");
    await mkdir(uiDistDir, { recursive: true });
    await writeFile(
      join(uiDistDir, "index.html"),
      "<!doctype html><html><body>mc-anim-ui</body></html>",
      "utf8",
    );
    await writeFile(join(uiDistDir, "app.js"), "console.log('ok');", "utf8");

    await writeSceneFileAtomic(sceneFile, createDefaultScene());
  });

  afterEach(async () => {
    if (serverHandle !== null) {
      await serverHandle.close();
      serverHandle = null;
    }
    await rm(workDir, { recursive: true, force: true });
  });

  it("rejects startup on missing or corrupted scene files with CliError", async () => {
    await expect(
      startServeServer({
        filePath: join(workDir, "does-not-exist.json"),
        host: "127.0.0.1",
        port: 0,
        uiDistDir,
      }),
    ).rejects.toBeInstanceOf(CliError);

    const badFile = join(workDir, "broken.json");
    await writeFile(badFile, "{ invalid json", "utf8");
    await expect(
      startServeServer({
        filePath: badFile,
        host: "127.0.0.1",
        port: 0,
        uiDistDir,
      }),
    ).rejects.toBeInstanceOf(CliError);
  });

  it("serves /api/health, /api/scene, static UI, and blocks path traversal without wide CORS", async () => {
    serverHandle = await startServeServer({
      filePath: sceneFile,
      host: "127.0.0.1",
      port: 0,
      uiDistDir,
    });

    const healthRes = await fetch(`${serverHandle.url}/api/health`);
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get("access-control-allow-origin")).toBeNull();
    const health = (await healthRes.json()) as {
      ok: boolean;
      status: string;
      file: string;
      revision: string;
    };
    expect(health.ok).toBe(true);
    expect(health.status).toBe("ok");
    expect(health.file).toBe("scene.json");
    expect(health.revision).toMatch(/^[a-f0-9]{64}$/);

    const sceneRes = await fetch(`${serverHandle.url}/api/scene`);
    expect(sceneRes.status).toBe(200);
    const scenePayload = (await sceneRes.json()) as {
      ok: boolean;
      revision: string;
      scene: Scene;
    };
    expect(scenePayload.ok).toBe(true);
    expect(scenePayload.revision).toBe(health.revision);
    expect(scenePayload.scene.schemaVersion).toBe(1);

    // Static UI
    const indexRes = await fetch(`${serverHandle.url}/`);
    expect(indexRes.status).toBe(200);
    expect(await indexRes.text()).toContain("mc-anim-ui");

    // Path traversal attempts (raw and URL-encoded)
    const trav1 = await fetch(`${serverHandle.url}/%2e%2e/secret.txt`);
    expect([403, 404]).toContain(trav1.status);
    expect(await trav1.text()).not.toContain("TOP_SECRET");

    const trav2 = await fetch(`${serverHandle.url}/../secret.txt`);
    expect([403, 404]).toContain(trav2.status);
    expect(await trav2.text()).not.toContain("TOP_SECRET");
  });

  it("rejects oversized fixed-length and chunked POST /api/ops bodies with a readable 413, closes the connection, and stays healthy", async () => {
    serverHandle = await startServeServer({
      filePath: sceneFile,
      host: "127.0.0.1",
      port: 0,
      uiDistDir,
    });

    const diskBefore = await readFile(sceneFile, "utf8");
    const hugeBody = `{"baseRevision":"x","op":{"type":"block.set","pos":[0,0,0],"blockId":"${"a".repeat(1_100_000)}"}}`;

    // Fixed Content-Length over 1 MiB is rejected early without buffering the body.
    const fixed = await postOversizedBody(
      serverHandle.port,
      {
        "Content-Type": "application/json",
        "Content-Length": String(Buffer.byteLength(hugeBody, "utf8")),
      },
      hugeBody,
    );
    expect(fixed.status).toBe(413);
    expect(fixed.connection).toBe("close");
    expect(fixed.socketClosed).toBe(true);
    const fixedJson = JSON.parse(fixed.body) as { ok: boolean; error: string };
    expect(fixedJson.ok).toBe(false);
    expect(fixedJson.error).toContain("exceeds maximum allowed size");

    // Chunked streaming body over 1 MiB is rejected while reading chunks.
    const chunked = await postOversizedBody(
      serverHandle.port,
      {
        "Content-Type": "application/json",
        "Transfer-Encoding": "chunked",
      },
      hugeBody,
      16_384,
    );
    expect(chunked.status).toBe(413);
    expect(chunked.connection).toBe("close");
    expect(chunked.socketClosed).toBe(true);
    const chunkedJson = JSON.parse(chunked.body) as { ok: boolean; error: string };
    expect(chunkedJson.ok).toBe(false);
    expect(chunkedJson.error).toContain("exceeds maximum allowed size");

    // Disk state is untouched and the server remains healthy afterward.
    expect(await readFile(sceneFile, "utf8")).toBe(diskBefore);
    const health = await rawHttpGet(serverHandle.port, "/api/health", {});
    expect(health.status).toBe(200);
    const scene = await rawHttpGet(serverHandle.port, "/api/scene", {});
    expect(scene.status).toBe(200);
  }, 5000);

  it("applies POST /api/ops, enforces 409 conflict, 400 invalid op, 413 oversized body, and broadcasts over /ws", async () => {
    serverHandle = await startServeServer({
      filePath: sceneFile,
      host: "127.0.0.1",
      port: 0,
      uiDistDir,
    });

    const wsUrl = serverHandle.url.replace("http://", "ws://") + "/ws";
    const client = await connectWs(wsUrl);
    try {
      const hello = await client.nextMessage();
      expect(hello.type).toBe("hello");
      expect(hello.revision).toBe(serverHandle.revision);

      // 1. Valid POST /api/ops
      const op: Operation = {
        type: "block.set",
        pos: [1, 0, -2],
        blockId: "minecraft:diamond_block",
      };
      const okRes = await fetch(`${serverHandle.url}/api/ops`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseRevision: hello.revision, op }),
      });
      expect(okRes.status).toBe(200);
      const okBody = (await okRes.json()) as {
        ok: boolean;
        revision: string;
        scene: Scene;
      };
      expect(okBody.ok).toBe(true);
      expect(okBody.revision).not.toBe(hello.revision);
      expect(okBody.scene.world.storage.blocks.length).toBe(1);

      // Broadcast received on /ws
      const wsUpdate = await client.nextMessage();
      expect(wsUpdate.type).toBe("scene");
      expect(wsUpdate.source).toBe("api");
      expect(wsUpdate.revision).toBe(okBody.revision);

      // Disk file updated
      const diskRaw = await readFile(sceneFile, "utf8");
      expect(diskRaw).toContain("minecraft:diamond_block");

      // 2. Stale baseRevision -> 409 Conflict without writing
      const conflictRes = await fetch(`${serverHandle.url}/api/ops`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseRevision: hello.revision, // stale!
          op: { type: "block.set", pos: [2, 0, 0], blockId: "minecraft:stone" },
        }),
      });
      expect(conflictRes.status).toBe(409);
      const conflictBody = (await conflictRes.json()) as {
        ok: boolean;
        revision: string;
        scene: Scene;
      };
      expect(conflictBody.ok).toBe(false);
      expect(conflictBody.revision).toBe(okBody.revision);
      expect(conflictBody.scene.world.storage.blocks.length).toBe(1);

      // 3. Invalid op -> 400 without writing
      const invalidRes = await fetch(`${serverHandle.url}/api/ops`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseRevision: okBody.revision,
          op: { type: "block.set", pos: [0, 0, 0], blockId: "NOT VALID BLOCK" },
        }),
      });
      expect(invalidRes.status).toBe(400);

      // 4. Oversized body (> 1 MiB) -> 413
      const hugePayload = JSON.stringify({
        baseRevision: okBody.revision,
        op: { type: "block.set", pos: [0, 0, 0], blockId: "a".repeat(1_100_000) },
      });
      const tooLargeRes = await fetch(`${serverHandle.url}/api/ops`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: hugePayload,
      });
      expect(tooLargeRes.status).toBe(413);
    } finally {
      await client.close();
    }
  });

  it("detects external atomic file writes via Live Reload and measures latency", async () => {
    serverHandle = await startServeServer({
      filePath: sceneFile,
      host: "127.0.0.1",
      port: 0,
      uiDistDir,
      watchDebounceMs: 80,
    });

    const wsUrl = serverHandle.url.replace("http://", "ws://") + "/ws";
    const client = await connectWs(wsUrl);
    try {
      const hello = await client.nextMessage();
      expect(hello.type).toBe("hello");

      const currentScene = hello.scene!;
      const applied = applyOp(currentScene, {
        type: "block.set",
        pos: [0, -1, 0],
        blockId: "minecraft:gold_block",
      });
      if (!applied.ok) throw new Error(applied.error);

      const startMs = performance.now();
      await writeSceneFileAtomic(sceneFile, applied.scene);
      const update = await client.nextMessage(2000);
      const latencyMs = Math.round(performance.now() - startMs);

      console.log(`[Live Reload measured latency] ${latencyMs}ms (debounce=80ms)`);

      expect(update.type).toBe("scene");
      expect(update.source).toBe("external");
      expect(update.revision).not.toBe(hello.revision);
      expect(update.scene?.world.storage.blocks.length).toBe(1);
      expect(latencyMs).toBeLessThan(1000);
    } finally {
      await client.close();
    }
  });

  it("rejects non-local Host, cross-origin requests, non-JSON POSTs, and cross-origin WS upgrades", async () => {
    serverHandle = await startServeServer({
      filePath: sceneFile,
      host: "127.0.0.1",
      port: 0,
      uiDistDir,
    });

    // DNS-rebinding style Host header is rejected.
    const rebindingHost = await rawHttpGet(serverHandle.port, "/api/health", {
      Host: "evil.example",
    });
    expect(rebindingHost.status).toBe(403);

    // Host port must match the bound server port.
    const wrongPortHost = await rawHttpGet(serverHandle.port, "/api/health", {
      Host: `127.0.0.1:${serverHandle.port + 1}`,
    });
    expect(wrongPortHost.status).toBe(403);

    // Same-origin browser Origin is accepted.
    const sameOrigin = await fetch(`${serverHandle.url}/api/health`, {
      headers: { Origin: serverHandle.url },
    });
    expect(sameOrigin.status).toBe(200);

    // Cross-origin Origin is rejected for API and static requests.
    const crossOriginApi = await fetch(`${serverHandle.url}/api/scene`, {
      headers: { Origin: "http://evil.example" },
    });
    expect(crossOriginApi.status).toBe(403);
    const crossOriginStatic = await fetch(`${serverHandle.url}/`, {
      headers: { Origin: "http://evil.example" },
    });
    expect(crossOriginStatic.status).toBe(403);

    // Simple-request text/plain POST cannot mutate the scene.
    const before = await readFile(sceneFile, "utf8");
    const plainRes = await fetch(`${serverHandle.url}/api/ops`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({
        baseRevision: serverHandle.revision,
        op: { type: "block.remove", pos: [0, 0, 0] },
      }),
    });
    expect(plainRes.status).toBe(415);
    expect(await readFile(sceneFile, "utf8")).toBe(before);

    // WebSocket upgrade with a cross-origin Origin is destroyed.
    const wsUrl = serverHandle.url.replace("http://", "ws://") + "/ws";
    const wsOpened = await new Promise<boolean>((resolvePromise) => {
      const ws = new WebSocket(wsUrl, { origin: "http://evil.example" });
      let settled = false;
      const finish = (opened: boolean): void => {
        if (settled) return;
        settled = true;
        resolvePromise(opened);
      };
      ws.once("open", () => {
        ws.close();
        finish(true);
      });
      ws.once("error", () => finish(false));
      ws.once("close", () => finish(false));
    });
    expect(wsOpened).toBe(false);

    // Same-origin Origin over WebSocket is accepted and receives hello.
    const goodWs = await new Promise<boolean>((resolvePromise) => {
      const ws = new WebSocket(wsUrl, { origin: serverHandle.url });
      let settled = false;
      const finish = (ok: boolean): void => {
        if (settled) return;
        settled = true;
        if (ok) ws.close();
        resolvePromise(ok);
      };
      ws.once("message", (data) => {
        const msg = JSON.parse(data.toString("utf8")) as { type?: string };
        finish(msg.type === "hello");
      });
      ws.once("error", () => finish(false));
    });
    expect(goodWs).toBe(true);
  });

  it("reloads an external revert to a previously API-written revision", async () => {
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

      const postOp = async (
        baseRevision: string,
        op: Operation,
      ): Promise<{ ok: boolean; revision: string; scene: Scene }> => {
        const res = await fetch(`${serverHandle!.url}/api/ops`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ baseRevision, op }),
        });
        expect(res.status).toBe(200);
        return (await res.json()) as { ok: boolean; revision: string; scene: Scene };
      };

      const first = await postOp(hello.revision!, {
        type: "block.set",
        pos: [0, 0, 0],
        blockId: "minecraft:stone",
      });
      const firstBroadcast = await client.nextMessage();
      expect(firstBroadcast.type).toBe("scene");
      expect(firstBroadcast.source).toBe("api");
      expect(firstBroadcast.revision).toBe(first.revision);

      const second = await postOp(first.revision, {
        type: "block.set",
        pos: [1, 0, 0],
        blockId: "minecraft:stone",
      });
      const secondBroadcast = await client.nextMessage();
      expect(secondBroadcast.type).toBe("scene");
      expect(secondBroadcast.revision).toBe(second.revision);

      // External writer restores the exact bytes of the earlier API revision.
      await writeSceneFileAtomic(sceneFile, first.scene);
      const reverted = await client.nextMessage(2000);
      expect(reverted.type).toBe("scene");
      expect(reverted.source).toBe("external");
      expect(reverted.revision).toBe(first.revision);
      expect(reverted.scene).toEqual(first.scene);

      const sceneRes = await fetch(`${serverHandle.url}/api/scene`);
      expect(sceneRes.status).toBe(200);
      const current = (await sceneRes.json()) as { revision: string; scene: Scene };
      expect(current.revision).toBe(first.revision);
      expect(current.scene.world.storage.blocks.length).toBe(1);
    } finally {
      await client.close();
    }
  });

  it("refuses to overwrite an external disk write the debounced watcher has not processed yet", async () => {
    serverHandle = await startServeServer({
      filePath: sceneFile,
      host: "127.0.0.1",
      port: 0,
      uiDistDir,
      watchDebounceMs: 10_000,
    });

    const wsUrl = serverHandle.url.replace("http://", "ws://") + "/ws";
    const client = await connectWs(wsUrl);
    try {
      const hello = await client.nextMessage();
      expect(hello.type).toBe("hello");
      const externalApplied = applyOp(hello.scene!, {
        type: "block.set",
        pos: [6, 0, 6],
        blockId: "minecraft:gold_block",
      });
      expect(externalApplied.ok).toBe(true);
      if (!externalApplied.ok) return;

      // External writer updates disk; debounce is 10s, so the watcher cannot have run.
      await writeSceneFileAtomic(sceneFile, externalApplied.scene);

      const res = await fetch(`${serverHandle.url}/api/ops`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseRevision: hello.revision,
          op: { type: "block.set", pos: [2, 0, 2], blockId: "minecraft:dirt" },
        }),
      });
      expect(res.status).toBe(409);
      const conflict = (await res.json()) as { revision: string; scene: Scene };
      expect(conflict.revision).not.toBe(hello.revision);
      expect(conflict.scene).toEqual(externalApplied.scene);

      // External scene was adopted and the attempted op was not written to disk.
      const currentRes = await fetch(`${serverHandle.url}/api/scene`);
      const current = (await currentRes.json()) as { revision: string; scene: Scene };
      expect(current.revision).toBe(conflict.revision);
      expect(current.scene).toEqual(externalApplied.scene);
      const disk = JSON.parse(await readFile(sceneFile, "utf8")) as Scene;
      expect(disk).toEqual(externalApplied.scene);

      const externalMsg = await client.nextMessage(2000);
      expect(externalMsg.type).toBe("scene");
      expect(externalMsg.source).toBe("external");
      expect(externalMsg.revision).toBe(conflict.revision);
    } finally {
      await client.close();
    }
  });

  it("broadcasts non-fatal error on corrupted external write, retains last valid scene, and recovers when fixed", async () => {
    serverHandle = await startServeServer({
      filePath: sceneFile,
      host: "127.0.0.1",
      port: 0,
      uiDistDir,
      watchDebounceMs: 60,
    });

    const wsUrl = serverHandle.url.replace("http://", "ws://") + "/ws";
    const client = await connectWs(wsUrl);
    try {
      const hello = await client.nextMessage();
      expect(hello.type).toBe("hello");
      const validRaw = await readFile(sceneFile, "utf8");

      // Corrupt the file externally
      await writeFile(sceneFile, "{ broken json !!!", "utf8");
      const errMsg = await client.nextMessage(2000);
      expect(errMsg.type).toBe("error");
      expect(errMsg.revision).toBe(hello.revision);

      // Server must still serve the last valid scene
      const sceneRes = await fetch(`${serverHandle.url}/api/scene`);
      expect(sceneRes.status).toBe(200);
      const sceneJson = (await sceneRes.json()) as { revision: string };
      expect(sceneJson.revision).toBe(hello.revision);

      // Restore the exact previous valid bytes -> must STILL broadcast recovery `scene`
      await writeFile(sceneFile, validRaw, "utf8");
      const recovered = await client.nextMessage(2000);
      expect(recovered.type).toBe("scene");
      expect(recovered.source).toBe("external");
      expect(recovered.revision).toBe(hello.revision);
    } finally {
      await client.close();
    }
  });
});

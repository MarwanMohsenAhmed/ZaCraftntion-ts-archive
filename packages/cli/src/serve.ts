import { createHash } from "node:crypto";
import { watch, type FSWatcher } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { basename, dirname, extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyOp,
  validateScene,
  type Operation,
  type Scene,
} from "@minecraft-animation-engine/core";
import { WebSocket, WebSocketServer } from "ws";
import {
  CliError,
  formatSceneJson,
  formatValidationIssue,
  readSceneFile,
  writeSceneFileAtomic,
} from "./io.js";

export const DEFAULT_SERVE_HOST = "127.0.0.1";
export const DEFAULT_SERVE_PORT = 4173;
const DEFAULT_WATCH_DEBOUNCE_MS = 80;
const MAX_OPS_BODY_BYTES = 1_048_576; // 1 MiB
const WATCH_READ_MAX_RETRIES = 4;
const WATCH_READ_RETRY_DELAY_MS = 25;

const MIME_TYPES: Readonly<Record<string, string>> = {
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json; charset=utf-8",
  ".ico": "image/x-icon",
  ".map": "application/json; charset=utf-8",
};

const TRANSIENT_READ_CODES = new Set(["ENOENT", "EBUSY", "EACCES", "EPERM"]);

export interface ServeServerOptions {
  /** Path to the scene JSON file to serve and watch. */
  filePath: string;
  /** Interface host to bind. Defaults to "127.0.0.1". */
  host?: string;
  /** Port to bind. Use 0 for an OS-assigned ephemeral port. Defaults to 4173. */
  port?: number;
  /** Override path to the built UI static directory (`ui/dist`). */
  uiDistDir?: string;
  /** Debounce window in milliseconds for filesystem watch events. Defaults to 80. */
  watchDebounceMs?: number;
}

export interface ServeServerHandle {
  url: string;
  host: string;
  port: number;
  file: string;
  revision: string;
  close: () => Promise<void>;
}

type WsMessage =
  | {
      type: "hello";
      file: string;
      revision: string;
      scene: Scene;
    }
  | {
      type: "scene";
      source: "api" | "external";
      file: string;
      revision: string;
      scene: Scene;
      clientId?: string;
    }
  | {
      type: "error";
      file: string;
      revision: string;
      message: string;
      details: string[];
    };

interface OpsRequestBody {
  baseRevision: string;
  op: Operation;
  clientId?: string;
}

class PayloadTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`Request body exceeds maximum allowed size of ${maxBytes} bytes.`);
    this.name = "PayloadTooLargeError";
  }
}

function sha256Hex(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function defaultUiDistDir(): string {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  return resolve(currentDir, "../../ui/dist");
}

function formatHostForUrl(host: string): string {
  if (host.includes(":") && !host.startsWith("[")) {
    return `[${host}]`;
  }
  return host;
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  payload: unknown,
  extraHeaders?: Record<string, string>,
): void {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body, "utf8"),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  });
  res.end(body);
}

function sendText(
  res: ServerResponse,
  statusCode: number,
  body: string,
  contentType = "text/plain; charset=utf-8",
): void {
  res.writeHead(statusCode, {
    "Content-Type": contentType,
    "Content-Length": Buffer.byteLength(body, "utf8"),
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseOpsBody(raw: string): OpsRequestBody | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!isPlainObject(parsed)) {
    return null;
  }
  if (typeof parsed["baseRevision"] !== "string") {
    return null;
  }
  if (!isPlainObject(parsed["op"])) {
    return null;
  }

  const rawClientId = parsed["clientId"];
  const clientId =
    typeof rawClientId === "string" && rawClientId.length > 0 && rawClientId.length <= 128
      ? rawClientId
      : undefined;
  return {
    baseRevision: parsed["baseRevision"],
    op: parsed["op"] as unknown as Operation,
    ...(clientId !== undefined ? { clientId } : {}),
  };
}

function readRequestBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<string> {
  const contentLengthHeader = req.headers["content-length"];
  if (typeof contentLengthHeader === "string") {
    const declaredBytes = Number(contentLengthHeader);
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
      // Discard any body bytes the client still sends; the 413 response will
      // close the connection. Never buffer them.
      req.resume();
      return Promise.reject(new PayloadTooLargeError(maxBytes));
    }
  }

  return new Promise<string>((resolvePromise, rejectPromise) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const onData = (chunk: Buffer | string): void => {
      if (settled) {
        // Keep draining without retaining the oversized body in memory.
        return;
      }
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      totalBytes += buf.byteLength;
      if (totalBytes > maxBytes) {
        settled = true;
        rejectPromise(new PayloadTooLargeError(maxBytes));
        return;
      }
      chunks.push(buf);
    };

    const onEnd = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      resolvePromise(Buffer.concat(chunks).toString("utf8"));
    };

    const onError = (err: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      rejectPromise(err);
    };

    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
  });
}

function delay(ms: number): Promise<void> {
  return new Promise<void>((resolvePromise) => {
    setTimeout(resolvePromise, ms);
  });
}

function getErrnoCode(err: unknown): string | undefined {
  if (typeof err === "object" && err !== null && "code" in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

async function readRawFileWithRetry(filePath: string): Promise<string> {
  let lastError: unknown;
  for (let attempt = 0; attempt < WATCH_READ_MAX_RETRIES; attempt += 1) {
    try {
      return await readFile(filePath, "utf8");
    } catch (err) {
      lastError = err;
      const code = getErrnoCode(err);
      if (code === undefined || !TRANSIENT_READ_CODES.has(code)) {
        throw err;
      }
      if (attempt < WATCH_READ_MAX_RETRIES - 1) {
        await delay(WATCH_READ_RETRY_DELAY_MS);
      }
    }
  }
  throw lastError;
}

function isMatchingFileName(
  changedName: string | Buffer | null,
  targetFileName: string,
): boolean {
  if (changedName === null) {
    return true;
  }
  const name =
    typeof changedName === "string" ? changedName : changedName.toString("utf8");
  if (process.platform === "win32") {
    return name.toLowerCase() === targetFileName.toLowerCase();
  }
  return name === targetFileName;
}

function parseRequestUrl(reqUrl: string | undefined): URL | null {
  try {
    return new URL(reqUrl ?? "/", "http://localhost");
  } catch {
    return null;
  }
}

function normalizeHostnameForComparison(hostname: string): string {
  return hostname.toLowerCase().replace(/^\[/, "").replace(/\]$/, "");
}

function isIpLiteralHostname(hostname: string): boolean {
  const normalized = normalizeHostnameForComparison(hostname);
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(normalized)) {
    return normalized.split(".").every((part) => Number(part) <= 255);
  }
  return normalized.includes(":");
}

/**
 * Parses a Host header (hostname[:port]) into a normalized hostname and port.
 * Returns null for malformed values, credentials, paths, or query strings.
 */
function parseHostHeader(hostHeader: string): { hostname: string; port: number } | null {
  if (hostHeader.length === 0 || hostHeader.length > 255) {
    return null;
  }
  if (/[\s/@?#\\]/.test(hostHeader)) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(`http://${hostHeader}`);
  } catch {
    return null;
  }
  if (
    parsed.pathname !== "/" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    parsed.username !== "" ||
    parsed.password !== ""
  ) {
    return null;
  }
  const hostname = normalizeHostnameForComparison(parsed.hostname);
  if (hostname.length === 0) {
    return null;
  }
  const port = parsed.port === "" ? 80 : Number(parsed.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return null;
  }
  return { hostname, port };
}

/**
 * True when an `Origin` header (if present) is exactly same-origin with the request
 * Host header. Non-browser clients normally omit Origin and are unaffected.
 */
function isOriginSameAsHost(originHeader: string, hostHeader: string): boolean {
  if (originHeader === "null") {
    return false;
  }
  let originUrl: URL;
  try {
    originUrl = new URL(originHeader);
  } catch {
    return false;
  }
  if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") {
    return false;
  }
  if (
    originUrl.username !== "" ||
    originUrl.password !== "" ||
    originUrl.pathname !== "/" ||
    originUrl.search !== "" ||
    originUrl.hash !== ""
  ) {
    return false;
  }
  const hostParsed = parseHostHeader(hostHeader);
  if (hostParsed === null) {
    return false;
  }
  const originPort =
    originUrl.port === ""
      ? originUrl.protocol === "https:"
        ? 443
        : 80
      : Number(originUrl.port);
  return (
    normalizeHostnameForComparison(originUrl.hostname) === hostParsed.hostname &&
    originPort === hostParsed.port
  );
}

export async function startServeServer(
  options: ServeServerOptions,
): Promise<ServeServerHandle> {
  const host = options.host ?? DEFAULT_SERVE_HOST;
  const requestedPort = options.port ?? DEFAULT_SERVE_PORT;
  const watchDebounceMs = options.watchDebounceMs ?? DEFAULT_WATCH_DEBOUNCE_MS;
  const resolvedFile = resolve(options.filePath);
  const resolvedUiDistDir = resolve(options.uiDistDir ?? defaultUiDistDir());
  const fileName = basename(resolvedFile);
  const parentDir = dirname(resolvedFile);

  // 1. Validate scene file BEFORE opening the server.
  let lastValidScene: Scene;
  let initialRaw: string;
  try {
    lastValidScene = await readSceneFile(resolvedFile);
    initialRaw = await readFile(resolvedFile, "utf8");
  } catch (err) {
    if (err instanceof CliError) {
      throw err;
    }
    const message = err instanceof Error ? err.message : String(err);
    throw new CliError(`Failed to read scene file "${resolvedFile}": ${message}`);
  }

  let lastValidRevision = sha256Hex(initialRaw);
  let hasExternalError = false;
  let isClosed = false;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let watcher: FSWatcher | null = null;
  let writeQueue: Promise<void> = Promise.resolve();
  let closePromise: Promise<void> | null = null;
  let boundPort = -1;
  const normalizedBindHost = normalizeHostnameForComparison(host);

  /**
   * DNS-rebinding guard: accept loopback names, IP literals, or the explicitly bound
   * hostname; reject arbitrary Host names on requests addressed to the daemon.
   */
  function isAllowedHostHeader(hostHeader: string): boolean {
    const parsedHost = parseHostHeader(hostHeader);
    if (parsedHost === null || boundPort < 0) {
      return false;
    }
    if (parsedHost.port !== boundPort) {
      return false;
    }
    return (
      parsedHost.hostname === "localhost" ||
      isIpLiteralHostname(parsedHost.hostname) ||
      parsedHost.hostname === normalizedBindHost
    );
  }

  function isRequestHostAndOriginAllowed(req: IncomingMessage): boolean {
    const hostHeader = req.headers.host;
    if (typeof hostHeader !== "string" || !isAllowedHostHeader(hostHeader)) {
      return false;
    }
    const originHeader = req.headers.origin;
    if (originHeader !== undefined && !isOriginSameAsHost(originHeader, hostHeader)) {
      return false;
    }
    return true;
  }

  const wss = new WebSocketServer({ noServer: true });

  function broadcast(message: WsMessage): void {
    const serialized = JSON.stringify(message);
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(serialized);
      }
    }
  }

  wss.on("connection", (socket: WebSocket) => {
    const hello: WsMessage = {
      type: "hello",
      file: fileName,
      revision: lastValidRevision,
      scene: lastValidScene,
    };
    socket.send(JSON.stringify(hello));
  });

  async function handleStaticRequest(
    req: IncomingMessage,
    res: ServerResponse,
    rawPathname: string,
  ): Promise<void> {
    if (req.method !== "GET" && req.method !== "HEAD") {
      sendText(res, 405, "Method Not Allowed");
      return;
    }

    // Check raw request URL for traversal attempts before URL normalization hides `..`
    const rawUrlPath = (req.url ?? "/").split("?")[0] ?? "/";
    if (
      rawUrlPath.includes("..") ||
      rawUrlPath.toLowerCase().includes("%2e%2e") ||
      rawUrlPath.includes("\\") ||
      rawUrlPath.toLowerCase().includes("%5c")
    ) {
      sendText(res, 403, "Forbidden");
      return;
    }

    let decodedPathname: string;
    try {
      decodedPathname = decodeURIComponent(rawPathname);
    } catch {
      sendText(res, 400, "Bad Request");
      return;
    }

    if (
      decodedPathname.includes("\0") ||
      rawPathname.includes("\0") ||
      decodedPathname.includes("..") ||
      decodedPathname.includes("\\")
    ) {
      sendText(res, 403, "Forbidden");
      return;
    }

    const requestRelPath =
      decodedPathname === "/" || decodedPathname === ""
        ? "index.html"
        : decodedPathname.replace(/^[/\\]+/, "");

    const targetPath = resolve(resolvedUiDistDir, requestRelPath);
    const relFromRoot = relative(resolvedUiDistDir, targetPath);

    if (relFromRoot.startsWith("..") || isAbsolute(relFromRoot)) {
      sendText(res, 403, "Forbidden");
      return;
    }

    if (requestRelPath === "index.html") {
      try {
        const indexStat = await stat(targetPath);
        if (!indexStat.isFile()) {
          sendText(
            res,
            503,
            "UI build not found (index.html is missing). Run `npm run build` first.",
          );
          return;
        }
      } catch {
        sendText(
          res,
          503,
          "UI build not found (`packages/ui/dist/index.html` is missing). Run `npm run build` first.",
        );
        return;
      }
    }

    let fileStat;
    try {
      fileStat = await stat(targetPath);
    } catch (err) {
      const code = getErrnoCode(err);
      if (code === "ENOENT" || code === "ENOTDIR") {
        try {
          await stat(resolve(resolvedUiDistDir, "index.html"));
        } catch {
          sendText(
            res,
            503,
            "UI build not found (`packages/ui/dist/index.html` is missing). Run `npm run build` first.",
          );
          return;
        }
        sendText(res, 404, "Not Found");
        return;
      }
      sendText(res, 500, "Internal Server Error");
      return;
    }

    if (!fileStat.isFile()) {
      sendText(res, 404, "Not Found");
      return;
    }

    const ext = extname(targetPath).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
    const cacheControl = ext === ".html" ? "no-cache" : "public, max-age=300";

    const data = await readFile(targetPath);
    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": data.byteLength,
      "Cache-Control": cacheControl,
      "X-Content-Type-Options": "nosniff",
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    res.end(data);
  }

  async function handlePostOps(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const contentType = req.headers["content-type"];
    const mimeType =
      typeof contentType === "string"
        ? contentType.split(";")[0]?.trim().toLowerCase()
        : undefined;
    if (mimeType !== "application/json") {
      sendJson(res, 415, {
        ok: false,
        error: "Unsupported Media Type: expected Content-Type application/json.",
      });
      return;
    }

    let rawBody: string;
    try {
      rawBody = await readRequestBody(req, MAX_OPS_BODY_BYTES);
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        // Discard any unread request bytes and close this connection after the
        // response flushes so an oversized upload cannot hang the socket.
        req.resume();
        sendJson(
          res,
          413,
          { ok: false, error: err.message },
          { Connection: "close" },
        );
        return;
      }
      sendJson(res, 400, { ok: false, error: "Failed to read request body" });
      return;
    }

    const parsed = parseOpsBody(rawBody);
    if (parsed === null) {
      sendJson(res, 400, {
        ok: false,
        error: "Malformed JSON body. Expected { baseRevision: string, op: Operation }.",
      });
      return;
    }

    const run = async (): Promise<void> => {
      // Reconcile any external disk write the debounced watcher has not processed yet;
      // otherwise this op would silently overwrite it before the watcher fires.
      const diskSync = await syncFromDisk();
      if (diskSync === "error") {
        sendJson(res, 409, {
          ok: false,
          error:
            "Scene file on disk changed externally and could not be loaded; refusing to overwrite it.",
          revision: lastValidRevision,
          scene: lastValidScene,
        });
        return;
      }
      if (parsed.baseRevision !== lastValidRevision) {
        sendJson(res, 409, {
          ok: false,
          error: "Revision conflict",
          revision: lastValidRevision,
          scene: lastValidScene,
        });
        return;
      }

      const opResult = applyOp(lastValidScene, parsed.op);
      if (!opResult.ok) {
        sendJson(res, 400, {
          ok: false,
          error: opResult.error,
          issues: opResult.issues ?? [],
        });
        return;
      }

      const formatted = formatSceneJson(opResult.scene);
      const nextRevision = sha256Hex(formatted);

      const previousScene = lastValidScene;
      const previousRevision = lastValidRevision;
      const previousHasExternalError = hasExternalError;

      // Update in-memory state BEFORE writing so the watcher ignores self-writes
      // (a watcher reload whose hash equals `lastValidRevision` is a self-write).
      lastValidScene = opResult.scene;
      lastValidRevision = nextRevision;
      hasExternalError = false;

      try {
        await writeSceneFileAtomic(resolvedFile, opResult.scene);
      } catch (err) {
        lastValidScene = previousScene;
        lastValidRevision = previousRevision;
        hasExternalError = previousHasExternalError;
        const message = err instanceof Error ? err.message : String(err);
        sendJson(res, 500, {
          ok: false,
          error: `Failed to write scene file: ${message}`,
        });
        return;
      }

      broadcast({
        type: "scene",
        source: "api",
        file: fileName,
        revision: nextRevision,
        scene: opResult.scene,
        ...(parsed.clientId !== undefined ? { clientId: parsed.clientId } : {}),
      });

      sendJson(res, 200, {
        ok: true,
        revision: nextRevision,
        scene: opResult.scene,
      });
    };

    const nextTask = writeQueue.then(run, run);
    writeQueue = nextTask.catch(() => {
      // Errors are handled inside `run`; keep the queue alive.
    });
    await nextTask;
  }

  async function handleRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const parsedUrl = parseRequestUrl(req.url);
    if (parsedUrl === null) {
      sendText(res, 400, "Bad Request");
      return;
    }

    const pathname = parsedUrl.pathname;

    if (!isRequestHostAndOriginAllowed(req)) {
      if (pathname.startsWith("/api/")) {
        sendJson(res, 403, { ok: false, error: "Forbidden" });
      } else {
        sendText(res, 403, "Forbidden");
      }
      return;
    }

    if (pathname === "/api/health") {
      if (req.method !== "GET") {
        sendJson(res, 405, { ok: false, error: "Method Not Allowed" });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        status: "ok",
        file: fileName,
        revision: lastValidRevision,
        wsClients: wss.clients.size,
      });
      return;
    }

    if (pathname === "/api/scene") {
      if (req.method !== "GET") {
        sendJson(res, 405, { ok: false, error: "Method Not Allowed" });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        file: fileName,
        revision: lastValidRevision,
        scene: lastValidScene,
      });
      return;
    }

    if (pathname === "/api/ops") {
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "Method Not Allowed" });
        return;
      }
      await handlePostOps(req, res);
      return;
    }

    await handleStaticRequest(req, res, pathname);
  }

  const server: Server = createServer((req, res) => {
    void handleRequest(req, res).catch((err: unknown) => {
      if (!res.headersSent) {
        const message = err instanceof Error ? err.message : "Internal Server Error";
        sendJson(res, 500, { ok: false, error: message });
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  });

  server.on("upgrade", (req, socket, head) => {
    const parsedUrl = parseRequestUrl(req.url);
    if (parsedUrl === null || parsedUrl.pathname !== "/ws") {
      socket.destroy();
      return;
    }
    if (!isRequestHostAndOriginAllowed(req)) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  });

  async function syncFromDisk(): Promise<"unchanged" | "changed" | "error"> {
    if (isClosed) {
      return "unchanged";
    }

    let raw: string;
    try {
      raw = await readRawFileWithRetry(resolvedFile);
    } catch (err) {
      if (isClosed) {
        return "unchanged";
      }
      hasExternalError = true;
      const message = err instanceof Error ? err.message : String(err);
      broadcast({
        type: "error",
        file: fileName,
        revision: lastValidRevision,
        message: "Failed to read scene file from disk.",
        details: [`${getErrnoCode(err) ?? "READ_ERROR"}: ${message}`],
      });
      return "error";
    }

    if (isClosed) {
      return "unchanged";
    }

    const rev = sha256Hex(raw);
    if (!hasExternalError && rev === lastValidRevision) {
      return "unchanged";
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      hasExternalError = true;
      const message = err instanceof Error ? err.message : String(err);
      broadcast({
        type: "error",
        file: fileName,
        revision: lastValidRevision,
        message: "Invalid JSON in scene file.",
        details: [message],
      });
      return "error";
    }

    const validation = validateScene(parsed);
    if (!validation.valid) {
      hasExternalError = true;
      broadcast({
        type: "error",
        file: fileName,
        revision: lastValidRevision,
        message: `Scene schema validation failed (${validation.issues.length} issue${validation.issues.length === 1 ? "" : "s"}).`,
        details: validation.issues.map(formatValidationIssue),
      });
      return "error";
    }

    const validScene = parsed as Scene;
    hasExternalError = false;
    lastValidScene = validScene;
    lastValidRevision = rev;
    broadcast({
      type: "scene",
      source: "external",
      file: fileName,
      revision: rev,
      scene: validScene,
    });
    return "changed";
  }

  function scheduleExternalReload(): void {
    if (isClosed) {
      return;
    }
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      const nextTask = writeQueue.then(
        async () => {
          await syncFromDisk();
        },
        async () => {
          await syncFromDisk();
        },
      );
      writeQueue = nextTask.catch(() => {
        // Keep queue alive after any unexpected reload error.
      });
    }, watchDebounceMs);
  }

  await new Promise<void>((resolvePromise, rejectPromise) => {
    const onError = (err: Error): void => {
      server.off("listening", onListening);
      rejectPromise(err);
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolvePromise();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(requestedPort, host);
  });

  const address = server.address();
  if (address === null || typeof address === "string") {
    server.close();
    throw new CliError("Failed to determine bound server address.");
  }

  boundPort = address.port;
  const url = `http://${formatHostForUrl(host)}:${boundPort}`;

  watcher = watch(parentDir, { persistent: true }, (_eventType, changedName) => {
    if (isMatchingFileName(changedName, fileName)) {
      scheduleExternalReload();
    }
  });

  watcher.on("error", (err) => {
    if (isClosed) {
      return;
    }
    hasExternalError = true;
    const message = err instanceof Error ? err.message : String(err);
    broadcast({
      type: "error",
      file: fileName,
      revision: lastValidRevision,
      message: "File watcher error.",
      details: [`${getErrnoCode(err) ?? "WATCH_ERROR"}: ${message}`],
    });
  });

  const close = (): Promise<void> => {
    if (closePromise !== null) {
      return closePromise;
    }
    isClosed = true;

    closePromise = (async () => {
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }

      if (watcher !== null) {
        watcher.close();
        watcher = null;
      }

      for (const client of wss.clients) {
        if (
          client.readyState === WebSocket.OPEN ||
          client.readyState === WebSocket.CONNECTING
        ) {
          client.close(1001, "Server shutting down");
        }
      }

      await new Promise<void>((resolveWs) => {
        wss.close(() => {
          resolveWs();
        });
      });

      await new Promise<void>((resolveHttp) => {
        server.close(() => {
          resolveHttp();
        });
        if (typeof server.closeAllConnections === "function") {
          server.closeAllConnections();
        }
      });
    })();

    return closePromise;
  };

  return {
    url,
    host,
    port: boundPort,
    file: fileName,
    revision: lastValidRevision,
    close,
  };
}

import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import {
  validateScene,
  validateSceneV2,
  type NonBatchOperation,
  type Scene,
  type SceneV2,
  type ValidationIssue,
} from "@minecraft-animation-engine/core";

export interface CliErrorOptions {
  code?: string;
  details?: readonly string[];
  usage?: string;
  exitCode?: number;
  cause?: unknown;
}

export class CliError extends Error {
  public readonly code: string;
  public readonly details: readonly string[];
  public readonly usage: string | undefined;
  public readonly exitCode: number;

  public constructor(message: string, options: CliErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "CliError";
    this.code = options.code ?? "CLI_ERROR";
    this.details = options.details ?? [];
    this.usage = options.usage;
    this.exitCode = options.exitCode ?? 1;
  }
}

export interface WriteSceneAtomicOptions {
  allowOverwrite?: boolean;
  retries?: number;
  retryDelayMs?: number;
}

const DEFAULT_RENAME_RETRIES = 5;
const DEFAULT_RENAME_RETRY_DELAY_MS = 20;
const RETRYABLE_RENAME_CODES = new Set<string>(["EPERM", "EBUSY", "EACCES"]);

function getErrnoCode(err: unknown): string | undefined {
  if (typeof err === "object" && err !== null && "code" in err) {
    const code = (err as { code: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

function getErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, ms);
  });
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function formatValidationIssue(issue: ValidationIssue): string {
  const pathPrefix = issue.path ? `${issue.path}: ` : "";
  return `${pathPrefix}${issue.message}`;
}

export function formatSceneJson(scene: Scene | SceneV2): string {
  return `${JSON.stringify(scene, null, 2)}\n`;
}

export async function readJsonFile(filePath: string): Promise<unknown> {
  const resolvedPath = resolve(filePath);
  let raw: string;

  try {
    raw = await readFile(resolvedPath, "utf8");
  } catch (err) {
    const code = getErrnoCode(err);
    if (code === "ENOENT") {
      throw new CliError(`File not found: ${filePath}`, {
        code: "FILE_NOT_FOUND",
        cause: err,
      });
    }
    throw new CliError(`Failed to read file "${filePath}": ${getErrorMessage(err)}`, {
      code: "FILE_READ_ERROR",
      cause: err,
    });
  }

  try {
    return JSON.parse(raw) as unknown;
  } catch (err) {
    throw new CliError(`Invalid JSON in "${filePath}": ${getErrorMessage(err)}`, {
      code: "INVALID_JSON",
      cause: err,
    });
  }
}

export async function readSceneFile(filePath: string): Promise<Scene> {
  const parsed = await readJsonFile(filePath);
  if (isPlainRecord(parsed) && parsed["schemaVersion"] === 2) {
    throw new CliError(
      `Scene is schemaVersion 2; this command supports v1 only (use entity/scene upgrade-v2/validate/eval).`,
      { code: "UNSUPPORTED_SCHEMA_VERSION" }
    );
  }
  const validation = validateScene(parsed);

  if (!validation.valid) {
    throw new CliError(
      `Invalid scene file "${filePath}" (${validation.issues.length} issue${validation.issues.length === 1 ? "" : "s"}).`,
      {
        code: "INVALID_SCENE",
        details: validation.issues.map(formatValidationIssue),
      }
    );
  }

  return parsed as Scene;
}

export type AnySceneFileResult =
  | { version: 1; raw: unknown; scene: Scene }
  | { version: 2; raw: unknown; scene: SceneV2 };

/**
 * Reads a scene JSON file and validates it against the schemaVersion declared
 * by the file (1 or 2). Returns the detected version alongside the raw parsed
 * JSON and the validated scene.
 */
export async function readAnySceneFile(
  filePath: string
): Promise<AnySceneFileResult> {
  const parsed = await readJsonFile(filePath);
  if (isPlainRecord(parsed) && parsed["schemaVersion"] === 2) {
    const validation = validateSceneV2(parsed);
    if (!validation.valid) {
      throw new CliError(
        `Invalid scene file "${filePath}" (${validation.issues.length} issue${validation.issues.length === 1 ? "" : "s"}).`,
        {
          code: "INVALID_SCENE",
          details: validation.issues.map(formatValidationIssue),
        }
      );
    }
    return { version: 2, raw: parsed, scene: parsed as unknown as SceneV2 };
  }

  const validation = validateScene(parsed);
  if (!validation.valid) {
    throw new CliError(
      `Invalid scene file "${filePath}" (${validation.issues.length} issue${validation.issues.length === 1 ? "" : "s"}).`,
      {
        code: "INVALID_SCENE",
        details: validation.issues.map(formatValidationIssue),
      }
    );
  }
  return { version: 1, raw: parsed, scene: parsed as Scene };
}

/**
 * Reads an ops JSON file accepting either an Operation[] array or `{ ops: Operation[] }`.
 * Individual operation validation and nested-batch rejection are enforced atomically by `applyOp`.
 */
export async function readOpsFile(filePath: string): Promise<NonBatchOperation[]> {
  const parsed = await readJsonFile(filePath);

  let rawOps: unknown;
  if (Array.isArray(parsed)) {
    rawOps = parsed;
  } else if (isPlainRecord(parsed) && Array.isArray(parsed["ops"])) {
    rawOps = parsed["ops"];
  } else {
    throw new CliError(
      `Invalid ops file "${filePath}": expected a JSON array of operations or an object with an "ops" array.`,
      { code: "INVALID_OPS_FILE" }
    );
  }

  const ops = rawOps as unknown[];
  for (let i = 0; i < ops.length; i++) {
    const entry = ops[i];
    if (!isPlainRecord(entry) || typeof entry["type"] !== "string" || entry["type"].length === 0) {
      throw new CliError(
        `Invalid operation at index ${i} in "${filePath}": expected an object with a non-empty string "type" field.`,
        { code: "INVALID_OPS_FILE" }
      );
    }
  }

  return ops as NonBatchOperation[];
}

/**
 * Atomically writes a Scene JSON file via a unique temp file in the same directory
 * followed by rename() with short retries for transient Windows file locks.
 */
export async function writeSceneFileAtomic(
  filePath: string,
  scene: Scene | SceneV2,
  options: WriteSceneAtomicOptions = {}
): Promise<void> {
  const allowOverwrite = options.allowOverwrite ?? true;
  const retries = options.retries ?? DEFAULT_RENAME_RETRIES;
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_RENAME_RETRY_DELAY_MS;
  const resolvedPath = resolve(filePath);

  if (!allowOverwrite) {
    try {
      await stat(resolvedPath);
      throw new CliError(
        `File already exists: ${filePath}. Pass --force to overwrite it.`,
        { code: "FILE_EXISTS" }
      );
    } catch (err) {
      if (err instanceof CliError) {
        throw err;
      }
      const code = getErrnoCode(err);
      if (code !== "ENOENT") {
        throw new CliError(
          `Cannot inspect target path "${filePath}": ${getErrorMessage(err)}`,
          { code: "FILE_STAT_ERROR", cause: err }
        );
      }
    }
  }

  const dir = dirname(resolvedPath);
  const fileName = basename(resolvedPath);
  const tmpName = `.mc-anim-${fileName}-${process.pid}-${randomBytes(6).toString("hex")}.tmp`;
  const tmpPath = join(dir, tmpName);
  const content = formatSceneJson(scene);

  try {
    await mkdir(dir, { recursive: true });
    await writeFile(tmpPath, content, { encoding: "utf8", flag: "wx" });

    let attempt = 0;
    while (true) {
      try {
        await rename(tmpPath, resolvedPath);
        return;
      } catch (renameErr) {
        const code = getErrnoCode(renameErr);
        const canRetry =
          code !== undefined &&
          RETRYABLE_RENAME_CODES.has(code) &&
          attempt < retries;
        if (!canRetry) {
          throw renameErr;
        }
        attempt += 1;
        await sleep(retryDelayMs);
      }
    }
  } catch (err) {
    await unlink(tmpPath).catch(() => undefined);
    if (err instanceof CliError) {
      throw err;
    }
    throw new CliError(
      `Failed to write scene file "${filePath}": ${getErrorMessage(err)}`,
      { code: "FILE_WRITE_ERROR", cause: err }
    );
  }
}

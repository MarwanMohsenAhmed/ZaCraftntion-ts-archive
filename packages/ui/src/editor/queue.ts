// packages/ui/src/editor/queue.ts
// Serialized single-queue HTTP POST /api/ops client with baseRevision, 409 conflict handling,
// syncEpoch stale-queue cancellation, clientId self-recognition, and pending state.

import type { Operation, Scene } from "@minecraft-animation-engine/core";
import { UndoRedoStack, type HistoryState } from "./history.js";
import { computeInverseOp } from "./inverse.js";

export type FetchFn = typeof fetch;
export type SyncSource = "hello" | "api" | "external";

export interface EditorClientState {
  currentScene: Scene | null;
  currentRevision: string | null;
  pendingCount: number;
  history: HistoryState;
}

export interface OpSuccessResult {
  kind: "applied" | "undo" | "redo";
  label: string;
  revision: string;
  scene: Scene;
}

export interface OpConflictResult {
  status: 409;
  label: string;
  revision: string;
  scene: Scene;
  error: string;
}

export interface OpErrorResult {
  status?: number;
  label: string;
  error: string;
}

export type OpOutcome =
  | {
      ok: true;
      kind: "applied" | "undo" | "redo";
      label: string;
      revision: string;
      scene: Scene;
    }
  | {
      ok: false;
      kind: "conflict";
      status: 409;
      label: string;
      revision: string;
      scene: Scene;
      error: string;
    }
  | {
      ok: false;
      kind: "error";
      status?: number;
      label: string;
      error: string;
    };

export interface EditorClientCallbacks {
  onStateChange?: (state: EditorClientState) => void;
  onSuccess?: (result: OpSuccessResult) => void;
  onConflict?: (conflict: OpConflictResult) => void;
  onError?: (error: OpErrorResult) => void;
}

export interface EditorOperationClientOptions {
  fetchFn?: FetchFn;
  endpoint?: string;
  maxHistoryEntries?: number;
  clientId?: string;
  callbacks?: EditorClientCallbacks;
}

interface ServerSceneRevisionBody {
  scene: Scene;
  revision: string;
  error?: string;
}

interface ServerErrorBody {
  error?: string;
  message?: string;
}

const EXTERNAL_CHANGE_REASON =
  "External scene change detected; undo/redo history was reset.";
const CONFLICT_REASON =
  "Conflict (409): scene was modified externally before your edit. Updated to latest scene — please re-apply if needed.";
const STALE_QUEUED_REASON =
  "Queued edit was cancelled because an external change or conflict updated the scene first. Please re-apply if needed.";

let nextClientCounter = 1;

function generateClientId(): string {
  const seq = nextClientCounter++;
  const rand = Math.random().toString(36).slice(2, 8);
  return `gui-${seq}-${rand}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isServerSceneRevision(value: unknown): value is ServerSceneRevisionBody {
  return (
    isRecord(value) &&
    "scene" in value &&
    isRecord(value["scene"]) &&
    typeof value["revision"] === "string"
  );
}

function extractErrorMessage(value: unknown, fallback: string): string {
  if (isRecord(value)) {
    const body = value as ServerErrorBody;
    if (typeof body.error === "string" && body.error.length > 0) {
      return body.error;
    }
    if (typeof body.message === "string" && body.message.length > 0) {
      return body.message;
    }
  }
  return fallback;
}

async function safeParseJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export class EditorOperationClient {
  public currentRevision: string | null = null;
  public currentScene: Scene | null = null;
  public pendingCount = 0;
  public readonly clientId: string;
  public readonly ownRevisions: Set<string> = new Set();
  public readonly history: UndoRedoStack;

  private readonly fetchFn: FetchFn;
  private readonly endpoint: string;
  private readonly callbacks: EditorClientCallbacks;
  private queueChain: Promise<void> = Promise.resolve();
  private syncEpoch = 0;

  constructor(options: EditorOperationClientOptions = {}) {
    this.fetchFn =
      options.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    this.endpoint = options.endpoint ?? "/api/ops";
    this.clientId = options.clientId ?? generateClientId();
    this.history = new UndoRedoStack(options.maxHistoryEntries ?? 100);
    this.callbacks = options.callbacks ?? {};
  }

  getState(): EditorClientState {
    return {
      currentScene: this.currentScene,
      currentRevision: this.currentRevision,
      pendingCount: this.pendingCount,
      history: this.history.getState(),
    };
  }

  /**
   * Synchronizes authoritative scene/revision from WebSocket or initial load.
   * Preserves undo/redo history when the revision is recognized as self-originated
   * (either via `ownRevisions` or matching `eventClientId`);
   * invalidates history and bumps `syncEpoch` on genuine external edits — including a
   * reconnect `"hello"` that reports a different revision than the client last saw —
   * so queued ops and stale undo entries cannot silently overwrite them.
   */
  syncFromServer(
    scene: Scene,
    revision: string,
    source: SyncSource,
    eventClientId?: string,
  ): void {
    const isOwn =
      this.ownRevisions.has(revision) ||
      (eventClientId !== undefined && eventClientId === this.clientId);

    if (isOwn) {
      this.ownRevisions.add(revision);
    }

    const previousRevision = this.currentRevision;
    this.currentScene = scene;
    this.currentRevision = revision;

    const isReconnectWithNewRevision =
      source === "hello" &&
      previousRevision !== null &&
      previousRevision !== revision;

    if (
      source === "external" ||
      (source === "api" && !isOwn) ||
      (isReconnectWithNewRevision && !isOwn)
    ) {
      this.syncEpoch += 1;
      this.history.invalidateExternal(EXTERNAL_CHANGE_REASON);
    }

    this.emitStateChange();
  }

  enqueueOp(label: string, op: Operation): Promise<OpOutcome> {
    const enqueuedEpoch = this.syncEpoch;
    return this.enqueue(async () => {
      if (this.currentScene === null || this.currentRevision === null) {
        return this.reportError(
          label,
          "Cannot apply operation before syncing with the server.",
        );
      }

      if (this.syncEpoch !== enqueuedEpoch) {
        return this.reportStaleConflict(label, this.currentRevision, this.currentScene);
      }

      const inverseOp = computeInverseOp(this.currentScene, op);
      const result = await this.postOp(label, op, this.currentRevision);
      if (!result.ok) {
        return result;
      }

      this.ownRevisions.add(result.revision);

      // If an external edit arrived while this request was in flight, do not clobber it
      // or resurrect invalidated history.
      if (this.syncEpoch !== enqueuedEpoch) {
        return this.reportStaleConflict(
          label,
          this.currentRevision ?? result.revision,
          this.currentScene ?? result.scene,
        );
      }

      this.currentScene = result.scene;
      this.currentRevision = result.revision;

      if (inverseOp !== null) {
        this.history.push({ label, forwardOp: op, inverseOp });
      }

      const outcome: OpOutcome = {
        ok: true,
        kind: "applied",
        label,
        revision: result.revision,
        scene: result.scene,
      };
      this.callbacks.onSuccess?.(outcome);
      this.emitStateChange();
      return outcome;
    });
  }

  undo(): Promise<OpOutcome> {
    const enqueuedEpoch = this.syncEpoch;
    return this.enqueue(async () => {
      if (this.currentScene === null || this.currentRevision === null) {
        return this.reportError("Undo", "Cannot undo before syncing with the server.");
      }
      if (this.syncEpoch !== enqueuedEpoch) {
        return this.reportStaleConflict("Undo", this.currentRevision, this.currentScene);
      }
      const entry = this.history.peekUndo();
      if (entry === null) {
        return this.reportError("Undo", "Nothing to undo.");
      }

      const result = await this.postOp(`Undo: ${entry.label}`, entry.inverseOp, this.currentRevision);
      if (!result.ok) {
        return result;
      }

      this.ownRevisions.add(result.revision);
      if (this.syncEpoch !== enqueuedEpoch) {
        return this.reportStaleConflict(
          `Undo: ${entry.label}`,
          this.currentRevision ?? result.revision,
          this.currentScene ?? result.scene,
        );
      }

      this.currentScene = result.scene;
      this.currentRevision = result.revision;
      this.history.commitUndo();

      const outcome: OpOutcome = {
        ok: true,
        kind: "undo",
        label: entry.label,
        revision: result.revision,
        scene: result.scene,
      };
      this.callbacks.onSuccess?.(outcome);
      this.emitStateChange();
      return outcome;
    });
  }

  redo(): Promise<OpOutcome> {
    const enqueuedEpoch = this.syncEpoch;
    return this.enqueue(async () => {
      if (this.currentScene === null || this.currentRevision === null) {
        return this.reportError("Redo", "Cannot redo before syncing with the server.");
      }
      if (this.syncEpoch !== enqueuedEpoch) {
        return this.reportStaleConflict("Redo", this.currentRevision, this.currentScene);
      }
      const entry = this.history.peekRedo();
      if (entry === null) {
        return this.reportError("Redo", "Nothing to redo.");
      }

      const result = await this.postOp(`Redo: ${entry.label}`, entry.forwardOp, this.currentRevision);
      if (!result.ok) {
        return result;
      }

      this.ownRevisions.add(result.revision);
      if (this.syncEpoch !== enqueuedEpoch) {
        return this.reportStaleConflict(
          `Redo: ${entry.label}`,
          this.currentRevision ?? result.revision,
          this.currentScene ?? result.scene,
        );
      }

      this.currentScene = result.scene;
      this.currentRevision = result.revision;
      this.history.commitRedo();

      const outcome: OpOutcome = {
        ok: true,
        kind: "redo",
        label: entry.label,
        revision: result.revision,
        scene: result.scene,
      };
      this.callbacks.onSuccess?.(outcome);
      this.emitStateChange();
      return outcome;
    });
  }

  private enqueue(task: () => Promise<OpOutcome>): Promise<OpOutcome> {
    this.pendingCount += 1;
    this.emitStateChange();

    const run = async (): Promise<OpOutcome> => {
      try {
        return await task();
      } finally {
        this.pendingCount = Math.max(0, this.pendingCount - 1);
        this.emitStateChange();
      }
    };

    const nextPromise = this.queueChain.then(run, run);
    this.queueChain = nextPromise.then(
      () => undefined,
      () => undefined,
    );
    return nextPromise;
  }

  private async postOp(
    label: string,
    op: Operation,
    baseRevision: string,
  ): Promise<
    | { ok: true; revision: string; scene: Scene }
    | Extract<OpOutcome, { ok: false }>
  > {
    let response: Response;
    try {
      response = await this.fetchFn(this.endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseRevision, op, clientId: this.clientId }),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return this.reportError(label, `Network error while saving edit: ${msg}`);
    }

    const body = await safeParseJson(response);

    if (response.status === 200) {
      if (!isServerSceneRevision(body)) {
        return this.reportError(label, "Server returned an unexpected 200 response payload.", 200);
      }
      return { ok: true, revision: body.revision, scene: body.scene };
    }

    if (response.status === 409) {
      this.syncEpoch += 1;
      if (isServerSceneRevision(body)) {
        this.currentScene = body.scene;
        this.currentRevision = body.revision;
        this.history.invalidateExternal(CONFLICT_REASON);

        const conflict: OpOutcome = {
          ok: false,
          kind: "conflict",
          status: 409,
          label,
          revision: body.revision,
          scene: body.scene,
          error: CONFLICT_REASON,
        };
        this.callbacks.onConflict?.(conflict);
        this.emitStateChange();
        return conflict;
      }
      return this.reportError(label, CONFLICT_REASON, 409);
    }

    const errorMessage = extractErrorMessage(
      body,
      `Server rejected operation with HTTP ${response.status}.`,
    );
    return this.reportError(label, errorMessage, response.status);
  }

  private reportStaleConflict(
    label: string,
    revision: string,
    scene: Scene,
  ): Extract<OpOutcome, { ok: false; kind: "conflict" }> {
    const conflict: Extract<OpOutcome, { ok: false; kind: "conflict" }> = {
      ok: false,
      kind: "conflict",
      status: 409,
      label,
      revision,
      scene,
      error: STALE_QUEUED_REASON,
    };
    this.callbacks.onConflict?.(conflict);
    this.emitStateChange();
    return conflict;
  }

  private reportError(
    label: string,
    error: string,
    status?: number,
  ): Extract<OpOutcome, { ok: false; kind: "error" }> {
    const errResult: Extract<OpOutcome, { ok: false; kind: "error" }> = {
      ok: false,
      kind: "error",
      label,
      error,
      ...(status !== undefined ? { status } : {}),
    };
    this.callbacks.onError?.(errResult);
    return errResult;
  }

  private emitStateChange(): void {
    this.callbacks.onStateChange?.(this.getState());
  }
}

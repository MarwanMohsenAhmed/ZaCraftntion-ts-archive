// packages/ui/tests/editor.test.ts
// Pure Node.js Vitest unit tests for Phase 4 editor logic:
// inverse ops, undo/redo stack, serialized POST /api/ops queue, 409 conflicts,
// own vs external revision semantics, validation, and timeline geometry.

import { describe, expect, it } from "vitest";
import {
  applyOp,
  createDefaultScene,
  evaluateScene,
  type Operation,
  type Scene,
  type Vec3,
} from "@minecraft-animation-engine/core";
import { getEvaluatedValueForTarget } from "../src/editor/evaluatedTargets.js";
import { createRevisionGate } from "../src/editor/revisionGate.js";
import {
  buildKfSetOp,
  buildMoveKeyframeOp,
  computeInverseOp,
  findBlockAt,
  findKeyframeAt,
} from "../src/editor/inverse.js";
import { UndoRedoStack } from "../src/editor/history.js";
import { EditorOperationClient, type FetchFn } from "../src/editor/queue.js";
import {
  validateBlockId,
  validateCameraInputs,
  validateVec3,
} from "../src/editor/validation.js";
import {
  TIMELINE_TRACK_ROWS,
  clampZoom,
  computeRulerTicks,
  frameToX,
  hitTestKeyframe,
  xToFrame,
  type TimelineViewport,
} from "../src/editor/timelineModel.js";

function mustApply(scene: Scene, op: Operation): Scene {
  const res = applyOp(scene, op);
  if (!res.ok) {
    throw new Error(`applyOp failed: ${res.error}`);
  }
  return res.scene;
}

function makeMockServer(initialScene: Scene) {
  let scene = initialScene;
  let revCounter = 1;
  let revision = `rev_${revCounter}`;
  let activeRequests = 0;
  let maxConcurrentRequests = 0;
  let writeCount = 0;
  const delayByCall: number[] = [];

  const fetchFn: FetchFn = async (_input, init) => {
    activeRequests += 1;
    maxConcurrentRequests = Math.max(maxConcurrentRequests, activeRequests);

    const delayMs = delayByCall.shift() ?? 0;
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }

    try {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as {
        baseRevision?: string;
        op?: Operation;
      };

      if (parsed.baseRevision !== revision) {
        return new Response(
          JSON.stringify({
            ok: false,
            error: "Revision conflict",
            revision,
            scene,
          }),
          { status: 409, headers: { "Content-Type": "application/json" } },
        );
      }

      if (!parsed.op) {
        return new Response(
          JSON.stringify({ ok: false, error: "Missing op" }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }

      const applied = applyOp(scene, parsed.op);
      if (!applied.ok) {
        return new Response(
          JSON.stringify({ ok: false, error: applied.error }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }

      scene = applied.scene;
      revCounter += 1;
      revision = `rev_${revCounter}`;
      writeCount += 1;

      return new Response(
        JSON.stringify({ ok: true, revision, scene }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    } finally {
      activeRequests -= 1;
    }
  };

  return {
    fetchFn,
    getScene: () => scene,
    getRevision: () => revision,
    getMaxConcurrentRequests: () => maxConcurrentRequests,
    getWriteCount: () => writeCount,
    pushDelay: (ms: number) => delayByCall.push(ms),
    applyExternal: (op: Operation) => {
      scene = mustApply(scene, op);
      revCounter += 1;
      revision = `rev_${revCounter}`;
      return { scene, revision };
    },
  };
}

describe("computeInverseOp & Undo/Redo round-trips", () => {
  it("undoes and redoes block.set (new placement and overwrite) and block.remove", () => {
    const s0 = createDefaultScene();

    // New block placement
    const placeOp: Operation = {
      type: "block.set",
      pos: [1, 0, 2],
      blockId: "minecraft:stone",
    };
    const invPlace = computeInverseOp(s0, placeOp);
    expect(invPlace).toEqual({ type: "block.remove", pos: [1, 0, 2] });
    const s1 = mustApply(s0, placeOp);
    expect(findBlockAt(s1, [1, 0, 2])?.blockId).toBe("minecraft:stone");
    const s1Undone = mustApply(s1, invPlace!);
    expect(findBlockAt(s1Undone, [1, 0, 2])).toBeNull();

    // Overwrite existing block
    const overwriteOp: Operation = {
      type: "block.set",
      pos: [1, 0, 2],
      blockId: "minecraft:obsidian",
    };
    const invOverwrite = computeInverseOp(s1, overwriteOp);
    expect(invOverwrite).toEqual({
      type: "block.set",
      pos: [1, 0, 2],
      blockId: "minecraft:stone",
    });
    const s2 = mustApply(s1, overwriteOp);
    const s2Undone = mustApply(s2, invOverwrite!);
    expect(findBlockAt(s2Undone, [1, 0, 2])?.blockId).toBe("minecraft:stone");

    // Remove existing block
    const removeOp: Operation = { type: "block.remove", pos: [1, 0, 2] };
    const invRemove = computeInverseOp(s2, removeOp);
    expect(invRemove).toEqual({
      type: "block.set",
      pos: [1, 0, 2],
      blockId: "minecraft:obsidian",
    });
    const s3 = mustApply(s2, removeOp);
    expect(findBlockAt(s3, [1, 0, 2])).toBeNull();
    const s3Undone = mustApply(s3, invRemove!);
    expect(findBlockAt(s3Undone, [1, 0, 2])?.blockId).toBe("minecraft:obsidian");
  });

  it("undoes and redoes keyframe set, overwrite, remove, and camera.setDefault", () => {
    const s0 = createDefaultScene();

    const kfSet: Operation = buildKfSetOp("steve.head.rot", 15, [0, 35, 0], "easeInOut");
    const invKfSet = computeInverseOp(s0, kfSet);
    expect(invKfSet).toEqual({
      type: "kf.remove",
      targetPath: "steve.head.rot",
      frame: 15,
    });
    const s1 = mustApply(s0, kfSet);
    expect(findKeyframeAt(s1, "steve.head.rot", 15)?.value).toEqual([0, 35, 0]);
    const s1Undone = mustApply(s1, invKfSet!);
    expect(findKeyframeAt(s1Undone, "steve.head.rot", 15)).toBeNull();

    // Overwrite keyframe
    const kfOverwrite: Operation = buildKfSetOp("steve.head.rot", 15, [10, -20, 5], "step");
    const invKfOverwrite = computeInverseOp(s1, kfOverwrite);
    expect(invKfOverwrite).toEqual({
      type: "kf.set",
      targetPath: "steve.head.rot",
      frame: 15,
      value: [0, 35, 0],
      easing: "easeInOut",
    });
    const s2 = mustApply(s1, kfOverwrite);
    const s2Undone = mustApply(s2, invKfOverwrite!);
    expect(findKeyframeAt(s2Undone, "steve.head.rot", 15)).toEqual({
      frame: 15,
      value: [0, 35, 0],
      easing: "easeInOut",
    });

    // Camera default edit
    const camOp: Operation = {
      type: "camera.setDefault",
      pos: [12, 8, 14],
      fov: 65,
    };
    const invCam = computeInverseOp(s0, camOp);
    expect(invCam).toEqual({
      type: "camera.setDefault",
      pos: s0.camera.pos,
      fov: s0.camera.fov,
    });
    const sCam = mustApply(s0, camOp);
    const sCamUndone = mustApply(sCam, invCam!);
    expect(sCamUndone.camera.pos).toEqual(s0.camera.pos);
    expect(sCamUndone.camera.fov).toBe(s0.camera.fov);
  });

  it("moves a keyframe via atomic batch and rejects occupied target frame", () => {
    let scene = createDefaultScene();
    scene = mustApply(scene, buildKfSetOp("steve.rightArm.rot", 10, [-45, 0, 0], "easeOut"));
    scene = mustApply(scene, buildKfSetOp("steve.rightArm.rot", 30, [45, 0, 0], "linear"));

    // Reject occupied target
    const occupied = buildMoveKeyframeOp(scene, "steve.rightArm.rot", 10, 30);
    expect(occupied.ok).toBe(false);
    if (!occupied.ok) {
      expect(occupied.error).toContain("already has a keyframe");
    }

    // Reject out-of-range frame
    const outOfRange = buildMoveKeyframeOp(scene, "steve.rightArm.rot", 10, 999);
    expect(outOfRange.ok).toBe(false);

    // Valid move to frame 20
    const moved = buildMoveKeyframeOp(scene, "steve.rightArm.rot", 10, 20);
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;

    const invMove = computeInverseOp(scene, moved.op);
    expect(invMove).not.toBeNull();

    const afterMove = mustApply(scene, moved.op);
    expect(findKeyframeAt(afterMove, "steve.rightArm.rot", 10)).toBeNull();
    expect(findKeyframeAt(afterMove, "steve.rightArm.rot", 20)).toEqual({
      frame: 20,
      value: [-45, 0, 0],
      easing: "easeOut",
    });

    // Undo restores frame 10 and removes frame 20
    const afterUndo = mustApply(afterMove, invMove!);
    expect(findKeyframeAt(afterUndo, "steve.rightArm.rot", 20)).toBeNull();
    expect(findKeyframeAt(afterUndo, "steve.rightArm.rot", 10)).toEqual({
      frame: 10,
      value: [-45, 0, 0],
      easing: "easeOut",
    });
  });
});

describe("UndoRedoStack cap and external invalidation", () => {
  it("caps history at maxEntries and clears cleanly on external invalidation", () => {
    const stack = new UndoRedoStack(3);
    for (let i = 0; i < 5; i += 1) {
      stack.push({
        label: `Op ${i}`,
        forwardOp: { type: "block.set", pos: [i, 0, 0], blockId: "minecraft:stone" },
        inverseOp: { type: "block.remove", pos: [i, 0, 0] },
      });
    }
    expect(stack.getState().undoCount).toBe(3);
    expect(stack.peekUndo()?.label).toBe("Op 4");

    stack.invalidateExternal("External CLI edit");
    const state = stack.getState();
    expect(state.canUndo).toBe(false);
    expect(state.canRedo).toBe(false);
    expect(state.invalidationReason).toBe("External CLI edit");
  });
});

describe("EditorOperationClient queue, 409 conflicts, and revision semantics", () => {
  it("serializes concurrent enqueueOp calls (no parallel POSTs) and supports undo/redo", async () => {
    const server = makeMockServer(createDefaultScene());
    const client = new EditorOperationClient({ fetchFn: server.fetchFn });
    client.syncFromServer(server.getScene(), server.getRevision(), "hello");

    server.pushDelay(25);
    server.pushDelay(10);

    const p1 = client.enqueueOp("Place 1", {
      type: "block.set",
      pos: [0, 0, 0],
      blockId: "minecraft:stone",
    });
    const p2 = client.enqueueOp("Place 2", {
      type: "block.set",
      pos: [1, 0, 0],
      blockId: "minecraft:dirt",
    });

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(server.getMaxConcurrentRequests()).toBe(1);
    expect(client.pendingCount).toBe(0);
    expect(client.history.getState().undoCount).toBe(2);

    // Own API broadcast does NOT invalidate undo stack
    client.syncFromServer(server.getScene(), server.getRevision(), "api");
    expect(client.history.getState().canUndo).toBe(true);
    expect(client.history.getState().invalidationReason).toBeNull();

    // Undo via POST /api/ops
    const u1 = await client.undo();
    expect(u1.ok).toBe(true);
    expect(findBlockAt(server.getScene(), [1, 0, 0])).toBeNull();
    expect(findBlockAt(server.getScene(), [0, 0, 0])?.blockId).toBe("minecraft:stone");

    // Redo via POST /api/ops
    const rd1 = await client.redo();
    expect(rd1.ok).toBe(true);
    expect(findBlockAt(server.getScene(), [1, 0, 0])?.blockId).toBe("minecraft:dirt");
  });

  it("handles 409 conflict by updating to latest scene without writing or auto-retrying", async () => {
    const server = makeMockServer(createDefaultScene());
    let conflictCount = 0;
    const client = new EditorOperationClient({
      fetchFn: server.fetchFn,
      callbacks: {
        onConflict: () => {
          conflictCount += 1;
        },
      },
    });
    client.syncFromServer(server.getScene(), server.getRevision(), "hello");

    // First GUI edit succeeds
    await client.enqueueOp("Place stone", {
      type: "block.set",
      pos: [0, 0, 0],
      blockId: "minecraft:stone",
    });
    const writesBeforeConflict = server.getWriteCount();

    // External CLI edit advances server revision without notifying client yet
    server.applyExternal({
      type: "block.set",
      pos: [5, 0, 5],
      blockId: "minecraft:emerald_block",
    });

    // Client attempts edit with stale baseRevision -> 409
    const res = await client.enqueueOp("Place glass", {
      type: "block.set",
      pos: [2, 0, 2],
      blockId: "minecraft:glass",
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.kind).toBe("conflict");
      expect(res.status).toBe(409);
    }
    expect(conflictCount).toBe(1);
    expect(server.getWriteCount()).toBe(writesBeforeConflict); // no server write on 409
    expect(findBlockAt(server.getScene(), [2, 0, 2])).toBeNull(); // not auto-retried
    expect(findBlockAt(client.currentScene!, [5, 0, 5])?.blockId).toBe("minecraft:emerald_block");
    expect(client.currentRevision).toBe(server.getRevision());
    expect(client.history.getState().canUndo).toBe(false);
  });

  it("invalidates undo stack on genuine external WS revision while preserving on own revision", async () => {
    const server = makeMockServer(createDefaultScene());
    const client = new EditorOperationClient({ fetchFn: server.fetchFn });
    client.syncFromServer(server.getScene(), server.getRevision(), "hello");

    await client.enqueueOp("Place oak", {
      type: "block.set",
      pos: [0, 0, 0],
      blockId: "minecraft:oak_planks",
    });
    expect(client.history.getState().canUndo).toBe(true);

    // Echo of own revision via WS (source="api") preserves undo
    client.syncFromServer(server.getScene(), server.getRevision(), "api");
    expect(client.history.getState().canUndo).toBe(true);

    // Genuine external edit via WS (source="external") invalidates undo
    const ext = server.applyExternal({
      type: "block.set",
      pos: [3, 0, 0],
      blockId: "minecraft:glowstone",
    });
    client.syncFromServer(ext.scene, ext.revision, "external");
    expect(client.history.getState().canUndo).toBe(false);
    expect(client.history.getState().invalidationReason).not.toBeNull();
  });
});

describe("Validation helpers", () => {
  it("validates namespaced block IDs, Vec3, and camera constraints", () => {
    expect(validateBlockId("minecraft:stone_bricks").ok).toBe(true);
    expect(validateBlockId("custom_mod:brick/red_01").ok).toBe(true);
    expect(validateBlockId("stone").ok).toBe(false);
    expect(validateBlockId("Minecraft:Stone").ok).toBe(false);
    expect(validateBlockId("   ").ok).toBe(false);

    expect(validateVec3([1, -2.5, 3]).ok).toBe(true);
    expect(validateVec3([1, Number.NaN, 3]).ok).toBe(false);
    expect(validateVec3([1, 2]).ok).toBe(false);

    expect(validateCameraInputs([6, 4, 8], [0, 1, 0], 50).ok).toBe(true);
    expect(validateCameraInputs([1, 1, 1], [1, 1, 1], 50).ok).toBe(false);
    expect(validateCameraInputs([6, 4, 8], [0, 1, 0], 0).ok).toBe(false);
    expect(validateCameraInputs([6, 4, 8], [0, 1, 0], 180).ok).toBe(false);
  });
});

describe("Timeline geometry & hit-testing", () => {
  it("maps frames <-> pixels cleanly across zoom levels and hit-tests keyframes", () => {
    expect(TIMELINE_TRACK_ROWS.length).toBe(11);
    expect(clampZoom(0.2)).toBe(1);
    expect(clampZoom(99)).toBe(8);

    const vp: TimelineViewport = {
      durationFrames: 120,
      fps: 30,
      zoom: 2,
      trackWidthPx: 600,
      scrollLeftPx: 100,
    };

    const x60 = frameToX(60, vp);
    expect(x60).toBeCloseTo(500, 6);
    expect(xToFrame(x60, vp, true)).toBe(60);

    const ticks = computeRulerTicks(vp);
    expect(ticks.length).toBeGreaterThan(2);
    expect(ticks[0]?.frame).toBe(0);
    expect(ticks[ticks.length - 1]?.frame).toBe(120);

    let scene = createDefaultScene();
    scene = mustApply(scene, buildKfSetOp("steve.head.rot", 30, [0, 40, 0], "linear"));
    scene = mustApply(scene, buildKfSetOp("steve.head.rot", 90, [0, -40, 0], "linear"));

    const x30 = frameToX(30, vp);
    expect(hitTestKeyframe(scene, "steve.head.rot", x30 + 3, vp, 8)).toBe(30);
    expect(hitTestKeyframe(scene, "steve.head.rot", x30 + 30, vp, 8)).toBeNull();
  });
});

import {
  reconcileSelectedKeyframe,
  reconcileSelection,
} from "../src/editor/selection.js";

describe("Phase 5 regression tests: selection reconciliation, stale queue cancellation, and clientId ordering", () => {
  it("reconciles block selection and selected keyframe cleanly after external edits", () => {
    let scene = createDefaultScene();
    scene = mustApply(scene, {
      type: "block.set",
      pos: [1, 0, 2],
      blockId: "minecraft:stone",
    });
    scene = mustApply(scene, buildKfSetOp("steve.head.rot", 15, [0, 25, 0], "linear"));

    const blockSel = {
      kind: "block" as const,
      pos: [1, 0, 2] as [number, number, number],
      blockId: "minecraft:stone",
    };
    const kfSel = { targetPath: "steve.head.rot" as const, frame: 15 };

    // Unchanged scene keeps both
    expect(reconcileSelection(scene, blockSel)).toEqual(blockSel);
    expect(reconcileSelectedKeyframe(scene, kfSel)).toEqual(kfSel);

    // Block overwritten externally updates blockId
    const replaced = mustApply(scene, {
      type: "block.set",
      pos: [1, 0, 2],
      blockId: "minecraft:gold_block",
    });
    expect(reconcileSelection(replaced, blockSel)).toEqual({
      kind: "block",
      pos: [1, 0, 2],
      blockId: "minecraft:gold_block",
    });

    // Block and keyframe removed externally clears both cleanly
    let removed = mustApply(replaced, { type: "block.remove", pos: [1, 0, 2] });
    removed = mustApply(removed, {
      type: "kf.remove",
      targetPath: "steve.head.rot",
      frame: 15,
    });
    expect(reconcileSelection(removed, blockSel)).toBeNull();
    expect(reconcileSelectedKeyframe(removed, kfSel)).toBeNull();

    // Steve & camera selections remain intact
    expect(reconcileSelection(removed, { kind: "steve", partId: "head" })).toEqual({
      kind: "steve",
      partId: "head",
    });
    expect(reconcileSelection(removed, { kind: "camera" })).toEqual({ kind: "camera" });
  });

  it("reconciles block selection when props are added, changed, or removed", () => {
    const base = createDefaultScene();
    const selNoProps = {
      kind: "block" as const,
      pos: [2, 0, 3] as [number, number, number],
      blockId: "minecraft:oak_stairs",
    };
    const selWithProps = {
      kind: "block" as const,
      pos: [2, 0, 3] as [number, number, number],
      blockId: "minecraft:oak_stairs",
      props: { facing: "east", half: "bottom" },
    };

    // Props added externally -> selection gains props
    const withProps = mustApply(base, {
      type: "block.set",
      pos: [2, 0, 3],
      blockId: "minecraft:oak_stairs",
      props: { facing: "east", half: "bottom" },
    });
    expect(reconcileSelection(withProps, selNoProps)).toEqual({
      kind: "block",
      pos: [2, 0, 3],
      blockId: "minecraft:oak_stairs",
      props: { facing: "east", half: "bottom" },
    });

    // Props changed externally -> selection updates to new props
    const changedProps = mustApply(withProps, {
      type: "block.set",
      pos: [2, 0, 3],
      blockId: "minecraft:oak_stairs",
      props: { facing: "west", half: "bottom" },
    });
    expect(reconcileSelection(changedProps, selWithProps)).toEqual({
      kind: "block",
      pos: [2, 0, 3],
      blockId: "minecraft:oak_stairs",
      props: { facing: "west", half: "bottom" },
    });

    // Props removed externally -> selection no longer carries stale props
    const withoutProps = mustApply(changedProps, {
      type: "block.set",
      pos: [2, 0, 3],
      blockId: "minecraft:oak_stairs",
    });
    const reconciled = reconcileSelection(withoutProps, selWithProps);
    expect(reconciled).toEqual({
      kind: "block",
      pos: [2, 0, 3],
      blockId: "minecraft:oak_stairs",
    });
    expect(reconciled !== null && reconciled.kind === "block" && reconciled.props).toBeUndefined();
  });

  it("cancels queued ops when an external edit or 409 arrives instead of silently overwriting", async () => {
    const server = makeMockServer(createDefaultScene());
    const client = new EditorOperationClient({ fetchFn: server.fetchFn });
    client.syncFromServer(server.getScene(), server.getRevision(), "hello");

    server.pushDelay(25);
    // External edit advances server before op1 even arrives
    server.applyExternal({
      type: "block.set",
      pos: [9, 0, 9],
      blockId: "minecraft:emerald_block",
    });
    const writesBefore = server.getWriteCount();

    const p1 = client.enqueueOp("Op 1 (stale)", {
      type: "block.set",
      pos: [1, 0, 0],
      blockId: "minecraft:stone",
    });
    const p2 = client.enqueueOp("Op 2 (queued behind stale)", {
      type: "block.set",
      pos: [2, 0, 0],
      blockId: "minecraft:dirt",
    });

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.ok).toBe(false);
    expect(r2.ok).toBe(false);
    if (!r1.ok) expect(r1.kind).toBe("conflict");
    if (!r2.ok) expect(r2.kind).toBe("conflict");

    // Neither op1 nor op2 wrote over the external edit
    expect(server.getWriteCount()).toBe(writesBefore);
    expect(findBlockAt(server.getScene(), [1, 0, 0])).toBeNull();
    expect(findBlockAt(server.getScene(), [2, 0, 0])).toBeNull();
    expect(findBlockAt(server.getScene(), [9, 0, 9])?.blockId).toBe("minecraft:emerald_block");
  });

  it("preserves undo stack via clientId even if WS scene arrives before HTTP 200 resolves", async () => {
    const server = makeMockServer(createDefaultScene());
    let releaseHttp: (() => void) | null = null;
    let clientRef: EditorOperationClient | null = null;

    const customFetch: FetchFn = async (input, init) => {
      const res = await server.fetchFn(input, init);
      const clone = res.clone();
      const body = (await clone.json()) as { scene: Scene; revision: string };
      // Simulate WS broadcast arriving BEFORE fetch() resolves to caller
      clientRef?.syncFromServer(body.scene, body.revision, "api", clientRef.clientId);
      await new Promise<void>((resolve) => {
        releaseHttp = resolve;
        setTimeout(resolve, 10);
      });
      return res;
    };

    const client = new EditorOperationClient({ fetchFn: customFetch });
    clientRef = client;
    client.syncFromServer(server.getScene(), server.getRevision(), "hello");

    const outcome = await client.enqueueOp("Place glass", {
      type: "block.set",
      pos: [0, 0, 0],
      blockId: "minecraft:glass",
    });
    expect(releaseHttp).not.toBeNull();
    expect(outcome.ok).toBe(true);
    expect(client.history.getState().canUndo).toBe(true);
    expect(client.history.getState().invalidated).toBe(false);
  });

  it("invalidates stale undo history on reconnect hello with a new revision, but keeps same/own revisions", async () => {
    const server = makeMockServer(createDefaultScene());
    const client = new EditorOperationClient({ fetchFn: server.fetchFn });
    client.syncFromServer(server.getScene(), server.getRevision(), "hello");

    const first = await client.enqueueOp("Place stone", {
      type: "block.set",
      pos: [1, 0, 0],
      blockId: "minecraft:stone",
    });
    expect(first.ok).toBe(true);
    expect(client.history.getState().canUndo).toBe(true);

    // Reconnect hello with the same revision keeps history untouched.
    client.syncFromServer(client.currentScene!, client.currentRevision!, "hello");
    expect(client.history.getState().canUndo).toBe(true);
    expect(client.history.getState().invalidated).toBe(false);

    // External edit while disconnected -> reconnect hello reports a new revision.
    const external = server.applyExternal({
      type: "block.set",
      pos: [9, 0, 9],
      blockId: "minecraft:emerald_block",
    });
    const queued = client.enqueueOp("Queued before reconnect hello", {
      type: "block.set",
      pos: [2, 0, 0],
      blockId: "minecraft:dirt",
    });
    client.syncFromServer(external.scene, external.revision, "hello");

    expect(client.history.getState().canUndo).toBe(false);
    expect(client.history.getState().invalidated).toBe(true);
    const queuedOutcome = await queued;
    expect(queuedOutcome.ok).toBe(false);
    if (!queuedOutcome.ok) expect(queuedOutcome.kind).toBe("conflict");

    // An HTTP edit made while WS was down produces an own revision; hello keeps history.
    const own = await client.enqueueOp("Place glass after reconnect", {
      type: "block.set",
      pos: [3, 0, 0],
      blockId: "minecraft:glass",
    });
    expect(own.ok).toBe(true);
    client.syncFromServer(client.currentScene!, client.currentRevision!, "hello");
    expect(client.history.getState().canUndo).toBe(true);
    expect(client.history.getState().invalidated).toBe(false);
  });
});

describe("Evaluated target values in keyframe space", () => {
  it("returns steve.root.pos as a pivot-relative offset so writing it back does not drift", () => {
    const base = createDefaultScene();
    expect(getEvaluatedValueForTarget(base, "steve.root.pos", 0)).toEqual([0, 0, 0]);

    const moved = mustApply(base, buildKfSetOp("steve.root.pos", 0, [1.5, 0.25, -2], "linear"));
    const displayed = getEvaluatedValueForTarget(moved, "steve.root.pos", 0);
    expect(displayed).toEqual([1.5, 0.25, -2]);

    const writtenBack = mustApply(
      moved,
      buildKfSetOp("steve.root.pos", 0, displayed as Vec3, "linear"),
    );
    const displayedAgain = getEvaluatedValueForTarget(writtenBack, "steve.root.pos", 0);
    expect(displayedAgain).toEqual([1.5, 0.25, -2]);
    // The evaluated rig root still includes the canonical [0, 0.75, 0] pivot.
    expect(evaluateScene(writtenBack, 0).rig.root.localPosition).toEqual([1.5, 1.0, -2]);
  });

  it("interpolates root offsets at fractional frames and preserves camera defaults", () => {
    const base = createDefaultScene({ durationFrames: 100 });
    const animated = mustApply(base, {
      type: "batch",
      ops: [
        { type: "kf.set", targetPath: "steve.root.pos", frame: 0, value: [0, 0, 0], easing: "linear" },
        { type: "kf.set", targetPath: "steve.root.pos", frame: 10, value: [2, 1, 0], easing: "linear" },
      ],
    });

    expect(getEvaluatedValueForTarget(animated, "steve.root.pos", 5)).toEqual([1, 0.5, 0]);
    expect(getEvaluatedValueForTarget(base, "camera.pos", 0)).toEqual([...base.camera.pos]);
    expect(getEvaluatedValueForTarget(base, "camera.target", 0)).toEqual([...base.camera.target]);
    expect(getEvaluatedValueForTarget(base, "camera.fov", 0)).toBe(base.camera.fov);
    expect(getEvaluatedValueForTarget(base, "steve.head.rot", 0)).toEqual([0, 0, 0]);
  });
});

describe("Authoritative scene revision gate", () => {
  it("applies each revision once and allows older revisions to apply again after a change", () => {
    const gate = createRevisionGate();
    expect(gate.shouldApply("revA")).toBe(true);
    expect(gate.shouldApply("revA")).toBe(false);
    expect(gate.shouldApply("revB")).toBe(true);
    expect(gate.shouldApply("revB")).toBe(false);
    expect(gate.shouldApply("revA")).toBe(true);
  });
});

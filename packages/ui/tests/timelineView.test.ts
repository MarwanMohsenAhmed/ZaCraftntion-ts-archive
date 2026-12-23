// packages/ui/tests/timelineView.test.ts
// Node-only DOM harness for timelineView drag math: verifies keyframe dragging still
// maps clientX to the correct frame after the callbacks synchronously re-render and
// detach the old lane DOM element.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyOp,
  createDefaultScene,
  type Scene,
  type TrackTargetPath,
} from "@minecraft-animation-engine/core";
import { createTimelineView, type SelectedKeyframeRef } from "../src/timelineView.js";

type Listener = (event: Record<string, unknown>) => void;

class FakeClassList {
  constructor(private readonly el: FakeElement) {}

  private names(): string[] {
    return this.el.className.length === 0 ? [] : this.el.className.split(/\s+/);
  }

  contains(name: string): boolean {
    return this.names().includes(name);
  }
}

class FakeElement {
  public readonly classList = new FakeClassList(this);
  public children: FakeElement[] = [];
  public parent: FakeElement | null = null;
  public className = "";
  public textContent = "";
  public title = "";
  public hidden = false;
  public style: Record<string, string> = {};
  public clientWidth = 0;
  public connected = true;
  private readonly listeners = new Map<string, Listener[]>();

  constructor(public readonly tagName: string) {}

  set innerHTML(_value: string) {
    const markDetached = (el: FakeElement): void => {
      el.connected = false;
      for (const child of el.children) markDetached(child);
    };
    for (const child of this.children) markDetached(child);
    this.children = [];
  }

  appendChild(child: FakeElement): FakeElement {
    child.parent = this;
    child.connected = this.connected;
    this.children.push(child);
    return child;
  }

  addEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  dispatch(type: string, event: Record<string, unknown>): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }

  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    if (!this.connected) {
      return { left: 0, top: 0, width: 0, height: 0 };
    }
    // Every timeline lane in this harness shares the same 870px track area.
    return { left: 130, top: 0, width: 870, height: 24 };
  }
}

function findElement(
  root: FakeElement,
  predicate: (el: FakeElement) => boolean,
): FakeElement | null {
  if (predicate(root)) return root;
  for (const child of root.children) {
    const found = findElement(child, predicate);
    if (found !== null) return found;
  }
  return null;
}

describe("timelineView keyframe drag", () => {
  let savedWindow: unknown;
  let savedDocument: unknown;
  let windowListeners: Map<string, Listener[]>;

  beforeEach(() => {
    const scope = globalThis as unknown as { window?: unknown; document?: unknown };
    savedWindow = scope.window;
    savedDocument = scope.document;
    windowListeners = new Map();

    scope.window = {
      addEventListener(type: string, listener: Listener): void {
        const list = windowListeners.get(type) ?? [];
        list.push(listener);
        windowListeners.set(type, list);
      },
    };
    scope.document = {
      createElement(tagName: string): FakeElement {
        return new FakeElement(tagName);
      },
    };
  });

  afterEach(() => {
    const scope = globalThis as unknown as { window?: unknown; document?: unknown };
    if (savedWindow === undefined) delete scope.window;
    else scope.window = savedWindow;
    if (savedDocument === undefined) delete scope.document;
    else scope.document = savedDocument;
  });

  function dispatchWindow(type: string, event: Record<string, unknown>): void {
    for (const listener of windowListeners.get(type) ?? []) {
      listener(event);
    }
  }

  it("keeps drag coordinates stable when callbacks re-render the timeline DOM", () => {
    let scene: Scene = createDefaultScene({ fps: 24, durationFrames: 100 });
    const applied = applyOp(scene, {
      type: "kf.set",
      targetPath: "steve.root.pos",
      frame: 10,
      value: [0, 0, 0],
      easing: "linear",
    });
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    scene = applied.scene;

    const container = new FakeElement("div");
    container.clientWidth = 1000;
    const moves: Array<{ targetPath: TrackTargetPath; fromFrame: number; toFrame: number }> = [];
    let activeTrack: TrackTargetPath = "steve.root.pos";
    let selectedKeyframe: SelectedKeyframeRef | null = null;

    const timeline = createTimelineView(container as unknown as HTMLElement, {
      // Mirrors main.ts: every callback synchronously triggers a full re-render.
      onScrubFrame: () => timeline.render(scene, 0, activeTrack, selectedKeyframe),
      onSelectTrack: (targetPath) => {
        activeTrack = targetPath;
        timeline.render(scene, 0, activeTrack, selectedKeyframe);
      },
      onSelectKeyframe: (ref) => {
        selectedKeyframe = ref;
        timeline.render(scene, 0, activeTrack, selectedKeyframe);
      },
      onMoveKeyframe: (targetPath, fromFrame, toFrame) => {
        moves.push({ targetPath, fromFrame, toFrame });
      },
    });
    timeline.render(scene, 0, activeTrack, selectedKeyframe);

    const isTargetKeyframe = (el: FakeElement): boolean =>
      el.classList.contains("tl-kf") && el.title.startsWith("steve.root.pos @ frame 10");

    const kfEl = findElement(container, isTargetKeyframe);
    expect(kfEl).not.toBeNull();
    kfEl!.dispatch("pointerdown", { button: 0, stopPropagation() {} });

    // Callbacks re-rendered the container, detaching the original keyframe element.
    expect(kfEl!.getBoundingClientRect().width).toBe(0);

    // Drag to 40% of the 870px lane = frame 40.
    dispatchWindow("pointermove", { clientX: 130 + 0.4 * 870 });
    dispatchWindow("pointerup", {});

    expect(moves).toEqual([
      { targetPath: "steve.root.pos", fromFrame: 10, toFrame: 40 },
    ]);

    // pointercancel must abort the drag without emitting a move.
    const kfElAgain = findElement(container, isTargetKeyframe);
    expect(kfElAgain).not.toBeNull();
    kfElAgain!.dispatch("pointerdown", { button: 0, stopPropagation() {} });
    dispatchWindow("pointermove", { clientX: 130 + 0.4 * 870 });
    dispatchWindow("pointercancel", {});
    dispatchWindow("pointerup", {});
    expect(moves).toHaveLength(1);
  });

  it("setFrame moves playheads in place without rebuilding rows or keyframes", () => {
    let scene: Scene = createDefaultScene({ fps: 24, durationFrames: 100 });
    const applied = applyOp(scene, {
      type: "kf.set",
      targetPath: "steve.root.pos",
      frame: 10,
      value: [0, 0, 0],
      easing: "linear",
    });
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    scene = applied.scene;

    const container = new FakeElement("div");
    container.clientWidth = 1000;
    const timeline = createTimelineView(container as unknown as HTMLElement, {
      onScrubFrame: () => {},
      onSelectTrack: () => {},
      onSelectKeyframe: () => {},
      onMoveKeyframe: () => {},
    });
    timeline.render(scene, 0, "steve.root.pos", null);

    const collectPlayheads = (root: FakeElement, out: FakeElement[]): void => {
      if (root.classList.contains("tl-playhead")) out.push(root);
      for (const child of root.children) collectPlayheads(child, out);
    };
    const playheads: FakeElement[] = [];
    collectPlayheads(container, playheads);
    expect(playheads.length).toBeGreaterThanOrEqual(2);
    const rowRefsBefore = [...container.children];
    const kfBefore = findElement(
      container,
      (el) => el.classList.contains("tl-kf") && el.title.startsWith("steve.root.pos @ frame 10"),
    );
    expect(kfBefore).not.toBeNull();

    timeline.setFrame(50);

    // No rebuild: same row element references, keyframe still attached, playheads moved to 50%.
    expect(container.children).toEqual(rowRefsBefore);
    expect(kfBefore!.connected).toBe(true);
    for (const playhead of playheads) {
      expect(playhead.connected).toBe(true);
      expect(playhead.style.left).toBe("435px");
    }

    // Repeated frame updates (e.g. playback) continue moving playheads in place.
    timeline.setFrame(25);
    timeline.setFrame(75);
    expect(container.children).toEqual(rowRefsBefore);
    expect(kfBefore!.connected).toBe(true);
    for (const playhead of playheads) {
      expect(playhead.connected).toBe(true);
      expect(playhead.style.left).toBe("652.5px");
    }
  });
});

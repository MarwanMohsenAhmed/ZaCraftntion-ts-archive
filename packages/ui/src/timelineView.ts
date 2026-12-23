// packages/ui/src/timelineView.ts
// Lightweight custom DOM timeline view for Steve and Camera tracks.
// Supports ruler scrubbing, zoom, selectable keyframe diamonds, and horizontal drag-to-move.

import type { Scene, TrackTargetPath } from "@minecraft-animation-engine/core";
import {
  TIMELINE_TRACK_ROWS,
  clampZoom,
  computeRulerTicks,
  frameToX,
  xToFrame,
  type TimelineViewport,
} from "./editor/timelineModel.js";

export interface SelectedKeyframeRef {
  targetPath: TrackTargetPath;
  frame: number;
}

export interface TimelineViewCallbacks {
  onScrubFrame: (frame: number) => void;
  onSelectTrack: (targetPath: TrackTargetPath) => void;
  onSelectKeyframe: (ref: SelectedKeyframeRef | null) => void;
  onMoveKeyframe: (targetPath: TrackTargetPath, fromFrame: number, toFrame: number) => void;
}

export interface TimelineView {
  render(
    scene: Scene | null,
    currentFrame: number,
    activeTrack: TrackTargetPath,
    selectedKeyframe: SelectedKeyframeRef | null,
  ): void;
  /** Moves playheads in place without rebuilding timeline rows/keyframes. */
  setFrame(frame: number): void;
  setZoom(zoom: number): number;
  getZoom(): number;
}

export function createTimelineView(
  container: HTMLElement,
  callbacks: TimelineViewCallbacks,
): TimelineView {
  let zoom = 1;
  let lastScene: Scene | null = null;
  let lastFrame = 0;
  let lastActiveTrack: TrackTargetPath = "steve.root.pos";
  let lastSelectedKf: SelectedKeyframeRef | null = null;

  let draggingKf: {
    targetPath: TrackTargetPath;
    fromFrame: number;
    previewFrame: number;
    /** Lane geometry captured at pointerdown; DOM re-renders must not invalidate drag math. */
    laneLeft: number;
    laneWidth: number;
  } | null = null;
  let scrubbingRuler = false;
  let rulerLaneEl: HTMLElement | null = null;
  let playheadEls: HTMLElement[] = [];
  let lastLaneWidth = 200;

  function getViewport(laneWidthPx: number): TimelineViewport {
    return {
      durationFrames: lastScene?.meta.durationFrames ?? 0,
      fps: lastScene?.meta.fps ?? 24,
      zoom,
      trackWidthPx: Math.max(120, laneWidthPx),
      scrollLeftPx: 0,
    };
  }

  function formatKfValue(val: unknown): string {
    if (Array.isArray(val)) {
      return `[${val.map((n) => (typeof n === "number" ? Number(n.toFixed(2)) : n)).join(", ")}]`;
    }
    return typeof val === "number" ? String(Number(val.toFixed(2))) : String(val);
  }

  function renderInternal(): void {
    const laneWidth = Math.max(200, container.clientWidth - 130);
    lastLaneWidth = laneWidth;
    playheadEls = [];
    const vp = getViewport(laneWidth);
    const playheadX = frameToX(lastFrame, vp);

    container.innerHTML = "";

    // 1. Ruler row
    const rulerRow = document.createElement("div");
    rulerRow.className = "tl-row tl-row--ruler";

    const rulerLabel = document.createElement("div");
    rulerLabel.className = "tl-label tl-label--group";
    rulerLabel.textContent = "Tracks";
    rulerRow.appendChild(rulerLabel);

    const rulerLane = document.createElement("div");
    rulerLane.className = "tl-lane";
    rulerLaneEl = rulerLane;

    const ticks = computeRulerTicks(vp);
    for (const tick of ticks) {
      const tickEl = document.createElement("div");
      tickEl.className = tick.major ? "tl-tick tl-tick--major" : "tl-tick";
      tickEl.style.left = `${tick.x}px`;
      if (tick.major && tick.label.length > 0) {
        const lbl = document.createElement("span");
        lbl.className = "tl-tick-label";
        lbl.textContent = tick.label;
        tickEl.appendChild(lbl);
      }
      rulerLane.appendChild(tickEl);
    }

    const rulerPlayhead = document.createElement("div");
    rulerPlayhead.className = "tl-playhead";
    rulerPlayhead.style.left = `${playheadX}px`;
    rulerLane.appendChild(rulerPlayhead);
    playheadEls.push(rulerPlayhead);

    rulerLane.addEventListener("pointerdown", (e: PointerEvent) => {
      if (e.button !== 0 || lastScene === null) return;
      scrubbingRuler = true;
      const rect = rulerLane.getBoundingClientRect();
      const frame = xToFrame(e.clientX - rect.left, getViewport(rect.width), true);
      callbacks.onScrubFrame(frame);
    });

    rulerRow.appendChild(rulerLane);
    container.appendChild(rulerRow);

    // 2. Grouped track rows (Steve, Camera)
    let currentGroup: string | null = null;
    for (const rowDef of TIMELINE_TRACK_ROWS) {
      if (rowDef.group !== currentGroup) {
        currentGroup = rowDef.group;
        const groupRow = document.createElement("div");
        groupRow.className = "tl-row tl-row--group";
        const gLabel = document.createElement("div");
        gLabel.className = "tl-label tl-label--group";
        gLabel.textContent = currentGroup;
        const gLane = document.createElement("div");
        gLane.className = "tl-lane";
        groupRow.appendChild(gLabel);
        groupRow.appendChild(gLane);
        container.appendChild(groupRow);
      }

      const rowEl = document.createElement("div");
      rowEl.className =
        rowDef.targetPath === lastActiveTrack ? "tl-row is-active-track" : "tl-row";

      const labelEl = document.createElement("div");
      labelEl.className = "tl-label";
      labelEl.textContent = rowDef.label;
      labelEl.title = rowDef.targetPath;
      labelEl.addEventListener("click", () => {
        callbacks.onSelectTrack(rowDef.targetPath);
      });
      rowEl.appendChild(labelEl);

      const laneEl = document.createElement("div");
      laneEl.className = "tl-lane";
      laneEl.addEventListener("pointerdown", (e: PointerEvent) => {
        if (e.button !== 0 || lastScene === null) return;
        if ((e.target as HTMLElement).classList.contains("tl-kf")) return;
        callbacks.onSelectTrack(rowDef.targetPath);
        callbacks.onSelectKeyframe(null);
        const rect = laneEl.getBoundingClientRect();
        const frame = xToFrame(e.clientX - rect.left, getViewport(rect.width), true);
        callbacks.onScrubFrame(frame);
      });

      const playheadLine = document.createElement("div");
      playheadLine.className = "tl-playhead";
      playheadLine.style.left = `${playheadX}px`;
      laneEl.appendChild(playheadLine);
      playheadEls.push(playheadLine);

      const track = lastScene?.tracks.find((t) => t.targetPath === rowDef.targetPath);
      if (track !== undefined) {
        for (const kf of track.keyframes) {
          const kfEl = document.createElement("div");
          const isSelected =
            lastSelectedKf !== null &&
            lastSelectedKf.targetPath === rowDef.targetPath &&
            lastSelectedKf.frame === kf.frame;
          kfEl.className = isSelected ? "tl-kf is-selected" : "tl-kf";
          kfEl.style.left = `${frameToX(kf.frame, vp)}px`;
          kfEl.title = `${rowDef.targetPath} @ frame ${kf.frame} | ${formatKfValue(kf.value)} | ${kf.easing}`;

          kfEl.addEventListener("pointerdown", (e: PointerEvent) => {
            if (e.button !== 0) return;
            e.stopPropagation();
            if (lastScene === null) return;
            const rect = laneEl.getBoundingClientRect();
            draggingKf = {
              targetPath: rowDef.targetPath,
              fromFrame: kf.frame,
              previewFrame: kf.frame,
              laneLeft: rect.left,
              laneWidth: rect.width,
            };
            callbacks.onSelectTrack(rowDef.targetPath);
            callbacks.onSelectKeyframe({ targetPath: rowDef.targetPath, frame: kf.frame });
            callbacks.onScrubFrame(kf.frame);
          });

          laneEl.appendChild(kfEl);
        }
      }

      if (
        draggingKf !== null &&
        draggingKf.targetPath === rowDef.targetPath &&
        draggingKf.previewFrame !== draggingKf.fromFrame
      ) {
        const ghostEl = document.createElement("div");
        ghostEl.className = "tl-kf tl-kf--ghost";
        ghostEl.style.left = `${frameToX(draggingKf.previewFrame, vp)}px`;
        laneEl.appendChild(ghostEl);
      }

      rowEl.appendChild(laneEl);
      container.appendChild(rowEl);
    }
  }

  window.addEventListener("pointermove", (e: PointerEvent) => {
    if (scrubbingRuler && rulerLaneEl !== null && lastScene !== null) {
      const rect = rulerLaneEl.getBoundingClientRect();
      const frame = xToFrame(e.clientX - rect.left, getViewport(rect.width), true);
      callbacks.onScrubFrame(frame);
      return;
    }

    if (draggingKf !== null && lastScene !== null) {
      const nextFrame = xToFrame(
        e.clientX - draggingKf.laneLeft,
        getViewport(draggingKf.laneWidth),
        true,
      );
      if (nextFrame !== draggingKf.previewFrame) {
        draggingKf.previewFrame = nextFrame;
        renderInternal();
      }
    }
  });

  window.addEventListener("pointerup", () => {
    if (scrubbingRuler) {
      scrubbingRuler = false;
    }
    if (draggingKf !== null) {
      const { targetPath, fromFrame, previewFrame } = draggingKf;
      draggingKf = null;
      renderInternal();
      if (previewFrame !== fromFrame) {
        callbacks.onMoveKeyframe(targetPath, fromFrame, previewFrame);
      }
    }
  });

  window.addEventListener("pointercancel", () => {
    scrubbingRuler = false;
    if (draggingKf !== null) {
      draggingKf = null;
      renderInternal();
    }
  });

  return {
    render(scene, currentFrame, activeTrack, selectedKeyframe) {
      lastScene = scene;
      lastFrame = currentFrame;
      lastActiveTrack = activeTrack;
      lastSelectedKf = selectedKeyframe;
      renderInternal();
    },
    setFrame(frame) {
      lastFrame = frame;
      const playheadX = frameToX(frame, getViewport(lastLaneWidth));
      for (const el of playheadEls) {
        el.style.left = `${playheadX}px`;
      }
    },
    setZoom(nextZoom: number): number {
      zoom = clampZoom(nextZoom);
      renderInternal();
      return zoom;
    },
    getZoom(): number {
      return zoom;
    },
  };
}

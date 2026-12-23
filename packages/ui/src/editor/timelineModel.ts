// packages/ui/src/editor/timelineModel.ts
// Pure, non-DOM timeline math, track metadata, ruler ticks, zoom, and keyframe hit-testing.

import type { Scene, TrackTargetPath } from "@minecraft-animation-engine/core";

export type TimelineTrackGroup = "Steve" | "Camera";
export type TimelineValueType = "vec3" | "number";

export interface TimelineTrackRow {
  readonly targetPath: TrackTargetPath;
  readonly label: string;
  readonly group: TimelineTrackGroup;
  readonly valueType: TimelineValueType;
}

export interface TimelineViewport {
  readonly durationFrames: number;
  readonly fps: number;
  readonly zoom: number;
  readonly trackWidthPx: number;
  readonly scrollLeftPx: number;
}

export interface RulerTick {
  readonly frame: number;
  readonly x: number;
  readonly label: string;
  readonly major: boolean;
}

export const MIN_TIMELINE_ZOOM = 1;
export const MAX_TIMELINE_ZOOM = 8;
export const DEFAULT_HIT_RADIUS_PX = 8;

const MIN_MINOR_TICK_SPACING_PX = 14;
const MIN_MAJOR_TICK_SPACING_PX = 68;

const TICK_STEP_CANDIDATES: readonly number[] = [
  1, 2, 5, 10, 15, 20, 30, 60, 120, 180, 300, 600, 1200,
];

export const TIMELINE_TRACK_ROWS: readonly TimelineTrackRow[] = Object.freeze([
  { targetPath: "steve.root.pos", label: "Root Pos", group: "Steve", valueType: "vec3" },
  { targetPath: "steve.root.rot", label: "Root Rot", group: "Steve", valueType: "vec3" },
  { targetPath: "steve.torso.rot", label: "Torso Rot", group: "Steve", valueType: "vec3" },
  { targetPath: "steve.head.rot", label: "Head Rot", group: "Steve", valueType: "vec3" },
  { targetPath: "steve.leftArm.rot", label: "L Arm Rot", group: "Steve", valueType: "vec3" },
  { targetPath: "steve.rightArm.rot", label: "R Arm Rot", group: "Steve", valueType: "vec3" },
  { targetPath: "steve.leftLeg.rot", label: "L Leg Rot", group: "Steve", valueType: "vec3" },
  { targetPath: "steve.rightLeg.rot", label: "R Leg Rot", group: "Steve", valueType: "vec3" },
  { targetPath: "camera.pos", label: "Cam Pos", group: "Camera", valueType: "vec3" },
  { targetPath: "camera.target", label: "Cam Target", group: "Camera", valueType: "vec3" },
  { targetPath: "camera.fov", label: "Cam FOV", group: "Camera", valueType: "number" },
]);

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) {
    return MIN_TIMELINE_ZOOM;
  }
  return Math.min(MAX_TIMELINE_ZOOM, Math.max(MIN_TIMELINE_ZOOM, zoom));
}

function getContentWidthPx(vp: TimelineViewport): number {
  const safeWidth = Number.isFinite(vp.trackWidthPx)
    ? Math.max(0, vp.trackWidthPx)
    : 0;
  return safeWidth * clampZoom(vp.zoom);
}

function clampFrame(frame: number, durationFrames: number): number {
  const maxFrame = Number.isFinite(durationFrames)
    ? Math.max(0, durationFrames)
    : 0;
  if (!Number.isFinite(frame) || frame <= 0) {
    return 0;
  }
  return Math.min(maxFrame, frame);
}

export function frameToX(frame: number, vp: TimelineViewport): number {
  const scrollLeft = Number.isFinite(vp.scrollLeftPx) ? vp.scrollLeftPx : 0;
  if (!Number.isFinite(vp.durationFrames) || vp.durationFrames <= 0) {
    return -scrollLeft;
  }
  const contentWidthPx = getContentWidthPx(vp);
  return (frame / vp.durationFrames) * contentWidthPx - scrollLeft;
}

export function xToFrame(
  x: number,
  vp: TimelineViewport,
  snapInteger = false,
): number {
  if (!Number.isFinite(vp.durationFrames) || vp.durationFrames <= 0) {
    return 0;
  }
  const contentWidthPx = getContentWidthPx(vp);
  if (contentWidthPx <= 0 || !Number.isFinite(x)) {
    return 0;
  }
  const scrollLeft = Number.isFinite(vp.scrollLeftPx) ? vp.scrollLeftPx : 0;
  const rawFrame = ((x + scrollLeft) / contentWidthPx) * vp.durationFrames;
  const candidate = snapInteger ? Math.round(rawFrame) : rawFrame;
  return clampFrame(candidate, vp.durationFrames);
}

function chooseStep(pxPerFrame: number, minSpacingPx: number): number {
  if (!Number.isFinite(pxPerFrame) || pxPerFrame <= 0) {
    return TICK_STEP_CANDIDATES[TICK_STEP_CANDIDATES.length - 1] ?? 1200;
  }
  for (const step of TICK_STEP_CANDIDATES) {
    if (step * pxPerFrame >= minSpacingPx) {
      return step;
    }
  }
  const last = TICK_STEP_CANDIDATES[TICK_STEP_CANDIDATES.length - 1] ?? 1200;
  const scale = Math.ceil(minSpacingPx / (last * pxPerFrame));
  return last * Math.max(1, scale);
}

function formatTickLabel(frame: number, fps: number): string {
  const sec = fps > 0 ? frame / fps : 0;
  return `${frame}f (${sec.toFixed(1)}s)`;
}

export function computeRulerTicks(vp: TimelineViewport): RulerTick[] {
  if (!Number.isFinite(vp.durationFrames) || vp.durationFrames < 0) {
    return [];
  }
  const durationFrames = Math.floor(vp.durationFrames);
  if (durationFrames === 0) {
    return [
      {
        frame: 0,
        x: frameToX(0, vp),
        label: formatTickLabel(0, vp.fps),
        major: true,
      },
    ];
  }

  const contentWidthPx = getContentWidthPx(vp);
  const pxPerFrame = contentWidthPx / durationFrames;
  const majorStep = chooseStep(pxPerFrame, MIN_MAJOR_TICK_SPACING_PX);
  const rawMinorStep = chooseStep(pxPerFrame, MIN_MINOR_TICK_SPACING_PX);
  const minorStep = Math.min(rawMinorStep, majorStep);

  const ticks: RulerTick[] = [];
  for (let frame = 0; frame <= durationFrames; frame += minorStep) {
    const major = frame % majorStep === 0 || frame === 0;
    ticks.push({
      frame,
      x: frameToX(frame, vp),
      label: major ? formatTickLabel(frame, vp.fps) : "",
      major,
    });
  }

  const lastTick = ticks[ticks.length - 1];
  if (!lastTick || lastTick.frame !== durationFrames) {
    const endX = frameToX(durationFrames, vp);
    const hasNearbyMajor =
      lastTick !== undefined &&
      lastTick.major &&
      Math.abs(endX - lastTick.x) < MIN_MAJOR_TICK_SPACING_PX * 0.6;
    ticks.push({
      frame: durationFrames,
      x: endX,
      label: hasNearbyMajor ? "" : formatTickLabel(durationFrames, vp.fps),
      major: !hasNearbyMajor,
    });
  }

  return ticks;
}

export function hitTestKeyframe(
  scene: Scene,
  targetPath: TrackTargetPath,
  x: number,
  vp: TimelineViewport,
  hitRadiusPx: number = DEFAULT_HIT_RADIUS_PX,
): number | null {
  if (!Number.isFinite(x) || !Number.isFinite(hitRadiusPx) || hitRadiusPx < 0) {
    return null;
  }

  const track = scene.tracks.find((t) => t.targetPath === targetPath);
  if (track === undefined) {
    return null;
  }

  let bestFrame: number | null = null;
  let bestDistance = hitRadiusPx;

  for (const kf of track.keyframes) {
    const kfX = frameToX(kf.frame, vp);
    const distance = Math.abs(kfX - x);
    if (distance <= hitRadiusPx) {
      if (
        bestFrame === null ||
        distance < bestDistance ||
        (distance === bestDistance && kf.frame < bestFrame)
      ) {
        bestFrame = kf.frame;
        bestDistance = distance;
      }
    }
  }

  return bestFrame;
}

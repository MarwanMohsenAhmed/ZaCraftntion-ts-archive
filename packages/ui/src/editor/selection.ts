// packages/ui/src/editor/selection.ts
// Pure, non-DOM selection & selected-keyframe reconciliation helpers after Live Reload / Undo / Redo.

import {
  getPaletteEntryKey,
  type Scene,
  type TrackTargetPath,
} from "@minecraft-animation-engine/core";
import type { EditorSelection } from "@minecraft-animation-engine/renderer-three";
import { findBlockAt, findKeyframeAt } from "./inverse.js";

export interface SelectedKeyframeRef {
  targetPath: TrackTargetPath;
  frame: number;
}

/**
 * Reconciles the current editor selection against an updated authoritative scene.
 * - If a selected block was deleted, returns `null`.
 * - If a selected block's blockId or props changed, returns an updated block selection.
 * - Steve and camera selections are preserved.
 */
export function reconcileSelection(
  scene: Scene,
  selection: EditorSelection,
): EditorSelection {
  if (selection === null || selection.kind !== "block") {
    return selection;
  }

  const found = findBlockAt(scene, selection.pos);
  if (found === null) {
    return null;
  }
  const sameId = found.blockId === selection.blockId;
  const sameProps =
    getPaletteEntryKey(found.blockId, found.props) ===
    getPaletteEntryKey(selection.blockId, selection.props);
  if (sameId && sameProps) {
    return selection;
  }
  const next: {
    kind: "block";
    pos: [number, number, number];
    blockId: string;
    props?: Readonly<Record<string, string>>;
  } = {
    kind: "block",
    pos: [selection.pos[0], selection.pos[1], selection.pos[2]],
    blockId: found.blockId,
  };
  if (found.props !== undefined && Object.keys(found.props).length > 0) {
    next.props = { ...found.props };
  }
  return next;
}

/**
 * Reconciles the selected timeline keyframe reference against an updated scene.
 * Clears the selection if the keyframe no longer exists.
 */
export function reconcileSelectedKeyframe(
  scene: Scene,
  ref: SelectedKeyframeRef | null,
): SelectedKeyframeRef | null {
  if (ref === null) {
    return null;
  }
  return findKeyframeAt(scene, ref.targetPath, ref.frame) !== null ? ref : null;
}

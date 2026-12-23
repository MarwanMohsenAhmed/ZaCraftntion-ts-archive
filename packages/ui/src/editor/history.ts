// packages/ui/src/editor/history.ts
// Capped Undo/Redo stack with peek/commit separation and external invalidation semantics.

import type { Operation } from "@minecraft-animation-engine/core";

export interface HistoryEntry {
  label: string;
  forwardOp: Operation;
  inverseOp: Operation;
}

export interface HistoryState {
  canUndo: boolean;
  canRedo: boolean;
  undoCount: number;
  redoCount: number;
  undoLabel: string | null;
  redoLabel: string | null;
  invalidated: boolean;
  invalidationReason: string | null;
}

export class UndoRedoStack {
  private readonly maxEntries: number;
  private readonly undoStack: HistoryEntry[] = [];
  private readonly redoStack: HistoryEntry[] = [];
  private invalidated = false;
  private invalidationReason: string | null = null;

  constructor(maxEntries = 100) {
    this.maxEntries = maxEntries;
  }

  push(entry: HistoryEntry): void {
    this.redoStack.length = 0;
    this.invalidated = false;
    this.invalidationReason = null;
    this.undoStack.push(entry);

    while (this.undoStack.length > this.maxEntries) {
      this.undoStack.shift();
    }
  }

  peekUndo(): HistoryEntry | null {
    return this.undoStack[this.undoStack.length - 1] ?? null;
  }

  peekRedo(): HistoryEntry | null {
    return this.redoStack[this.redoStack.length - 1] ?? null;
  }

  commitUndo(): HistoryEntry | null {
    const entry = this.undoStack.pop();
    if (entry === undefined) return null;
    this.redoStack.push(entry);
    return entry;
  }

  commitRedo(): HistoryEntry | null {
    const entry = this.redoStack.pop();
    if (entry === undefined) return null;
    this.undoStack.push(entry);
    return entry;
  }

  invalidateExternal(reason: string): void {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.invalidated = true;
    this.invalidationReason = reason;
  }

  getState(): HistoryState {
    const topUndo = this.undoStack[this.undoStack.length - 1];
    const topRedo = this.redoStack[this.redoStack.length - 1];
    return {
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      undoCount: this.undoStack.length,
      redoCount: this.redoStack.length,
      undoLabel: topUndo !== undefined ? topUndo.label : null,
      redoLabel: topRedo !== undefined ? topRedo.label : null,
      invalidated: this.invalidated,
      invalidationReason: this.invalidationReason,
    };
  }
}

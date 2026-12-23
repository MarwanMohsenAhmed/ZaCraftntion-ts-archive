// packages/ui/src/editor/revisionGate.ts
// Suppresses duplicate authoritative scene applications for the same revision
// (own edits arrive via both the API broadcast and the HTTP response).

export interface RevisionGate {
  /** Returns true only the first time a given revision is observed. */
  shouldApply(revision: string): boolean;
}

export function createRevisionGate(): RevisionGate {
  let lastApplied: string | null = null;
  return {
    shouldApply(revision: string): boolean {
      if (revision === lastApplied) {
        return false;
      }
      lastApplied = revision;
      return true;
    },
  };
}

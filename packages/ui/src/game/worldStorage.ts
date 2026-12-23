// packages/ui/src/game/worldStorage.ts
// World & .zcrep replay persistence adapter with real IndexedDB support in browsers
// and deterministic in-memory fallback for headless Node tests.

export interface SavedRecordMeta {
  readonly id: string;
  readonly kind: "world" | "replay";
  readonly name: string;
  readonly updatedAtMs: number;
  readonly byteLength: number;
}

export interface StorageBackend {
  put(id: string, kind: "world" | "replay", name: string, payload: Uint8Array): Promise<void>;
  get(id: string): Promise<Uint8Array | null>;
  list(kind?: "world" | "replay"): Promise<SavedRecordMeta[]>;
  delete(id: string): Promise<boolean>;
}

/** Deterministic in-memory StorageBackend used by tests and fallback environments. */
export class MemoryStorageBackend implements StorageBackend {
  private readonly items = new Map<string, { meta: SavedRecordMeta; payload: Uint8Array }>();

  async put(id: string, kind: "world" | "replay", name: string, payload: Uint8Array): Promise<void> {
    const copy = new Uint8Array(payload);
    this.items.set(id, {
      meta: { id, kind, name, updatedAtMs: Date.now(), byteLength: copy.byteLength },
      payload: copy,
    });
  }

  async get(id: string): Promise<Uint8Array | null> {
    const entry = this.items.get(id);
    return entry ? new Uint8Array(entry.payload) : null;
  }

  async list(kind?: "world" | "replay"): Promise<SavedRecordMeta[]> {
    const out: SavedRecordMeta[] = [];
    for (const entry of this.items.values()) {
      if (!kind || entry.meta.kind === kind) out.push(entry.meta);
    }
    return out.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  }

  async delete(id: string): Promise<boolean> {
    return this.items.delete(id);
  }
}

interface StoredRow {
  meta: SavedRecordMeta;
  payload: Uint8Array;
}

/** Browser IndexedDB StorageBackend for local world snapshots and .zcrep replays. */
export class IndexedDbStorageBackend implements StorageBackend {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private readonly dbName = "zacraftntion-storage-v1";
  private readonly storeName = "records";

  private open(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(this.dbName, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(this.storeName)) {
          db.createObjectStore(this.storeName, { keyPath: "meta.id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return this.dbPromise;
  }

  async put(id: string, kind: "world" | "replay", name: string, payload: Uint8Array): Promise<void> {
    const db = await this.open();
    const row: StoredRow = {
      meta: { id, kind, name, updatedAtMs: Date.now(), byteLength: payload.byteLength },
      payload: new Uint8Array(payload),
    };
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(this.storeName, "readwrite");
      tx.objectStore(this.storeName).put(row);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async get(id: string): Promise<Uint8Array | null> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(this.storeName, "readonly");
      const req = tx.objectStore(this.storeName).get(id);
      req.onsuccess = () => {
        const row = req.result as StoredRow | undefined;
        resolve(row ? new Uint8Array(row.payload) : null);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async list(kind?: "world" | "replay"): Promise<SavedRecordMeta[]> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(this.storeName, "readonly");
      const req = tx.objectStore(this.storeName).getAll();
      req.onsuccess = () => {
        const rows = (req.result as StoredRow[]) ?? [];
        const metas = rows
          .map((r) => r.meta)
          .filter((m) => !kind || m.kind === kind)
          .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
        resolve(metas);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async delete(id: string): Promise<boolean> {
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(this.storeName, "readwrite");
      tx.objectStore(this.storeName).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return true;
  }
}

export function createDefaultStorageBackend(): StorageBackend {
  if (typeof indexedDB !== "undefined") {
    return new IndexedDbStorageBackend();
  }
  return new MemoryStorageBackend();
}

export async function estimateStorageQuota(): Promise<{ usage: number; quota: number } | null> {
  if (typeof navigator !== "undefined" && navigator.storage?.estimate) {
    const est = await navigator.storage.estimate();
    return { usage: est.usage ?? 0, quota: est.quota ?? 0 };
  }
  return null;
}

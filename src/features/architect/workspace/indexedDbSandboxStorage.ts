/**
 * IndexedDB storage for this browser's Sandbox. The compare-and-set on the
 * checkpoint runs inside one readwrite transaction, so two tabs cannot both
 * commit on top of the same revision.
 */
import type {
  SandboxCheckpoint,
  SandboxCheckpointStorage,
} from './sandboxStore';
import type { WorkspaceData } from './workspaceStore';

const DATABASE = 'scoutzero-sandbox';
const DATABASE_VERSION = 1;
const CHECKPOINTS = 'checkpoints';
const BASELINES = 'baselines';
const ACTIVE = 'active';

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () =>
      reject(req.error ?? new Error('IndexedDB request failed.'));
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () =>
      reject(tx.error ?? new Error('IndexedDB transaction aborted.'));
    tx.onerror = () =>
      reject(tx.error ?? new Error('IndexedDB transaction failed.'));
  });
}

export function openSandboxDatabase(
  factory: IDBFactory = globalThis.indexedDB
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = factory.open(DATABASE, DATABASE_VERSION);
    open.onupgradeneeded = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains(CHECKPOINTS))
        db.createObjectStore(CHECKPOINTS);
      if (!db.objectStoreNames.contains(BASELINES))
        db.createObjectStore(BASELINES);
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () =>
      reject(open.error ?? new Error('Sandbox storage is unavailable.'));
    open.onblocked = () =>
      reject(new Error('Sandbox storage is blocked by another tab.'));
  });
}

export function createIndexedDbSandboxStorage(
  db: IDBDatabase
): SandboxCheckpointStorage {
  return {
    async readCheckpoint() {
      const tx = db.transaction(CHECKPOINTS, 'readonly');
      const value = await request(tx.objectStore(CHECKPOINTS).get(ACTIVE));
      return (value as SandboxCheckpoint | undefined) ?? null;
    },
    async writeCheckpoint(next, expected) {
      const tx = db.transaction(CHECKPOINTS, 'readwrite');
      const store = tx.objectStore(CHECKPOINTS);
      const finished = done(tx);
      const current = (await request(store.get(ACTIVE))) as
        | SandboxCheckpoint
        | undefined;
      const matches = expected
        ? current?.generation === expected.generation &&
          current?.revision === expected.revision
        : current === undefined;
      if (matches) store.put(next, ACTIVE);
      await finished;
      return matches;
    },
    async readBaseline(key) {
      const tx = db.transaction(BASELINES, 'readonly');
      const value = await request(tx.objectStore(BASELINES).get(key));
      return (value as Record<string, WorkspaceData> | undefined) ?? null;
    },
    async writeBaseline(key, documents) {
      const tx = db.transaction(BASELINES, 'readwrite');
      tx.objectStore(BASELINES).put(documents, key);
      await done(tx);
    },
  };
}

/**
 * Asks the browser to keep Sandbox data under storage pressure. A refusal is
 * normal and does not stop Sandbox from working; it only means the browser
 * may clear the data later (PLAN_FINAL §5.3).
 */
export async function requestPersistentSandboxStorage(): Promise<
  'persisted' | 'best-effort' | 'unsupported'
> {
  const manager = globalThis.navigator?.storage;
  if (!manager?.persist) return 'unsupported';
  try {
    if (await manager.persisted?.()) return 'persisted';
    return (await manager.persist()) ? 'persisted' : 'best-effort';
  } catch {
    return 'best-effort';
  }
}

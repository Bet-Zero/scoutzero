/**
 * Atomic world commits that work for a saved World and for Sandbox.
 *
 * A saved World runs a Firestore transaction exactly as before. A Sandbox
 * scope runs the same callback against this browser's Sandbox store: reads
 * come from the committed checkpoint, and every write commits together or
 * not at all. Writes must stay inside the active Sandbox; a Sandbox move can
 * never write to Firestore or to another scope.
 */
import {
  runTransaction,
  serverTimestamp,
  updateDoc,
  type DocumentData,
  type DocumentReference,
  type SetOptions,
} from 'firebase/firestore';
import { db } from '@/firebaseConfig';
import {
  isSandboxScopeId,
  type SandboxCheckpointVersion,
  type SandboxStore,
} from './sandboxStore';
import {
  sandboxRouteForPath,
  sandboxStoreForScope,
  type ExistingWorldDocSnapshot,
  type WorldDocSnapshot,
} from './workspaceRegistry';
import {
  WorkspaceStoreError,
  isWorkspaceFieldOp,
  workspaceFieldOps,
  type WorkspaceData,
  type WorkspaceTransaction,
} from './workspaceStore';

type AnyDocumentReference = DocumentReference<DocumentData, DocumentData>;

/** The part of a Firestore transaction the world commit paths use. */
export interface WorldTransaction {
  get<D extends DocumentData>(
    ref: DocumentReference<D, DocumentData>
  ): Promise<WorldDocSnapshot<D>>;
  set(ref: AnyDocumentReference, data: DocumentData, options?: SetOptions): void;
  update(ref: AnyDocumentReference, data: DocumentData): void;
  delete(ref: AnyDocumentReference): void;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Firestore field values become the workspace's own field operations. Only
 * the server timestamp is accepted today; any other field value or SDK object
 * stops the commit rather than storing something with a different meaning.
 */
export function toWorkspaceValue(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  const sdkEquals =
    value !== null && typeof value === 'object' && !isPlainObject(value)
      ? (value as { isEqual?: unknown }).isEqual
      : undefined;
  if (typeof sdkEquals === 'function') {
    // A Firestore field value (or another SDK value such as a Timestamp).
    const isEqual = (other: unknown): boolean =>
      Boolean(sdkEquals.call(value, other));
    if (isEqual(serverTimestamp())) return workspaceFieldOps.serverTimestamp();
    throw new WorkspaceStoreError(
      'invalid-path',
      'This change uses a storage operation Sandbox does not support yet.'
    );
  }
  if (Array.isArray(value)) return value.map(toWorkspaceValue);
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, entry]) => entry !== undefined)
        .map(([key, entry]) => [key, toWorkspaceValue(entry)])
    );
  }
  if (value !== null && typeof value === 'object') {
    throw new WorkspaceStoreError(
      'invalid-path',
      'This change contains a value Sandbox cannot store.'
    );
  }
  return value;
}

function toWorkspaceData(data: DocumentData): WorkspaceData {
  const converted = toWorkspaceValue(data);
  if (!isPlainObject(converted)) {
    throw new WorkspaceStoreError('invalid-path', 'A document must be a map.');
  }
  return converted;
}

/** Firestore `set(..., { merge: true })`: nested maps merge, others replace. */
function mergeInto(
  existing: WorkspaceData,
  incoming: WorkspaceData
): WorkspaceData {
  const next: WorkspaceData = { ...existing };
  for (const [key, value] of Object.entries(incoming)) {
    if (isWorkspaceFieldOp(value)) {
      if (value.__workspaceFieldOp === 'deleteField') {
        delete next[key];
        continue;
      }
      if (value.__workspaceFieldOp !== 'serverTimestamp') {
        throw new WorkspaceStoreError(
          'invalid-path',
          'Sandbox merges support only timestamps and field removal.'
        );
      }
      next[key] = value;
      continue;
    }
    next[key] =
      isPlainObject(value) && isPlainObject(next[key])
        ? mergeInto(next[key] as WorkspaceData, value)
        : value;
  }
  return next;
}

type QueuedWrite =
  | { kind: 'set'; path: string; data: WorkspaceData; merge: boolean }
  | { kind: 'update'; path: string; data: WorkspaceData }
  | { kind: 'delete'; path: string };

function sandboxTransaction(store: SandboxStore, tx: WorkspaceTransaction) {
  const queued: QueuedWrite[] = [];
  const relativePath = (ref: AnyDocumentReference): string => {
    const route = sandboxRouteForPath(ref?.path);
    if (!route || route.store !== store) {
      throw new WorkspaceStoreError(
        'invalid-path',
        `A Sandbox move cannot change anything outside this Sandbox (${String(ref?.path)}).`
      );
    }
    return route.relativePath;
  };
  const worldTx: WorldTransaction = {
    async get<D extends DocumentData>(
      ref: DocumentReference<D, DocumentData>
    ): Promise<WorldDocSnapshot<D>> {
      if (queued.length > 0) {
        // Firestore refuses reads after writes; keep the same contract.
        throw new WorkspaceStoreError(
          'invalid-path',
          'Transaction reads must happen before its writes.'
        );
      }
      const data = (await tx.get(relativePath(ref))) as D | null;
      return {
        id: ref.id,
        exists(): this is ExistingWorldDocSnapshot<D> {
          return data !== null;
        },
        data: () => data ?? undefined,
      };
    },
    set(ref, data, options) {
      const merge = Boolean(
        options && 'merge' in options && options.merge === true
      );
      if (options && !merge && Object.keys(options).length > 0) {
        throw new WorkspaceStoreError(
          'invalid-path',
          'Sandbox supports only whole-document or merge writes.'
        );
      }
      queued.push({
        kind: 'set',
        path: relativePath(ref),
        data: toWorkspaceData(data),
        merge,
      });
    },
    update(ref, data) {
      if (Object.keys(data).some((key) => key.includes('.'))) {
        throw new WorkspaceStoreError(
          'invalid-path',
          'Sandbox updates do not support nested field paths yet.'
        );
      }
      queued.push({
        kind: 'update',
        path: relativePath(ref),
        data: toWorkspaceData(data),
      });
    },
    delete(ref) {
      queued.push({ kind: 'delete', path: relativePath(ref) });
    },
  };
  const flush = async () => {
    for (const write of queued) {
      if (write.kind === 'delete') {
        tx.delete(write.path);
      } else if (write.kind === 'update') {
        tx.update(write.path, write.data);
      } else if (write.merge) {
        tx.set(write.path, mergeInto((await tx.get(write.path)) ?? {}, write.data));
      } else {
        tx.set(write.path, write.data);
      }
    }
  };
  return { worldTx, flush };
}

function firestoreWorldTransaction(
  transaction: Parameters<Parameters<typeof runTransaction>[1]>[0]
): WorldTransaction {
  return {
    get: (ref) => transaction.get(ref),
    set: (ref, data, options) => {
      if (options) transaction.set(ref, data, options);
      else transaction.set(ref, data);
    },
    update: (ref, data) => {
      transaction.update(ref, data);
    },
    delete: (ref) => {
      transaction.delete(ref);
    },
  };
}

/**
 * Runs `run` as one atomic commit for `worldId`: a Firestore transaction for
 * a saved World, a checkpoint commit for the active Sandbox.
 */
export async function runWorldTransaction<T>(
  worldId: string,
  run: (transaction: WorldTransaction) => Promise<T>,
  options: {
    /** A Sandbox commit is refused unless the checkpoint is still this one. */
    expectedSandboxVersion?: SandboxCheckpointVersion;
  } = {}
): Promise<T> {
  const store = sandboxStoreForScope(worldId);
  if (store) {
    return store.runTransaction(async (tx) => {
      const expected = options.expectedSandboxVersion;
      if (
        expected &&
        (store.version.generation !== expected.generation ||
          store.version.revision !== expected.revision)
      ) {
        throw new WorkspaceStoreError(
          'conflict',
          'This Sandbox changed after the move was checked. Nothing was saved; review the move again.'
        );
      }
      const { worldTx, flush } = sandboxTransaction(store, tx);
      const result = await run(worldTx);
      await flush();
      return result;
    });
  }
  return runTransaction(db, (transaction) =>
    run(firestoreWorldTransaction(transaction))
  );
}

/** `updateDoc` for a world document, routed the same way. */
export async function updateWorldDoc(
  ref: AnyDocumentReference,
  data: DocumentData
): Promise<void> {
  const route = sandboxRouteForPath(ref?.path);
  if (route) {
    await runWorldTransaction(route.store.scopeId, async (transaction) => {
      transaction.update(ref, data);
    });
    return;
  }
  await updateDoc(ref, data);
}

export { isSandboxScopeId };

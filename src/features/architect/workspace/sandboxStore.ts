/**
 * Sandbox's implementation of the workspace document store (PLAN_FINAL §3.3,
 * §5). The starting documents for one published NBA version are a read-only
 * baseline; every document a move writes is kept in one checkpoint on this
 * browser until the user presses Reset.
 *
 * Identity: one Sandbox per browser profile. Its `instanceId` is stable; each
 * Reset starts a new `generation`, so a reset to the same NBA version still
 * gets a new scope ID and old tabs cannot write old moves back.
 */
import {
  assertCollectionPath,
  assertDocumentPath,
  isWorkspaceFieldOp,
  WorkspaceStoreError,
  type WorkspaceData,
  type WorkspaceDocument,
  type WorkspaceStore,
  type WorkspaceTransaction,
} from './workspaceStore';

export const SANDBOX_CHECKPOINT_FORMAT_VERSION = 1;
const MAX_TRANSACTION_ATTEMPTS = 5;

export type SandboxCheckpoint = {
  formatVersion: typeof SANDBOX_CHECKPOINT_FORMAT_VERSION;
  instanceId: string;
  generation: number;
  revision: number;
  /** The published NBA version this scenario started from. */
  sourceVersion: string;
  /** Every document a committed move wrote; `null` means deleted. */
  changes: Record<string, WorkspaceData | null>;
  updatedAt: string;
};

export type SandboxCheckpointVersion = { generation: number; revision: number };

/** Durable storage for one browser's Sandbox. Writes are compare-and-set. */
export interface SandboxCheckpointStorage {
  readCheckpoint(): Promise<SandboxCheckpoint | null>;
  /**
   * Stores `next` only if the stored checkpoint still has `expected`
   * (or none exists when `expected` is null). Returns false on a mismatch.
   */
  writeCheckpoint(
    next: SandboxCheckpoint,
    expected: SandboxCheckpointVersion | null
  ): Promise<boolean>;
  readBaseline(
    sourceVersion: string
  ): Promise<Record<string, WorkspaceData> | null>;
  writeBaseline(
    sourceVersion: string,
    documents: Record<string, WorkspaceData>
  ): Promise<void>;
}

/** The ID stamped into this Sandbox generation's records. */
export function sandboxScopeId(instanceId: string, generation: number): string {
  if (!/^[A-Za-z0-9]{6,40}$/.test(instanceId)) {
    throw new WorkspaceStoreError(
      'invalid-path',
      'Sandbox instance IDs use 6–40 letters and digits.'
    );
  }
  if (!Number.isSafeInteger(generation) || generation < 1) {
    throw new WorkspaceStoreError(
      'invalid-path',
      'Sandbox generations start at 1.'
    );
  }
  return `sandbox-${instanceId}-g${generation}`;
}

/**
 * The owner recorded in a Sandbox's metadata. A Sandbox belongs to whoever
 * holds it in their browser, whatever their (possibly anonymous) account.
 */
export const SANDBOX_OWNER = 'sandbox-local';

export function isSandboxScopeId(scopeId: string | null | undefined): boolean {
  return (
    typeof scopeId === 'string' && /^sandbox-[A-Za-z0-9]+-g\d+$/.test(scopeId)
  );
}

function clone<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

/** Structural equality like Firestore's: map key order does not matter. */
function deepEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((entry, index) => deepEqual(entry, right[index]))
    );
  }
  if (left && right && typeof left === 'object' && typeof right === 'object') {
    const leftKeys = Object.keys(left as WorkspaceData);
    const rightKeys = Object.keys(right as WorkspaceData);
    return (
      leftKeys.length === rightKeys.length &&
      leftKeys.every(
        (key) =>
          Object.hasOwn(right as WorkspaceData, key) &&
          deepEqual((left as WorkspaceData)[key], (right as WorkspaceData)[key])
      )
    );
  }
  return false;
}

function resolveValue(value: unknown, now: string): unknown {
  if (isWorkspaceFieldOp(value)) {
    if (value.__workspaceFieldOp === 'serverTimestamp') return now;
    throw new WorkspaceStoreError(
      'invalid-path',
      `${value.__workspaceFieldOp} is only supported as a top-level update field.`
    );
  }
  if (Array.isArray(value))
    return value.map((entry) => resolveValue(entry, now));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as WorkspaceData).map(([key, entry]) => [
        key,
        resolveValue(entry, now),
      ])
    );
  }
  return value;
}

function applyUpdate(
  current: WorkspaceData,
  fields: WorkspaceData,
  now: string
): WorkspaceData {
  const next = clone(current);
  for (const [key, value] of Object.entries(fields)) {
    if (isWorkspaceFieldOp(value)) {
      const op = value.__workspaceFieldOp;
      if (op === 'deleteField') {
        delete next[key];
        continue;
      }
      if (op === 'arrayUnion' || op === 'arrayRemove') {
        const existing = Array.isArray(next[key])
          ? (next[key] as unknown[])
          : [];
        const values = (value as { values: unknown[] }).values;
        next[key] =
          op === 'arrayUnion'
            ? [
                ...existing,
                ...values.filter(
                  (entry, index) =>
                    !existing.some((item) => deepEqual(item, entry)) &&
                    values.findIndex((other) => deepEqual(other, entry)) ===
                      index
                ),
              ]
            : existing.filter(
                (item) => !values.some((entry) => deepEqual(item, entry))
              );
        continue;
      }
    }
    next[key] = resolveValue(value, now);
  }
  return next;
}

type PendingWrite = { kind: 'set'; data: WorkspaceData } | { kind: 'delete' };

export class SandboxStore implements WorkspaceStore {
  private checkpoint: SandboxCheckpoint;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly storage: SandboxCheckpointStorage,
    private readonly baseline: Readonly<Record<string, WorkspaceData>>,
    checkpoint: SandboxCheckpoint,
    private readonly now: () => string = () => new Date().toISOString()
  ) {
    this.checkpoint = checkpoint;
  }

  get scopeId(): string {
    return sandboxScopeId(
      this.checkpoint.instanceId,
      this.checkpoint.generation
    );
  }

  get version(): SandboxCheckpointVersion & { sourceVersion: string } {
    return {
      generation: this.checkpoint.generation,
      revision: this.checkpoint.revision,
      sourceVersion: this.checkpoint.sourceVersion,
    };
  }

  private read(
    path: string,
    changes: Record<string, WorkspaceData | null>
  ): WorkspaceData | null {
    if (Object.hasOwn(changes, path)) return clone(changes[path]);
    return Object.hasOwn(this.baseline, path)
      ? clone(this.baseline[path])
      : null;
  }

  async get(path: string): Promise<WorkspaceData | null> {
    assertDocumentPath(path);
    return this.read(path, this.checkpoint.changes);
  }

  async list(collectionPath: string): Promise<WorkspaceDocument[]> {
    const depth = assertCollectionPath(collectionPath).length + 1;
    const prefix = `${collectionPath}/`;
    const paths = new Set<string>();
    for (const path of [
      ...Object.keys(this.baseline),
      ...Object.keys(this.checkpoint.changes),
    ]) {
      if (path.startsWith(prefix) && path.split('/').length === depth)
        paths.add(path);
    }
    return [...paths]
      .sort()
      .flatMap((path) => {
        const data = this.read(path, this.checkpoint.changes);
        return data ? [{ path, id: path.slice(prefix.length), data }] : [];
      })
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  /** Reloads the stored checkpoint, e.g. after another tab committed. */
  async refresh(): Promise<void> {
    const stored = await this.storage.readCheckpoint();
    if (!stored || stored.instanceId !== this.checkpoint.instanceId) {
      throw new WorkspaceStoreError(
        'stale-generation',
        'This Sandbox was replaced. Reload to continue with the current one.'
      );
    }
    if (stored.generation !== this.checkpoint.generation) {
      throw new WorkspaceStoreError(
        'stale-generation',
        'This Sandbox was reset in another tab. Reload to continue.'
      );
    }
    this.checkpoint = stored;
  }

  runTransaction<T>(run: (tx: WorkspaceTransaction) => Promise<T>): Promise<T> {
    const result = this.queue.then(() => this.transact(run));
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async transact<T>(
    run: (tx: WorkspaceTransaction) => Promise<T>
  ): Promise<T> {
    for (let attempt = 1; attempt <= MAX_TRANSACTION_ATTEMPTS; attempt += 1) {
      // Read against what is stored now: another tab may have committed or
      // reset since this store last looked.
      await this.refresh();
      const base = this.checkpoint;
      const pending = new Map<string, PendingWrite>();
      const now = this.now();
      const view = (path: string): WorkspaceData | null => {
        const write = pending.get(path);
        if (!write) return this.read(path, base.changes);
        return write.kind === 'delete' ? null : clone(write.data);
      };
      const tx: WorkspaceTransaction = {
        get: async (path) => {
          assertDocumentPath(path);
          return view(path);
        },
        set: (path, data) => {
          assertDocumentPath(path);
          pending.set(path, {
            kind: 'set',
            data: resolveValue(clone(data), now) as WorkspaceData,
          });
        },
        update: (path, fields) => {
          assertDocumentPath(path);
          const current = view(path);
          if (!current) {
            throw new WorkspaceStoreError(
              'not-found',
              `No document to update at ${path}.`
            );
          }
          pending.set(path, {
            kind: 'set',
            data: applyUpdate(current, fields, now),
          });
        },
        delete: (path) => {
          assertDocumentPath(path);
          pending.set(path, { kind: 'delete' });
        },
      };
      const result = await run(tx);
      if (pending.size === 0) return result;
      const changes = { ...base.changes };
      for (const [path, write] of pending) {
        changes[path] = write.kind === 'delete' ? null : write.data;
      }
      const next: SandboxCheckpoint = {
        ...base,
        revision: base.revision + 1,
        changes,
        updatedAt: now,
      };
      let stored: boolean;
      try {
        stored = await this.storage.writeCheckpoint(next, {
          generation: base.generation,
          revision: base.revision,
        });
      } catch (error) {
        throw new WorkspaceStoreError(
          'storage-failed',
          `This move was not saved on this browser: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
      }
      if (stored) {
        this.checkpoint = next;
        return result;
      }
      // Another tab committed first; the next attempt reloads and reruns,
      // as Firestore does.
    }
    throw new WorkspaceStoreError(
      'conflict',
      'Another tab kept changing this Sandbox. Try the move again.'
    );
  }
}

function randomInstanceId(): string {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Opens this browser's Sandbox, creating generation 1 on the current NBA
 * version when none exists. An existing Sandbox always reopens on the version
 * it started from, even when a newer one is current.
 */
export async function openSandbox(args: {
  storage: SandboxCheckpointStorage;
  currentSourceVersion: string;
  /** Builds starting documents for a version (with the given scope ID). */
  buildBaseline: (
    sourceVersion: string,
    scopeId: string
  ) => Promise<Record<string, WorkspaceData>>;
  now?: () => string;
  newInstanceId?: () => string;
}): Promise<SandboxStore> {
  const now = args.now ?? (() => new Date().toISOString());
  let existing = await args.storage.readCheckpoint();
  if (!existing) {
    // Two initial visits (or tabs) can both see an empty browser. Only one
    // may create its checkpoint. The other must open that exact saved state,
    // never reset it or replay a write over any moves made since creation.
    try {
      return await startGeneration({
        storage: args.storage,
        instanceId: (args.newInstanceId ?? randomInstanceId)(),
        generation: 1,
        sourceVersion: args.currentSourceVersion,
        expected: null,
        buildBaseline: args.buildBaseline,
        now,
      });
    } catch (error) {
      if (!(error instanceof WorkspaceStoreError) || error.code !== 'conflict')
        throw error;
      existing = await args.storage.readCheckpoint();
      if (!existing) throw error;
    }
  }
  if (existing.formatVersion !== SANDBOX_CHECKPOINT_FORMAT_VERSION) {
    throw new WorkspaceStoreError(
      'storage-failed',
      'This Sandbox was saved by a newer or older version of the app and could not be opened. Your moves are still stored.'
    );
  }
  const baseline = await args.storage.readBaseline(
    baselineKey(
      existing.sourceVersion,
      existing.instanceId,
      existing.generation
    )
  );
  if (!baseline) {
    throw new WorkspaceStoreError(
      'storage-failed',
      "This Sandbox's starting data is missing from this browser. Your moves are still stored."
    );
  }
  return new SandboxStore(args.storage, baseline, existing, now);
}

/**
 * Reset: replace the Sandbox with a fresh generation on `sourceVersion`.
 * The previous checkpoint stays intact unless the new one is fully stored.
 */
export async function resetSandbox(args: {
  storage: SandboxCheckpointStorage;
  sourceVersion: string;
  buildBaseline: (
    sourceVersion: string,
    scopeId: string
  ) => Promise<Record<string, WorkspaceData>>;
  now?: () => string;
  /**
   * The exact checkpoint the caller decided to replace. If anything has been
   * committed since (another tab's move), nothing is replaced.
   */
  expected?: SandboxCheckpointVersion;
}): Promise<SandboxStore> {
  const stored = await args.storage.readCheckpoint();
  if (!stored) {
    throw new WorkspaceStoreError('stale-generation', 'No Sandbox to reset.');
  }
  const expected = args.expected ?? {
    generation: stored.generation,
    revision: stored.revision,
  };
  if (
    stored.generation !== expected.generation ||
    stored.revision !== expected.revision
  ) {
    throw new WorkspaceStoreError(
      'conflict',
      'This Sandbox changed before it could be replaced. Nothing was replaced.'
    );
  }
  return startGeneration({
    storage: args.storage,
    instanceId: stored.instanceId,
    generation: stored.generation + 1,
    sourceVersion: args.sourceVersion,
    expected,
    buildBaseline: args.buildBaseline,
    now: args.now ?? (() => new Date().toISOString()),
  });
}

function baselineKey(
  sourceVersion: string,
  instanceId: string,
  generation: number
) {
  return `${sourceVersion}|${sandboxScopeId(instanceId, generation)}`;
}

async function startGeneration(args: {
  storage: SandboxCheckpointStorage;
  instanceId: string;
  generation: number;
  sourceVersion: string;
  expected: SandboxCheckpointVersion | null;
  buildBaseline: (
    sourceVersion: string,
    scopeId: string
  ) => Promise<Record<string, WorkspaceData>>;
  now: () => string;
}): Promise<SandboxStore> {
  const scopeId = sandboxScopeId(args.instanceId, args.generation);
  // 1. Build and retain the starting documents before anything points at them.
  const baseline = await args.buildBaseline(args.sourceVersion, scopeId);
  await args.storage.writeBaseline(
    baselineKey(args.sourceVersion, args.instanceId, args.generation),
    baseline
  );
  // 2. Atomically switch to the new generation.
  const checkpoint: SandboxCheckpoint = {
    formatVersion: SANDBOX_CHECKPOINT_FORMAT_VERSION,
    instanceId: args.instanceId,
    generation: args.generation,
    revision: 0,
    sourceVersion: args.sourceVersion,
    changes: {},
    updatedAt: args.now(),
  };
  const stored = await args.storage.writeCheckpoint(checkpoint, args.expected);
  if (!stored) {
    throw new WorkspaceStoreError(
      'conflict',
      'The Sandbox changed while it was being reset. Your previous Sandbox is unchanged; try again.'
    );
  }
  return new SandboxStore(args.storage, baseline, checkpoint, args.now);
}

/** In-memory storage for tests and for browsers that refuse IndexedDB. */
export function createMemorySandboxStorage(): SandboxCheckpointStorage {
  let checkpoint: SandboxCheckpoint | null = null;
  const baselines = new Map<string, Record<string, WorkspaceData>>();
  return {
    async readCheckpoint() {
      return clone(checkpoint);
    },
    async writeCheckpoint(next, expected) {
      const matches = expected
        ? checkpoint?.generation === expected.generation &&
          checkpoint?.revision === expected.revision
        : checkpoint === null;
      if (!matches) return false;
      checkpoint = clone(next);
      return true;
    },
    async readBaseline(key) {
      return clone(baselines.get(key) ?? null);
    },
    async writeBaseline(key, documents) {
      baselines.set(key, clone(documents));
    },
  };
}

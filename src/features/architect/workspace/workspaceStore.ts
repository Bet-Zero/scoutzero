/**
 * The narrow document-store contract shared by Sandbox and saved worlds
 * (PLAN_FINAL §3.3). Gameplay code reads and commits world-shaped documents
 * through it; a saved world backs it with Firestore, Sandbox with the
 * visitor's browser. Saved-world administration (listing, creation, deletion)
 * stays on its own services and never goes through this contract.
 *
 * Paths are slash-separated and relative to the workspace root, e.g.
 * `teams/LAL` or `teams/LAL/players/p1`. Collections are the odd segments.
 * The workspace's own metadata document (a saved world's root document) is
 * `WORKSPACE_ROOT`, the empty path.
 */

export const WORKSPACE_ROOT = '';

export type WorkspaceData = Record<string, unknown>;

export type WorkspaceDocument = {
  path: string;
  id: string;
  data: WorkspaceData;
};

/** Field operations a write may contain, resolved by each implementation. */
export type WorkspaceFieldOp =
  | { readonly __workspaceFieldOp: 'serverTimestamp' }
  | { readonly __workspaceFieldOp: 'deleteField' }
  | { readonly __workspaceFieldOp: 'arrayUnion'; readonly values: unknown[] }
  | { readonly __workspaceFieldOp: 'arrayRemove'; readonly values: unknown[] };

export const workspaceFieldOps = Object.freeze({
  serverTimestamp: (): WorkspaceFieldOp => ({
    __workspaceFieldOp: 'serverTimestamp',
  }),
  deleteField: (): WorkspaceFieldOp => ({ __workspaceFieldOp: 'deleteField' }),
  arrayUnion: (...values: unknown[]): WorkspaceFieldOp => ({
    __workspaceFieldOp: 'arrayUnion',
    values,
  }),
  arrayRemove: (...values: unknown[]): WorkspaceFieldOp => ({
    __workspaceFieldOp: 'arrayRemove',
    values,
  }),
});

export function isWorkspaceFieldOp(value: unknown): value is WorkspaceFieldOp {
  return (
    typeof value === 'object' && value !== null && '__workspaceFieldOp' in value
  );
}

export interface WorkspaceTransaction {
  /** Reads see this transaction's own earlier writes. */
  get(path: string): Promise<WorkspaceData | null>;
  /** Replaces the whole document. */
  set(path: string, data: WorkspaceData): void;
  /** Merges top-level fields into an existing document; fails if missing. */
  update(path: string, fields: WorkspaceData): void;
  delete(path: string): void;
}

export interface WorkspaceStore {
  /** The scope ID stamped into this workspace's records (`worldId` fields). */
  readonly scopeId: string;
  get(path: string): Promise<WorkspaceData | null>;
  /** Direct child documents of a collection, ordered by document ID. */
  list(collectionPath: string): Promise<WorkspaceDocument[]>;
  /**
   * Runs `run` against a consistent view and commits all of its writes
   * atomically, or none. Retries when another writer committed first, the
   * same way Firestore transactions do.
   */
  runTransaction<T>(run: (tx: WorkspaceTransaction) => Promise<T>): Promise<T>;
}

export class WorkspaceStoreError extends Error {
  constructor(
    public readonly code:
      | 'not-found'
      | 'conflict'
      | 'invalid-path'
      | 'storage-failed'
      | 'stale-generation',
    message: string
  ) {
    super(message);
  }
}

export function assertDocumentPath(path: string): string[] {
  if (path === WORKSPACE_ROOT) return [];
  const segments = path.split('/');
  if (
    segments.length % 2 !== 0 ||
    segments.some((segment) => segment.length === 0)
  ) {
    throw new WorkspaceStoreError(
      'invalid-path',
      `"${path}" is not a document path.`
    );
  }
  return segments;
}

export function assertCollectionPath(path: string): string[] {
  const segments = path.split('/');
  if (
    segments.length % 2 !== 1 ||
    segments.some((segment) => segment.length === 0)
  ) {
    throw new WorkspaceStoreError(
      'invalid-path',
      `"${path}" is not a collection path.`
    );
  }
  return segments;
}

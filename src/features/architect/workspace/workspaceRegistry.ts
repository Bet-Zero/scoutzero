/**
 * Routes world-shaped reads for a Sandbox scope to this browser's Sandbox
 * store. Saved worlds keep their existing Firestore reads unchanged; only an
 * ID shaped like a Sandbox scope (`sandbox-<instance>-g<n>`) is routed here.
 *
 * The snapshot shims mirror the small part of the Firestore snapshot API the
 * existing loaders use (`exists()`, `data()`, `id`, `docs`, `empty`), so a
 * loader needs one branch at its read, not a rewrite.
 */
import {
  getDoc,
  getDocs,
  type CollectionReference,
  type DocumentData,
  type DocumentReference,
} from 'firebase/firestore';
import { isSandboxScopeId, type SandboxStore } from './sandboxStore';
import {
  WORKSPACE_ROOT,
  WorkspaceStoreError,
  type WorkspaceData,
} from './workspaceStore';

let activeSandbox: SandboxStore | null = null;

export function registerActiveSandbox(store: SandboxStore | null): void {
  activeSandbox = store;
}

export function getActiveSandbox(): SandboxStore | null {
  return activeSandbox;
}

/**
 * The Sandbox store for `worldId`, or null for a saved world. A Sandbox scope
 * that is not the active one (an old generation after Reset, or another
 * browser's ID) is refused rather than read from the wrong state.
 */
export function sandboxStoreForScope(
  worldId: string | null | undefined
): SandboxStore | null {
  if (!isSandboxScopeId(worldId)) return null;
  if (!activeSandbox || activeSandbox.scopeId !== worldId) {
    throw new WorkspaceStoreError(
      'stale-generation',
      'This Sandbox is no longer active on this browser. Reload to continue.'
    );
  }
  return activeSandbox;
}

export type SandboxDocumentSnapshot = {
  id: string;
  exists(): boolean;
  data(): WorkspaceData | undefined;
};

export type SandboxQuerySnapshot = {
  docs: SandboxDocumentSnapshot[];
  empty: boolean;
  size: number;
};

function lastSegment(path: string): string {
  return path === WORKSPACE_ROOT ? '' : path.slice(path.lastIndexOf('/') + 1);
}

export async function sandboxDocument(
  store: SandboxStore,
  path: string
): Promise<SandboxDocumentSnapshot> {
  const data = await store.get(path);
  return {
    id: lastSegment(path),
    exists: () => data !== null,
    data: () => data ?? undefined,
  };
}

export async function sandboxCollection(
  store: SandboxStore,
  collectionPath: string
): Promise<SandboxQuerySnapshot> {
  const documents = await store.list(collectionPath);
  const docs = documents.map((document) => ({
    id: document.id,
    exists: () => true,
    data: () => document.data,
  }));
  return { docs, empty: docs.length === 0, size: docs.length };
}

/**
 * Fence for writers that only saved Worlds support. A Sandbox scope is
 * refused before anything is read or written, so an unmigrated action can
 * never write legacy state into a Sandbox or a Sandbox-shaped Firestore path.
 */
export function assertSavedWorldWrite(
  worldId: string | null | undefined,
  action: string
): void {
  if (isSandboxScopeId(worldId)) {
    throw new WorkspaceStoreError(
      'invalid-path',
      `${action} isn't available in Sandbox yet. Nothing was changed.`
    );
  }
}

const WORLDS_COLLECTION = 'architect_worlds';

/** The Sandbox store and relative path for a Firestore path, or null. */
export function sandboxRouteForPath(
  path: string | null | undefined
): { store: SandboxStore; relativePath: string } | null {
  if (typeof path !== 'string') return null;
  const segments = path.split('/');
  if (segments[0] !== WORLDS_COLLECTION) return null;
  const store = sandboxStoreForScope(segments[1]);
  if (!store) return null;
  return { store, relativePath: segments.slice(2).join('/') };
}

/** The part of a Firestore document snapshot the world loaders read. */
export interface WorldDocSnapshot<D = DocumentData> {
  id: string;
  exists(): this is ExistingWorldDocSnapshot<D>;
  data(): D | undefined;
}

/** A snapshot whose document exists, as Firestore narrows after `exists()`. */
export interface ExistingWorldDocSnapshot<D = DocumentData>
  extends WorldDocSnapshot<D> {
  data(): D;
}

/** The part of a Firestore query document the world loaders read. */
export type WorldQueryDocSnapshot<D = DocumentData> = {
  id: string;
  ref: { path: string };
  data(): D;
};

/** The part of a Firestore query snapshot the world loaders read. */
export type WorldCollectionSnapshot<D = DocumentData> = {
  docs: WorldQueryDocSnapshot<D>[];
  empty: boolean;
  size: number;
};

/**
 * `getDoc` that serves Sandbox documents from this browser. Any other path,
 * including every saved world, goes to Firestore unchanged.
 */
export async function readWorldDoc<D extends DocumentData>(
  ref: DocumentReference<D, DocumentData>
): Promise<WorldDocSnapshot<D>> {
  const route = sandboxRouteForPath(ref?.path);
  if (route) {
    const data = (await route.store.get(route.relativePath)) as D | null;
    return {
      id: ref.id,
      exists(): this is ExistingWorldDocSnapshot<D> {
        return data !== null;
      },
      data: () => data ?? undefined,
    };
  }
  return getDoc(ref);
}

/** `getDocs` for a plain collection reference, routed the same way. */
export async function readWorldCollection<D extends DocumentData>(
  ref: CollectionReference<D, DocumentData>
): Promise<WorldCollectionSnapshot<D>> {
  const route = sandboxRouteForPath(ref?.path);
  if (route) {
    const documents = await route.store.list(route.relativePath);
    const docs = documents.map((document) => ({
      id: document.id,
      ref: { path: `${ref.path}/${document.id}` },
      data: () => document.data as D,
    }));
    return { docs, empty: docs.length === 0, size: docs.length };
  }
  return getDocs(ref);
}

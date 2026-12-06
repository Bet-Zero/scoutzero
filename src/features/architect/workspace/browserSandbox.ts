/**
 * Opens this browser's Sandbox: the stored one if it exists, otherwise a new
 * one built from the current public starting data by the same starting-world
 * builder a current World uses (PLAN_FINAL §3.1, §5). The current start comes
 * from the site's server (the current starting snapshot); no account, network
 * write or Firestore access by the visitor is involved.
 *
 * The starting data is the current World's: 2026-27 contracts, every team's
 * finances and salary books, and draft picks (see sandboxStart.ts), plus the
 * players on no roster, kept as the Sandbox's free-agent pool.
 */
import { planFreshWorld } from '../../../../functions/src/architect/startingWorldDocuments';
import {
  createIndexedDbSandboxStorage,
  openSandboxDatabase,
  requestPersistentSandboxStorage,
} from './indexedDbSandboxStorage';
import { baselineFromStartingPlan } from './sandboxBaseline';
import {
  SANDBOX_START_PIN,
  currentSandboxStartPin,
  loadSandboxStart,
  type SandboxStart,
  type SandboxStartPin,
} from './sandboxStart';
import {
  SANDBOX_OWNER,
  openSandbox,
  resetSandbox,
  type SandboxCheckpointStorage,
  type SandboxStore,
} from './sandboxStore';
import { registerActiveSandbox } from './workspaceRegistry';
import { SANDBOX_FREE_AGENTS } from './sandboxFreeAgentPool';
import { WorkspaceStoreError } from './workspaceStore';
import type { WorkspaceData } from './workspaceStore';

export { SANDBOX_OWNER };
export const SANDBOX_NAME = 'Sandbox';

/** The start bundled with the app (used when no snapshot is reachable). */
export const BUNDLED_SANDBOX_SOURCE_VERSION = SANDBOX_START_PIN.startId;

export type BrowserSandboxDeps = {
  storage?: SandboxCheckpointStorage;
  /** The starting data's version (tests may pin another). */
  sourceVersion?: string;
  loadStart?: () => Promise<SandboxStart>;
  /** The current start (default: asks the site's server). */
  currentPin?: () => Promise<SandboxStartPin>;
  now?: () => string;
  newInstanceId?: () => string;
};

let browserStorage: Promise<SandboxCheckpointStorage> | null = null;

function defaultStorage(): Promise<SandboxCheckpointStorage> {
  browserStorage ??= openSandboxDatabase().then(createIndexedDbSandboxStorage);
  browserStorage.catch(() => {
    browserStorage = null;
  });
  return browserStorage;
}

/**
 * Builds a new Sandbox's starting documents. The starting data is fetched
 * only here: an existing Sandbox reopens from its own stored baseline.
 */
function baselineBuilder(
  loadStart: () => Promise<SandboxStart>,
  now: () => string
): (
  sourceVersion: string,
  scopeId: string
) => Promise<Record<string, WorkspaceData>> {
  return async (sourceVersion, scopeId) => {
    const start = await loadStart();
    if (sourceVersion !== start.startId) {
      throw new Error(
        `Sandbox starting data ${sourceVersion} is not the loaded data.`
      );
    }
    const documents = baselineFromStartingPlan(
      planFreshWorld({
        worldId: scopeId,
        worldName: SANDBOX_NAME,
        description: '',
        userId: SANDBOX_OWNER,
        season: start.seasonId,
        release: start.release,
        simulation: start.simulation,
        fixture: null,
        simulationDraft: start.simulationDraft,
        financialSha256: start.sha256,
        serverTimestamp: now,
      })
    );
    // The free-agent pool: players on no roster at the start.
    for (const agent of start.freeAgents) {
      documents[`${SANDBOX_FREE_AGENTS}/${agent.playerId}`] = { ...agent };
    }
    return documents;
  };
}

async function resolveDeps(deps: BrowserSandboxDeps) {
  const pin = deps.sourceVersion
    ? null
    : await (deps.currentPin ?? (() => currentSandboxStartPin()))();
  return {
    storage: deps.storage ? Promise.resolve(deps.storage) : defaultStorage(),
    sourceVersion: deps.sourceVersion ?? pin!.startId,
    // The bundled start stands in only while the server is unreachable or no
    // snapshot exists: it never replaces a Sandbox on a newer start.
    fallback: Boolean(pin?.bundled),
    loadStart: deps.loadStart ?? (() => loadSandboxStart(pin ?? undefined)),
    now: deps.now ?? (() => new Date().toISOString()),
  };
}

/** Opens (or creates) this browser's Sandbox and makes it the active one. */
export async function openBrowserSandbox(
  deps: BrowserSandboxDeps = {}
): Promise<SandboxStore> {
  const resolved = await resolveDeps(deps);
  const storage = await resolved.storage;
  const buildBaseline = baselineBuilder(resolved.loadStart, resolved.now);
  let store = await openSandbox({
    storage,
    currentSourceVersion: resolved.sourceVersion,
    buildBaseline,
    now: resolved.now,
    newInstanceId: deps.newInstanceId,
  });
  // A Sandbox with no moves on older starting data has nothing to keep, so
  // it starts again on the current data. One with moves keeps its own data
  // until the visitor resets it.
  if (
    store.version.sourceVersion !== resolved.sourceVersion &&
    store.version.revision === 0 &&
    !resolved.fallback
  ) {
    try {
      // Replace only the exact untouched checkpoint checked above: a move
      // another tab saved in between keeps the Sandbox as it is.
      store = await resetSandbox({
        storage,
        sourceVersion: resolved.sourceVersion,
        buildBaseline,
        now: resolved.now,
        expected: { generation: store.version.generation, revision: 0 },
      });
    } catch (error) {
      if (!(error instanceof WorkspaceStoreError) || error.code !== 'conflict')
        throw error;
      store = await openSandbox({
        storage,
        currentSourceVersion: resolved.sourceVersion,
        buildBaseline,
        now: resolved.now,
      });
    }
  }
  registerActiveSandbox(store);
  if (!deps.storage) void requestPersistentSandboxStorage();
  return store;
}

/** Reset: a fresh generation on the current data; old moves are gone. */
export async function resetBrowserSandbox(
  deps: BrowserSandboxDeps = {}
): Promise<SandboxStore> {
  const resolved = await resolveDeps(deps);
  const store = await resetSandbox({
    storage: await resolved.storage,
    sourceVersion: resolved.sourceVersion,
    buildBaseline: baselineBuilder(resolved.loadStart, resolved.now),
    now: resolved.now,
  });
  registerActiveSandbox(store);
  return store;
}

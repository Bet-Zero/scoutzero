/**
 * Opens this browser's Sandbox: the stored one if it exists, otherwise a new
 * one built from the pinned public contract release by the same starting-
 * world builder a saved World uses (PLAN_FINAL §3.1, §5). No account,
 * network write or Firestore document is involved.
 *
 * The starting state is the no-package World: the release's contract
 * baselines and metadata, with untouched teams read from the same base
 * teams a no-package World falls back to.
 */
import {
  BUNDLED_CONTRACT_SOURCE_RELEASE_PIN,
  loadBundledContractSourceRelease,
} from '@/features/architect/utils/contractSource/contractSourceRelease';
import type { ContractSourceRelease } from '@/schemas/contractSourceRelease';
import { resolveFreshWorldSeason } from '../../../../functions/src/architect/contractBaselineDocuments';
import { planFreshWorld } from '../../../../functions/src/architect/startingWorldDocuments';
import {
  createIndexedDbSandboxStorage,
  openSandboxDatabase,
  requestPersistentSandboxStorage,
} from './indexedDbSandboxStorage';
import { baselineFromStartingPlan } from './sandboxBaseline';
import {
  openSandbox,
  resetSandbox,
  type SandboxCheckpointStorage,
  type SandboxStore,
} from './sandboxStore';
import { registerActiveSandbox } from './workspaceRegistry';
import type { WorkspaceData } from './workspaceStore';

/** The owner recorded in a Sandbox's metadata. It grants nothing. */
export const SANDBOX_OWNER = 'sandbox-local';
export const SANDBOX_NAME = 'Sandbox';

export function sandboxSourceVersion(
  release: Pick<ContractSourceRelease, 'releaseId' | 'releaseVersion'>
): string {
  return `${release.releaseId}@v${release.releaseVersion}`;
}

export type BrowserSandboxDeps = {
  storage?: SandboxCheckpointStorage;
  /** The pinned release a new Sandbox starts from. */
  releasePin?: Pick<ContractSourceRelease, 'releaseId' | 'releaseVersion'>;
  loadRelease?: () => Promise<ContractSourceRelease>;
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
 * Builds a new Sandbox's starting documents. The release is fetched only
 * here: an existing Sandbox reopens from its own stored baseline.
 */
function baselineBuilder(
  loadRelease: () => Promise<ContractSourceRelease>,
  now: () => string
): (
  sourceVersion: string,
  scopeId: string
) => Promise<Record<string, WorkspaceData>> {
  return async (sourceVersion, scopeId) => {
    const release = await loadRelease();
    if (sourceVersion !== sandboxSourceVersion(release)) {
      throw new Error(
        `Sandbox starting data ${sourceVersion} is not the loaded release.`
      );
    }
    return baselineFromStartingPlan(
      planFreshWorld({
        worldId: scopeId,
        worldName: SANDBOX_NAME,
        description: '',
        userId: SANDBOX_OWNER,
        season: resolveFreshWorldSeason(release, null),
        release,
        simulation: null,
        fixture: null,
        simulationDraft: null,
        financialSha256: undefined,
        serverTimestamp: now,
      })
    );
  };
}

function resolveDeps(deps: BrowserSandboxDeps) {
  return {
    storage: deps.storage ? Promise.resolve(deps.storage) : defaultStorage(),
    sourceVersion: sandboxSourceVersion(
      deps.releasePin ?? BUNDLED_CONTRACT_SOURCE_RELEASE_PIN
    ),
    loadRelease: deps.loadRelease ?? loadBundledContractSourceRelease,
    now: deps.now ?? (() => new Date().toISOString()),
  };
}

/** Opens (or creates) this browser's Sandbox and makes it the active one. */
export async function openBrowserSandbox(
  deps: BrowserSandboxDeps = {}
): Promise<SandboxStore> {
  const resolved = resolveDeps(deps);
  const store = await openSandbox({
    storage: await resolved.storage,
    currentSourceVersion: resolved.sourceVersion,
    buildBaseline: baselineBuilder(resolved.loadRelease, resolved.now),
    now: resolved.now,
    newInstanceId: deps.newInstanceId,
  });
  registerActiveSandbox(store);
  if (!deps.storage) void requestPersistentSandboxStorage();
  return store;
}

/** Reset: a fresh generation on the current release; old moves are gone. */
export async function resetBrowserSandbox(
  deps: BrowserSandboxDeps = {}
): Promise<SandboxStore> {
  const resolved = resolveDeps(deps);
  const store = await resetSandbox({
    storage: await resolved.storage,
    sourceVersion: resolved.sourceVersion,
    buildBaseline: baselineBuilder(resolved.loadRelease, resolved.now),
    now: resolved.now,
  });
  registerActiveSandbox(store);
  return store;
}

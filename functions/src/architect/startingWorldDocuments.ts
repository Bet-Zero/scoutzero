/**
 * Pure construction of a world's starting documents (metadata, contract
 * baseline shards, team snapshots, draft root and entitlements).
 *
 * Sandbox calls `planFreshWorld` to build, in the browser, the same starting
 * state the trusted initializer writes for the same inputs. Nothing here reads
 * files, the network or the Admin SDK; callers supply timestamps.
 *
 * The trusted initializer also uses startingTeamDocuments for fresh
 * simulation teams. The write parity test covers the entire fresh plan.
 */
import {
  buildTrustedContractBaselineDocuments,
  trustedContractBaselineMetadata,
  type TrustedContractRelease,
} from './contractBaselineDocuments.js';

type JsonRecord = Record<string, unknown>;

export const RIGHTS_LEDGER_WORLD_VERSION = 1;
export const CONTRACT_BASELINES_SUBCOLLECTION = 'contractBaselines';
export const SIMULATION_NAME_PREFIX = 'SIMULATION — ';
export const SIMULATION_DESCRIPTION_NOTE =
  'Public-data simulation. Unidentified grievances and first-round Required Tenders are assumed not applicable only where explicitly recorded; this is not certified historical compliance.';

/** The parts of a SIMULATION financial package this builder reads. */
export type StartingFinancialPackage = {
  asOf: string;
  seasonId: string;
  teams: Record<string, Record<string, unknown>>;
};

/** A loaded draft baseline: the immutable release plus its world metadata. */
export type StartingDraftBaseline = {
  baseline: {
    asOf: string;
    seasonId: string;
    initialTeams: Record<
      string,
      Record<string, unknown> & { entitlementIds?: unknown }
    >;
    retainedEntitlements: Record<string, Record<string, unknown>>;
  } & Record<string, unknown>;
  metadata: Record<string, unknown>;
};

/** One document, addressed relative to the world document. */
export type StartingWorldDocument = {
  path: readonly string[];
  data: JsonRecord;
};

export function defaultWorldStats(): JsonRecord {
  return {
    totalTrades: 0,
    totalSignings: 0,
    totalWaives: 0,
    totalRenounces: 0,
    teamsInvolved: 0,
  };
}

export function freshWorldMetadata(args: {
  worldId: string;
  worldName: string;
  description: string;
  userId: string;
  season: string;
  releaseEffectiveAt: string;
  contractMetadata: JsonRecord;
  serverTimestamp: () => unknown;
}): JsonRecord {
  return {
    worldId: args.worldId,
    worldName: args.worldName,
    description: args.description,
    createdBy: args.userId,
    createdAt: args.serverTimestamp(),
    lastModifiedAt: args.serverTimestamp(),
    currentSeason: args.season,
    baselineSeason: args.season,
    parentWorldId: null,
    branchedFrom: null,
    childWorlds: [],
    modifiedTeams: [],
    actionCount: 0,
    tags: [],
    isArchived: false,
    isFavorite: false,
    stats: defaultWorldStats(),
    rightsLedgerVersion: RIGHTS_LEDGER_WORLD_VERSION,
    asOfDate: args.releaseEffectiveAt.slice(0, 10),
    ...args.contractMetadata,
  };
}

export function applySimulationFinancialMetadata(
  metadata: JsonRecord,
  args: {
    simulation: StartingFinancialPackage;
    release: Pick<TrustedContractRelease, 'effectiveAt'>;
    season: string;
    worldName: string;
    description: string;
    financialSha256: string | undefined;
  }
): void {
  if (
    args.simulation.asOf !== args.release.effectiveAt ||
    args.simulation.seasonId !== args.season
  )
    throw new Error('Simulation and Contract baseline dates differ.');
  Object.assign(metadata, {
    simulationFinancialBaseline: {
      classification: 'SIMULATION',
      asOf: args.simulation.asOf,
      sha256: args.financialSha256,
    },
    worldName: `${SIMULATION_NAME_PREFIX}${args.worldName}`,
    description: `${args.description}\n${SIMULATION_DESCRIPTION_NOTE}`,
  });
}

export function applyFixtureDraftMetadata(
  metadata: JsonRecord,
  args: {
    fixture: StartingDraftBaseline;
    simulation: StartingFinancialPackage | null;
    release: Pick<TrustedContractRelease, 'effectiveAt'>;
    season: string;
    worldName: string;
  }
): void {
  if (args.simulation)
    throw new Error(
      'Software draft fixtures and public-data simulation inputs cannot be combined.'
    );
  if (
    args.fixture.baseline.asOf !== args.release.effectiveAt ||
    args.fixture.baseline.seasonId !== args.season
  )
    throw new Error('Draft and Contract baseline dates differ.');
  Object.assign(metadata, {
    draftBaseline: args.fixture.metadata,
    draftInventoryRevision: 0,
    draftWorldTransfers: [],
    worldName: `Software fixture — ${args.worldName}`,
  });
}

export function applySimulationDraftMetadata(
  metadata: JsonRecord,
  args: {
    draft: StartingDraftBaseline;
    simulation: StartingFinancialPackage | null;
    fixture: StartingDraftBaseline | null;
    release: Pick<TrustedContractRelease, 'effectiveAt'>;
    season: string;
  }
): void {
  if (!args.simulation || args.fixture)
    throw new Error(
      'A SIMULATION draft baseline requires the SIMULATION financial baseline and no software fixture.'
    );
  if (
    args.draft.baseline.asOf !== args.release.effectiveAt ||
    args.draft.baseline.seasonId !== args.season
  )
    throw new Error('Draft and Contract baseline dates differ.');
  const financialTeams = Object.keys(args.simulation.teams).sort();
  if (
    financialTeams.join() !==
    Object.keys(args.draft.baseline.initialTeams).sort().join()
  )
    throw new Error(
      'SIMULATION draft and financial baselines cover different teams.'
    );
  Object.assign(metadata, {
    draftBaseline: args.draft.metadata,
    draftInventoryRevision: 0,
    draftWorldTransfers: [],
  });
}

/** The World ID placeholder in starting rights ledgers (scripts/architect/startingRights.ts). */
export const STARTING_WORLD_ID = '__starting-world__';

/**
 * A team's starting rights ledger names the World it belongs to; the
 * starting data carries a placeholder, replaced here with the real ID.
 */
export function withWorldRightsLedger(
  team: JsonRecord,
  worldId: string
): JsonRecord {
  const ledger = team.rightsLedger as JsonRecord | undefined;
  if (!ledger || ledger.worldId !== STARTING_WORLD_ID) return team;
  const events = (ledger.events as JsonRecord[] | undefined) ?? [];
  return {
    ...team,
    rightsLedger: {
      ...ledger,
      worldId,
      events: events.map((event) =>
        event.worldId === STARTING_WORLD_ID ? { ...event, worldId } : event
      ),
    },
  };
}

/** Bind each fresh team's rights to this World and custody to its draft. */
export function startingTeamDocuments(
  worldId: string,
  simulation: StartingFinancialPackage,
  draft: StartingDraftBaseline | null
): [string, JsonRecord][] {
  return Object.entries(simulation.teams).map(([code, source]) => {
    const team = withWorldRightsLedger(source, worldId);
    return [
      code,
      draft
        ? {
            ...team,
            entitlementIds: draft.baseline.initialTeams[code].entitlementIds,
          }
        : team,
    ];
  });
}

/**
 * Every starting document in write order. `staged` documents (full
 * SIMULATION teams) are written in small batches before the world document
 * exists; `atomic` documents are created in one batch with the world document.
 */
export function startingWorldWrites(args: {
  worldId: string;
  contractDocuments: readonly ({ shardId: string } & JsonRecord)[];
  simulation: StartingFinancialPackage | null;
  simulationDraft: StartingDraftBaseline | null;
  fixture: StartingDraftBaseline | null;
  copiedDraftRoot?: JsonRecord | null;
}): { staged: StartingWorldDocument[]; atomic: StartingWorldDocument[] } {
  const staged: StartingWorldDocument[] = args.simulation
    ? startingTeamDocuments(
        args.worldId,
        args.simulation,
        args.simulationDraft
      ).map(([code, data]) => ({ path: ['teams', code], data }))
    : [];
  const atomic: StartingWorldDocument[] = args.contractDocuments.map(
    (document) => ({
      path: [CONTRACT_BASELINES_SUBCOLLECTION, document.shardId],
      data: document,
    })
  );
  if (args.fixture) {
    atomic.push({
      path: ['draftBaselines', 'root'],
      data: { worldId: args.worldId, release: args.fixture.baseline },
    });
    for (const [code, team] of Object.entries(
      args.fixture.baseline.initialTeams
    ))
      atomic.push({ path: ['teams', code], data: team });
    for (const [id, entitlement] of Object.entries(
      args.fixture.baseline.retainedEntitlements
    ))
      atomic.push({ path: ['entitlements', id], data: entitlement });
  }
  if (args.simulationDraft) {
    atomic.push({
      path: ['draftBaselines', 'root'],
      data: { worldId: args.worldId, release: args.simulationDraft.baseline },
    });
    for (const [id, entitlement] of Object.entries(
      args.simulationDraft.baseline.retainedEntitlements
    ))
      atomic.push({ path: ['entitlements', id], data: entitlement });
  }
  if (args.copiedDraftRoot) {
    // The client copies mutable world state; the immutable draft source
    // can only be carried by the trusted route.
    atomic.push({
      path: ['draftBaselines', 'root'],
      data: { worldId: args.worldId, release: args.copiedDraftRoot },
    });
  }
  return { staged, atomic };
}

/**
 * The complete fresh starting state for one scope ID, from already-loaded
 * and verified inputs. Identical to what the trusted initializer writes for
 * the same inputs (pinned by `initializeWorldService.writes.test.ts`).
 */
export function planFreshWorld(args: {
  worldId: string;
  worldName: string;
  description: string;
  userId: string;
  season: string;
  release: TrustedContractRelease;
  simulation: StartingFinancialPackage | null;
  fixture: StartingDraftBaseline | null;
  simulationDraft: StartingDraftBaseline | null;
  financialSha256: string | undefined;
  serverTimestamp: () => unknown;
}): {
  metadata: JsonRecord;
  contractMetadata: JsonRecord;
  staged: StartingWorldDocument[];
  atomic: StartingWorldDocument[];
} {
  const contractMetadata = trustedContractBaselineMetadata(args.release);
  const contractDocuments = buildTrustedContractBaselineDocuments(
    args.release,
    args.worldId
  );
  const metadata = freshWorldMetadata({
    worldId: args.worldId,
    worldName: args.worldName,
    description: args.description,
    userId: args.userId,
    season: args.season,
    releaseEffectiveAt: args.release.effectiveAt,
    contractMetadata,
    serverTimestamp: args.serverTimestamp,
  });
  if (args.simulation)
    applySimulationFinancialMetadata(metadata, {
      simulation: args.simulation,
      release: args.release,
      season: args.season,
      worldName: args.worldName,
      description: args.description,
      financialSha256: args.financialSha256,
    });
  if (args.fixture)
    applyFixtureDraftMetadata(metadata, {
      fixture: args.fixture,
      simulation: args.simulation,
      release: args.release,
      season: args.season,
      worldName: args.worldName,
    });
  if (args.simulationDraft)
    applySimulationDraftMetadata(metadata, {
      draft: args.simulationDraft,
      simulation: args.simulation,
      fixture: args.fixture,
      release: args.release,
      season: args.season,
    });
  const writes = startingWorldWrites({
    worldId: args.worldId,
    contractDocuments,
    simulation: args.simulation,
    simulationDraft: args.simulationDraft,
    fixture: args.fixture,
  });
  return { metadata, contractMetadata, ...writes };
}

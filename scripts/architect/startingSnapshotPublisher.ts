/**
 * Builds the next Architect starting snapshot and publishes it to Firestore
 * (functions/src/architect/startingSnapshots.ts).
 *
 * The next snapshot is the current one with the repository's collected NBA
 * data applied: Mid-Levels in their slots and every player's years of
 * service (worldPackageCorrections.ts), extension evidence on every rostered
 * contract (contractExtensionEvidence.ts), and the Sandbox's free-agent pool.
 * Every existing check runs before anything is written:
 *
 *   - World creation's own package parsers and coverage checks;
 *   - the full contract source check, source-trace scrub and private/public
 *     World parity (publicSandboxStart.ts, startParity.ts);
 *   - the free-agent pool's checks (sandboxFreeAgents.ts).
 *
 * A snapshot identical to the current one is not published again.
 */
import { createHash } from 'node:crypto';
import { brotliDecompressSync } from 'node:zlib';
import type { Firestore } from 'firebase-admin/firestore';
import { parseSimulationDraftBaseline } from '../../functions/src/architect/simulationDraftBaseline';
import { parseSimulationFinancialBaseline } from '../../functions/src/architect/simulationFinancialBaseline';
import { PRIVATE_PACKAGES_COLLECTION } from '../../functions/src/architect/simulationPackageSource';
import {
  publishStartingSnapshot,
  readCurrentStartingSnapshot,
  readPublicStart,
} from '../../functions/src/architect/startingSnapshots';
import { buildPublicSandboxStart } from './publicSandboxStart';
import { buildSandboxFreeAgents, withFreeAgents } from './sandboxFreeAgents';
import { assertStartParity } from './startParity';
import { type HoldRightsFile, withStartingRights } from './startingRights';
import {
  correctWorldFinancialPackage,
  playersWithLastSeasonContract,
  withContractCorrections,
  type YearsOfServiceRecord,
} from './worldPackageCorrections';
import {
  withExtensionEvidence,
  type ContractCorrectionsFile,
  type NbaContractHistoryFile,
  type OptionDecisionsFile,
} from './contractExtensionEvidence';
import type { LeagueSeasonFacts } from '../../src/features/architect/utils/contractSource/extensionEvidence';
import type { MaxContractPercentagesFile } from './maxContractPercentages';

const sha256 = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');

export type SnapshotData = {
  /** scripts/architect/data/nba-years-of-service-<date>.json */
  yearsOfService: { players: YearsOfServiceRecord[] };
  /** scripts/architect/data/sandbox-free-agents-<date>.json */
  freeAgents: { players: { playerId: string; displayName: string }[] };
  /** server/assets/contract-source-releases/salaryswish-retained-2026-06-05-v1.json */
  june5Release: unknown;
  /** scripts/architect/data/nba-contract-history-<date>.json */
  contractHistory: NbaContractHistoryFile;
  /** scripts/architect/data/league-season-<season>.json */
  leagueSeason: LeagueSeasonFacts;
  /** scripts/architect/data/option-decisions-<date>.json */
  optionDecisions?: OptionDecisionsFile;
  /** scripts/architect/data/nba-hold-rights-<date>.json */
  holdRights?: HoldRightsFile;
  /** scripts/architect/data/contract-corrections-<date>.json */
  contractCorrections?: ContractCorrectionsFile;
  /** scripts/architect/data/contract-max-percentages-<date>.json */
  maxPercentages?: MaxContractPercentagesFile;
};

async function readPackage(db: Firestore, kind: 'financial' | 'draft', digest: string) {
  const doc = await db.collection(PRIVATE_PACKAGES_COLLECTION).doc(`${kind}-${digest}`).get();
  const brotli = doc.data()?.brotli;
  if (!Buffer.isBuffer(brotli)) throw new Error(`The ${kind} package ${digest} is not in Firestore.`);
  const bytes = brotliDecompressSync(brotli, { maxOutputLength: 32 * 1024 * 1024 });
  if (sha256(bytes) !== digest) throw new Error(`The ${kind} package ${digest} does not match its name.`);
  return bytes;
}

/**
 * Brings the current packages up to date before the checks run (the data
 * refresh, startingDataRefresh.ts). Returns null when nothing changed.
 */
export type SnapshotRefresh = (base: {
  financial: Record<string, unknown>;
  draftBytes: Buffer;
}) => Promise<{
  financial: Record<string, unknown>;
  draftBytes: Buffer;
  summary: Record<string, unknown>;
  /** Years of service for players new since the years-of-service file. */
  yearsOfService?: YearsOfServiceRecord[];
  /** The NBA contract history at the refresh date. */
  contractHistory?: NbaContractHistoryFile;
  /** Waived players who left a rebuilt team and join the free-agent pool. */
  freeAgentsAdded?: PoolPlayer[];
} | null>;

/** One entry per player, first name wins, none on a roster. */
type PoolPlayer = {
  playerId: string;
  displayName: string;
  lastTeam?: string | null;
  profile?: Record<string, unknown> | null;
  yearsOfService?: number | null;
};
/**
 * One entry per player, none on a roster. Entries come oldest source first
 * (committed list, current pool, this refresh): the first display name is
 * kept, and the newest last team, profile and years of service win.
 */
export function mergePool(players: readonly PoolPlayer[], rostered: ReadonlySet<string>): PoolPlayer[] {
  const byId = new Map<string, PoolPlayer>();
  for (const player of players) {
    if (rostered.has(player.playerId)) continue;
    const seen = byId.get(player.playerId);
    if (!seen) {
      byId.set(player.playerId, { ...player });
      continue;
    }
    if (player.lastTeam !== undefined) seen.lastTeam = player.lastTeam;
    if (player.profile) seen.profile = player.profile;
    if (player.yearsOfService !== undefined) seen.yearsOfService = player.yearsOfService;
  }
  return [...byId.values()];
}

/** The current snapshot's free-agent pool (player ID and name). */
async function currentPool(db: Firestore, current: { snapshotId: string; startSha256: string }) {
  const start = JSON.parse(await readPublicStart(db, current)) as {
    freeAgents?: { playerId: string; displayName: string; lastTeam: string | null; bio: Record<string, unknown> }[];
  };
  // The published entry is his profile when the June 5 release has none.
  return (start.freeAgents ?? []).map((agent) => ({
    playerId: agent.playerId,
    displayName: agent.displayName,
    lastTeam: agent.lastTeam,
    profile: { displayName: agent.displayName, teamCode: agent.lastTeam, bio: agent.bio },
    yearsOfService: (agent.bio?.yearsOfService ?? null) as number | null,
  }));
}

/** A refresh's placeholder IDs (stale cap holds) must all be gone after the corrections. */
export function assertNoPlaceholderHolds(financial: Record<string, unknown>) {
  type Holds = { capHolds?: { playerId?: unknown }[] };
  const leftover = Object.values(financial.teams as Record<string, Holds & { baseline?: Holds }>)
    .flatMap((team) => [...(team.capHolds ?? []), ...(team.baseline?.capHolds ?? [])])
    .filter((hold) => String(hold.playerId).startsWith('tmp_stale_hold_'));
  if (leftover.length)
    throw new Error(`Placeholder cap-hold IDs left after corrections: ${leftover.map((hold) => hold.playerId).join(', ')}`);
}

/** Everything a snapshot needs, checked; nothing is written. */
export async function prepareStartingSnapshot(args: {
  db: Firestore;
  data: SnapshotData;
  /** Used only before the first snapshot: the deployment's current pins. */
  bootstrap?: { financialSha256: string; draftSha256: string };
  refresh?: SnapshotRefresh;
}) {
  const current = await readCurrentStartingSnapshot(args.db);
  const base = current ?? (args.bootstrap ? { ...args.bootstrap, snapshotId: null } : null);
  if (!base) throw new Error('No current snapshot, and no bootstrap pins were given.');
  const baseFinancial = await readPackage(args.db, 'financial', base.financialSha256);
  const currentDraftBytes = await readPackage(args.db, 'draft', base.draftSha256);

  const currentFinancialJson = JSON.parse(baseFinancial.toString('utf8'));
  const refreshed = args.refresh
    ? await args.refresh({ financial: currentFinancialJson, draftBytes: currentDraftBytes })
    : null;
  // A snapshot made by a refresh has players and dates newer than the data
  // files (years of service, contract history, free agents). With nothing new
  // to refresh, those files cannot check it again: it stands as published.
  if (!refreshed && current && String(currentFinancialJson.asOf).slice(0, 10) > args.data.contractHistory.throughDate)
    return {
      current,
      unchanged: true,
      input: null,
      summary: {
        snapshotId: current.snapshotId,
        previousSnapshotId: current.snapshotId,
        kept: `The current snapshot is from a refresh (${String(currentFinancialJson.asOf).slice(0, 10)}), newer than the data files (${args.data.contractHistory.throughDate}); no new moves, so it stays.`,
        refresh: null,
      },
    } as const;
  const baseFinancialJson = refreshed?.financial ?? currentFinancialJson;
  const draftBytes = refreshed?.draftBytes ?? currentDraftBytes;
  const yearsOfServiceRecords = [
    ...args.data.yearsOfService.players,
    ...(refreshed?.yearsOfService ?? []).filter(
      (record) => !args.data.yearsOfService.players.some((known) => known.playerId === record.playerId)
    ),
  ];
  const corrected = correctWorldFinancialPackage(
    baseFinancialJson,
    yearsOfServiceRecords,
    playersWithLastSeasonContract(args.data.june5Release, String(baseFinancialJson.seasonId))
  );
  assertNoPlaceholderHolds(corrected.financial);
  // Owner-recorded contract corrections on the team books; the contract
  // release gets the same ones in withExtensionEvidence below.
  const contractCorrected = withContractCorrections(
    corrected.financial,
    args.data.contractCorrections?.corrections ?? []
  );
  const yearsOfService = new Map(
    yearsOfServiceRecords.map((record) => [record.playerId, record.yearsOfService])
  );
  // Rights history for each current-Season cap hold (startingRights.ts).
  const withRights = args.data.holdRights
    ? withStartingRights(contractCorrected.financial, {
        holdRights: args.data.holdRights,
        june5Release: args.data.june5Release,
        yearsOfService,
        salaryCap: Number(
          args.data.leagueSeason.salaryCaps[String(args.data.leagueSeason.signingSalaryCapYear)]
        ),
      })
    : contractCorrected.financial;
  const extended = await withExtensionEvidence(withRights, {
    history: refreshed?.contractHistory ?? args.data.contractHistory,
    yearsOfService,
    league: args.data.leagueSeason,
    optionDecisions: args.data.optionDecisions,
    contractCorrections: args.data.contractCorrections,
    maxPercentages: args.data.maxPercentages,
  });
  const financialBytes = Buffer.from(JSON.stringify(extended.financial));

  // World creation's own checks, then the installer's coverage checks.
  const finance = parseSimulationFinancialBaseline(financialBytes);
  const draft = parseSimulationDraftBaseline(draftBytes);
  if (
    finance.seasonId !== draft.baseline.seasonId ||
    finance.asOf !== draft.baseline.asOf ||
    Object.keys(finance.teams).sort().join() !== Object.keys(draft.baseline.initialTeams).sort().join()
  )
    throw new Error('The financial and draft packages cover different dates or teams.');

  // Source check, scrub and parity, then the free-agent pool.
  const built = await buildPublicSandboxStart({ financialBytes, draftBytes });
  const parityDocuments = assertStartParity(built);
  const rosteredPlayerIds = new Set(built.start.contracts.records.map((record) => record.playerId));
  // With a refresh the pool carries forward: the committed list and the
  // current snapshot's pool, plus waived players who left a rebuilt team,
  // minus anyone now on a roster. Without a refresh a rostered pool player is
  // still a data error (the check below).
  const poolPlayers = refreshed
    ? mergePool(
        [
          ...args.data.freeAgents.players,
          ...(current ? await currentPool(args.db, current) : []),
          ...(refreshed.freeAgentsAdded ?? []),
        ],
        rosteredPlayerIds
      )
    : args.data.freeAgents.players;
  const freeAgents = await buildSandboxFreeAgents({
    june5Release: args.data.june5Release,
    players: poolPlayers,
    yearsOfService,
    rosteredPlayerIds,
  });

  // The snapshot's name comes from its contents.
  const provisional = withFreeAgents(built.start as never, freeAgents, 'scoutzero-start-pending');
  const financialSha256 = sha256(financialBytes);
  const draftSha256 = sha256(draftBytes);
  const key = sha256(`${financialSha256}|${draftSha256}|${provisional.sha256}`).slice(0, 12);
  const snapshotId = `${finance.asOf.slice(0, 10)}-${key}`;
  const startId = `scoutzero-start-${snapshotId}`;
  const publicStart = withFreeAgents(built.start as never, freeAgents, startId);

  return {
    current,
    unchanged: current?.snapshotId === snapshotId,
    input: {
      snapshotId,
      asOf: finance.asOf,
      seasonId: finance.seasonId,
      financialBytes,
      draftBytes,
      startId,
      publicStartText: publicStart.text,
    },
    summary: {
      snapshotId,
      previousSnapshotId: current?.snapshotId ?? null,
      financialSha256,
      draftSha256,
      startSha256: publicStart.sha256,
      mleSlotsMoved: corrected.mleMoved.map((entry) => `${entry.team}:${entry.slot}`),
      rosteredYearsOfServiceChanged: corrected.yearsOfServiceChanges.length,
      contractCorrections: contractCorrected.changes,
      contractReleaseRebuilt: extended.releaseChanged,
      contractsWithExtensionEvidence: extended.contractsWithEvidence,
      freeAgents: freeAgents.length,
      freeAgentsWithYearsOfService: freeAgents.filter((agent) => agent.bio.yearsOfService != null)
        .length,
      parityDocuments,
      refresh: refreshed?.summary ?? null,
    },
  };
}

/** Prepares, checks and (unless unchanged) publishes, then moves the current reference. */
export async function publishNextStartingSnapshot(args: {
  db: Firestore;
  data: SnapshotData;
  bootstrap?: { financialSha256: string; draftSha256: string };
  refresh?: SnapshotRefresh;
  publishedBy: string;
  now: () => string;
  dryRun?: boolean;
}) {
  const prepared = await prepareStartingSnapshot(args);
  if (!prepared.input || prepared.unchanged || args.dryRun)
    return { published: false, unchanged: prepared.unchanged, ...prepared.summary };
  const result = await publishStartingSnapshot(args.db, {
    ...prepared.input,
    checks: {
      packageParsers: 'passed',
      coverage: 'passed',
      contractSourceCheck: 'passed',
      extensionEvidence: `passed (${prepared.summary.contractsWithExtensionEvidence} contracts)`,
      sourceTraceScrub: 'passed',
      worldParity: `passed (${prepared.summary.parityDocuments} documents)`,
      freeAgentPool: 'passed',
    },
    publishedBy: args.publishedBy,
    now: args.now,
    expectedCurrentSnapshotId: prepared.current?.snapshotId ?? null,
  });
  return {
    published: true,
    unchanged: false,
    referenceMoved: result.referenceMoved,
    packagesCreated: result.packagesCreated,
    ...prepared.summary,
  };
}

/**
 * Team Data Loader with Fallback Chain
 *
 * Implements the fallback chain pattern: world snapshot -> parent world -> base
 * This enables efficient storage by only snapshotting modified teams.
 *
 * ARCHITECT READ-STACK LAYER: world-aware fallback-chain authority.
 * - Owns world -> parent world -> base resolution for team/player reads.
 * - Delegates base hydration to firebaseTeamPlanHelpers.ts.
 * - Dashboard consumers should use worldTeamData.ts when they need adapter-friendly team loads.
 *
 * @file src/utils/architect/teamLoader.ts
 * @module teamLoader
 */

import { readDraftSourceForWorld } from '@/features/architect/utils/entitlements/draftSourceBaseline';
import {
  worldStartPin,
  loadWorldStartingFreeAgents,
  type WorldStartPin,
} from '@/features/architect/workspace/sandboxStart';
import { hasGovernedWaiverTerminated } from './waivers/governedWaiverProjection';
import { leagueWaivers, releasedPlayer, SANDBOX_FREE_AGENTS } from '@/features/architect/workspace/sandboxFreeAgentPool';
import {
  sandboxCollection,
  sandboxDocument,
  sandboxStoreForScope,
} from '@/features/architect/workspace/workspaceRegistry';
import { getDoc, getDocs } from 'firebase/firestore';
import { getWorldMetadata } from '@/features/architect/utils/worldManager';
import { resolveWorldLineageIdsFromMetadata } from '@/features/architect/utils/worldManager.readUtils';
import { hydrateBaseTeam } from '@/features/architect/utils/firebaseTeamPlanHelpers';
import { synchronizeTeamTotalsSnapshot } from '@/features/architect/utils/capTotals/computeTeamCapTotals';
import { normalizeTeamExceptionOwnership } from '@/features/architect/utils/exceptions/exceptionOwnership';
import { toEndYear } from '@/features/architect/utils/seasonFormat';
import {
  baseTeamRef,
  basePlayerRef,
  worldTeamRef,
  worldTeamsCol,
  worldPlayerRef,
} from '@/features/architect/utils/architectFirestorePaths';
import {
  readArchitectPlayer,
  readArchitectRecord,
  readArchitectTeam,
  readArchitectString,
  type ArchitectBoundaryContract,
  type ArchitectBoundaryPlayer,
  type ArchitectBoundaryRecord,
  type ArchitectBoundarySalaryRow,
  type ArchitectBoundaryTeam,
} from '@/features/architect/utils/architectFirestoreBoundary';
import { parsePersistedTradeHardCapLedger } from '@/features/architect/utils/tradeMachine/utils/tradeHardCapLedgerAuthority';

type UnknownRecord = ArchitectBoundaryRecord;

interface WorldMetadataLike extends UnknownRecord {
  parentWorldId?: string | null;
}

type SalaryByYearEntry = ArchitectBoundarySalaryRow;
type ContractLike = ArchitectBoundaryContract;
type PlayerLike = ArchitectBoundaryPlayer;
type TeamLike = ArchitectBoundaryTeam;

function deriveTeamTotalsYear(
  team: TeamLike | null | undefined
): number | null {
  const seasonYear =
    typeof team?.season === 'string' ? toEndYear(team.season) : null;
  if (typeof seasonYear === 'number' && Number.isFinite(seasonYear)) {
    return seasonYear;
  }

  const yearKey = Number(team?.totals?.yearKey);
  return Number.isFinite(yearKey) ? yearKey : null;
}

function synchronizeLoadedTeam(team: TeamLike): TeamLike {
  const normalizedTeam = normalizeTeamExceptionOwnership(team) as TeamLike;
  const year = deriveTeamTotalsYear(team);
  return (
    (synchronizeTeamTotalsSnapshot(normalizedTeam, year) as TeamLike) ||
    normalizedTeam
  );
}

/**
 * Get team data with fallback chain
 *
 * Layer 2 of the Architect read stack.
 *
 * Fallback order:
 * 1. World snapshot (if worldId provided)
 * 2. Parent world snapshot (recursive)
 * 3. Base team (architect_baseTeams)
 *
 * @param worldId - World ID (null for base only)
 * @param teamCode - Team code (e.g., "LAL")
 * @returns Team data
 */
export async function getTeam(
  worldId: string | null,
  teamCode: string
): Promise<TeamLike> {
  if (!teamCode) {
    throw new Error('teamCode is required');
  }

  // Base mode: No world selected, return base team directly
  if (!worldId) {
    return await getBaseTeam(teamCode);
  }

  const worldLineage = await resolveWorldLineageIdsFromMetadata(
    worldId,
    getWorldMetadata
  );
  return getTeamFromTrustedLineage(worldLineage, teamCode);
}

async function getTeamFromTrustedLineage(
  worldLineage: readonly string[],
  teamCode: string,
  lookupStartIndex = 0
): Promise<TeamLike> {
  const worldId = worldLineage[lookupStartIndex];
  if (!worldId) {
    throw new Error('Authenticated world lineage is required');
  }

  // Try world snapshot first
  // Path: architect_worlds/{worldId}/teams/{teamCode}
  const worldSnapshotRef = worldTeamRef(worldId, teamCode);
  const sandbox = sandboxStoreForScope(worldId);
  const worldSnapshotSnap = sandbox
    ? await sandboxDocument(sandbox, `teams/${teamCode}`)
    : await getDoc(worldSnapshotRef);

  if (worldSnapshotSnap.exists()) {
    const snapshotData = readTeamDoc(
      worldSnapshotSnap.data(),
      teamCode,
      `architect_worlds/${worldId}/teams/${teamCode}`,
      worldLineage
    );
    // Hydrate roster from base players if needed
    return synchronizeLoadedTeam(
      await hydrateTeamFromSnapshot(snapshotData, teamCode, worldLineage)
    );
  }

  // Try authenticated ancestors without re-deriving lineage from Team data.
  for (const ancestorWorldId of worldLineage.slice(lookupStartIndex + 1)) {
    const ancestorSnapshot = await getDoc(
      worldTeamRef(ancestorWorldId, teamCode)
    );
    if (ancestorSnapshot.exists()) {
      const snapshotData = readTeamDoc(
        ancestorSnapshot.data(),
        teamCode,
        `architect_worlds/${ancestorWorldId}/teams/${teamCode}`,
        worldLineage
      );
      return synchronizeLoadedTeam(
        await hydrateTeamFromSnapshot(snapshotData, teamCode, worldLineage)
      );
    }
  }

  // Fall back to base
  return synchronizeLoadedTeam(await getBaseTeam(teamCode, worldLineage[0]));
}

/**
 * Get base team (no world context)
 *
 * Internal base fallback entry for the world-aware authority. Dashboard callers
 * should prefer loadWorldTeamData(...) unless they explicitly need layer 2.
 *
 * @param teamCode - Team code
 * @returns Base team data
 */
async function getBaseTeam(
  teamCode: string,
  worldId: string | null = null
): Promise<TeamLike> {
  const baseTeamSnap = await getDoc(baseTeamRef(teamCode));

  if (!baseTeamSnap.exists()) {
    throw new Error(`Base team ${teamCode} not found`);
  }

  const baseDoc = readTeamDoc(
    readDraftSourceForWorld(baseTeamSnap.data(), worldId, 'team'),
    teamCode,
    `architect_baseTeams/${teamCode}`
  );
  const hydratedTeam = await hydrateBaseTeam(teamCode, baseDoc);
  return synchronizeLoadedTeam(
    readTeamDoc(
      hydratedTeam,
      teamCode,
      `hydrated architect_baseTeams/${teamCode}`
    )
  );
}

/**
 * Hydrate team from snapshot data
 * Ensures roster is properly hydrated from base players
 *
 * @param snapshotData - Snapshot team data
 * @param teamCode - Team code
 * @returns Hydrated team data
 */
async function hydrateTeamFromSnapshot(
  snapshotData: TeamLike,
  teamCode: string,
  worldLineage: readonly string[]
): Promise<TeamLike> {
  const snapshotPlayers = snapshotData.players;

  // If snapshot already has hydrated roster, return as-is
  if (snapshotPlayers && snapshotPlayers.length && snapshotPlayers.length > 0) {
    return synchronizeLoadedTeam(snapshotData);
  }

  // Otherwise, hydrate from base players
  const hydratedTeam = await hydrateBaseTeam(teamCode, snapshotData, {
    worldLineage,
  });
  return synchronizeLoadedTeam(
    readTeamDoc(
      hydratedTeam,
      teamCode,
      `hydrated team snapshot ${teamCode}`,
      worldLineage
    )
  );
}

/**
 * Get all 30 teams for league view
 * Optimized: Batch read world snapshots first, then fill gaps from base
 *
 * @param worldId - World ID (null for base only)
 * @returns Array of all 30 teams
 */
export async function getLeague(worldId: string | null): Promise<TeamLike[]> {
  const TEAM_CODES = [
    'ATL',
    'BOS',
    'BKN',
    'CHA',
    'CHI',
    'CLE',
    'DAL',
    'DEN',
    'DET',
    'GSW',
    'HOU',
    'IND',
    'LAC',
    'LAL',
    'MEM',
    'MIA',
    'MIL',
    'MIN',
    'NOP',
    'NYK',
    'OKC',
    'ORL',
    'PHI',
    'PHX',
    'POR',
    'SAC',
    'SAS',
    'TOR',
    'UTA',
    'WAS',
  ];

  // Base mode: Read all from baseTeams
  if (!worldId) {
    return await Promise.all(TEAM_CODES.map((code) => getBaseTeam(code)));
  }

  const worldLineage = await resolveWorldLineageIdsFromMetadata(
    worldId,
    getWorldMetadata
  );

  // World mode: Batch read all world snapshots first
  // Path: architect_worlds/{worldId}/teams
  const snapshotCollectionRef = worldTeamsCol(worldId);
  const sandbox = sandboxStoreForScope(worldId);
  const snapshotQuery = sandbox
    ? await sandboxCollection(sandbox, 'teams')
    : await getDocs(snapshotCollectionRef);

  const snapshotMap = new Map<string, TeamLike>();
  snapshotQuery.docs.forEach((docSnap) => {
    snapshotMap.set(
      docSnap.id,
      readTeamDoc(
        docSnap.data(),
        docSnap.id,
        `architect_worlds/${worldId}/teams/${docSnap.id}`,
        worldLineage
      )
    );
  });

  // Load all teams: use snapshot if available, otherwise try parent or base
  const teams = await Promise.all(
    TEAM_CODES.map(async (code) => {
      const snapshotData = snapshotMap.get(code);
      if (snapshotData) {
        return await hydrateTeamFromSnapshot(snapshotData, code, worldLineage);
      }

      return worldLineage.length > 1
        ? getTeamFromTrustedLineage(worldLineage, code, 1)
        : getBaseTeam(code, worldId);
    })
  );

  return teams;
}

/**
 * Get player data with overrides
 *
 * Player override path: architect_worlds/{worldId}/teams/{teamCode}/players/{playerId}
 *
 * @param worldId - World ID (null for base only)
 * @param teamCode - Team code
 * @param playerId - Player ID
 * @returns Player data (merged with overrides if any)
 */
export async function getPlayer(
  worldId: string | null,
  teamCode: string,
  playerId: string,
  purpose?: 'signFreeAgent'
): Promise<PlayerLike> {
  if (!teamCode || !playerId) {
    throw new Error('teamCode and playerId are required');
  }

  const sandbox = worldId ? sandboxStoreForScope(worldId) : null;
  const metadata = worldId && !sandbox ? await getWorldMetadata(worldId) : null;
  const pin = worldStartPin(metadata);
  if (worldId && (sandbox || pin)) {
    return getSnapshotPlayer(worldId, teamCode, playerId, sandbox, pin, metadata?.asOfDate, purpose);
  }

  // Get base player
  const basePlayerSnap = await getDoc(basePlayerRef(playerId));
  if (!basePlayerSnap.exists()) {
    throw new Error(`Base player ${playerId} not found`);
  }
  const basePlayer = readPlayerDoc(
    basePlayerSnap.data(),
    playerId,
    `architect_basePlayers/${playerId}`
  );

  // Base mode: No world, return base player
  if (!worldId) {
    return basePlayer;
  }

  // Try world-specific player override
  // Path: architect_worlds/{worldId}/teams/{teamCode}/players/{playerId}
  const playerOverrideSnap = await getDoc(
    worldPlayerRef(worldId, teamCode, playerId)
  );

  if (playerOverrideSnap.exists()) {
    const override = readPlayerDoc(
      playerOverrideSnap.data(),
      playerId,
      `architect_worlds/${worldId}/teams/${teamCode}/players/${playerId}`
    );
    return mergePlayerOverride(basePlayer, override);
  }

  // Try parent world
  try {
    const worldMeta = readWorldMetadata(metadata);
    if (worldMeta.parentWorldId) {
      const parentPlayer = await getPlayer(
        worldMeta.parentWorldId,
        teamCode,
        playerId
      );
      if (parentPlayer) {
        return parentPlayer;
      }
    }
  } catch {
    // Continue to base fallback
  }

  // Fall back to base
  return basePlayer;
}

/**
 * Published Worlds and their copies contain every team and player override.
 * Reading a parent here would leak post-copy contract changes into the child.
 */
async function getSnapshotPlayer(
  worldId: string,
  teamCode: string,
  playerId: string,
  sandbox: ReturnType<typeof sandboxStoreForScope>,
  pin: WorldStartPin | null,
  asOfDate?: string | null,
  purpose?: 'signFreeAgent'
): Promise<PlayerLike> {
  const teamPath = `teams/${teamCode}`;
  const [teamSnap, overrideSnap] = await Promise.all([
    sandbox
      ? sandboxDocument(sandbox, teamPath)
      : getDoc(worldTeamRef(worldId, teamCode)),
    sandbox
      ? sandboxDocument(sandbox, `${teamPath}/players/${playerId}`)
      : getDoc(worldPlayerRef(worldId, teamCode, playerId)),
  ]);
  const team = readArchitectRecord(teamSnap.data());
  if (!team) throw new Error(`Team ${teamCode} is missing from this workspace.`);
  const carried = [team.players, team.roster]
    .flatMap((list) => (Array.isArray(list) ? list : []))
    .find((entry) => {
      const record = readArchitectRecord(entry);
      const id = record?.id ?? record?.playerId ?? record?.player_id ??
        readArchitectRecord(record?.bio)?.playerId;
      return id === playerId;
    });
  if (carried && purpose === 'signFreeAgent') {
    throw new Error(`This player is already on ${teamCode}. Reload the free-agent list.`);
  }
  const override = overrideSnap.exists()
    ? readPlayerDoc(
        overrideSnap.data(),
        playerId,
        `architect_worlds/${worldId}/${teamPath}/players/${playerId}`
      )
    : null;
  if (!carried) {
    // A stale selection must not sign an already-rostered player. Check the
    // saved rosters and waiver records before consulting the immutable pool.
    const snapshots = sandbox
      ? await sandboxCollection(sandbox, 'teams')
      : await getDocs(worldTeamsCol(worldId));
    const teams = snapshots.docs.map((snapshot) => ({
      ...readArchitectRecord(snapshot.data()), teamCode: snapshot.id,
    }));
    for (const input of teams) {
      const current = readArchitectRecord(input);
      for (const list of [current?.roster, current?.players]) {
        if (!Array.isArray(list)) continue;
        if (list.some((entry) => {
          const row = readArchitectRecord(entry);
          return (row?.playerId ?? row?.player_id ?? row?.id ?? entry) === playerId;
        })) {
          const scope = sandbox ? 'Sandbox' : 'World';
          throw new Error(`Player ${playerId} is not on ${teamCode} in this ${scope}. He is already on ${input.teamCode}.`);
        }
      }
    }
    const waivers = leagueWaivers(teams).filter((entry) => entry.playerId === playerId);
    const waiver = waivers.at(-1);
    if (waiver) {
      const date = sandbox ? (await getWorldMetadata(worldId)).asOfDate : asOfDate;
      if (!hasGovernedWaiverTerminated(date, waiver.expiresAt)) {
        throw new Error('This player is on waivers until ' + waiver.expiresAt + '.');
      }
      if (waivers.length > 1) {
        throw new Error('Successive waivers need a verified set-off calculation.');
      }
      if (waiver.tradedFromTeam === teamCode ||
          (waiver.teamId === teamCode && waiver.reacquisitionRestrictedUntil &&
           !hasGovernedWaiverTerminated(date, waiver.reacquisitionRestrictedUntil))) {
        throw new Error('This team cannot reacquire the waived player this season.');
      }
      return readPlayerDoc(releasedPlayer(waiver), playerId, 'saved waiver history');
    }
    if (override) return override;
    const agentPath = `${SANDBOX_FREE_AGENTS}/${playerId}`;
    const agent = sandbox
      ? await sandbox.get(agentPath)
      : pin && (await loadWorldStartingFreeAgents(pin)).find((row) => row.id === playerId);
    if (agent) {
      return readPlayerDoc(agent, playerId, `architect_worlds/${worldId}/${agentPath}`);
    }
    const scope = sandbox ? 'Sandbox' : 'World';
    throw new Error(`Player ${playerId} is not on ${teamCode} in this ${scope}.`);
  }
  const player = mergePlayerOverride(
    readPlayerDoc(carried, playerId, `architect_worlds/${worldId}/${teamPath}`),
    override
  );
  return withPublishedService(player, serviceByPlayer(team), playerId);
}

// The initial contract rows include explicit zero for rookies with no
// experience on their bio. Team writes retain players, not the source rows.
function serviceByPlayer(team: UnknownRecord): Map<string, number> {
  const services = new Map<string, number>();
  if (Array.isArray(team.activeContracts)) {
    for (const value of team.activeContracts) {
      const row = readArchitectRecord(value);
      const id = readArchitectString(row?.player_id ?? row?.playerId);
      const years = row?.yearsOfService;
      if (id && typeof years === 'number' && Number.isSafeInteger(years) && years >= 0) {
        services.set(id, years);
      }
    }
  }
  return services;
}

function withPublishedService(
  player: PlayerLike,
  services: Map<string, number>,
  id = readArchitectString(player.id ?? player.playerId ?? player.player_id ?? player.bio?.playerId)
): PlayerLike {
  const years = id && services.get(id);
  return typeof years === 'number'
    ? { ...player, bio: { ...player.bio, yearsOfService: years } }
    : player;
}

/**
 * Merge player override data with base player
 *
 * @param basePlayer - Base player data
 * @param override - Override data (partial)
 * @returns Merged player data
 */
export function mergePlayerOverride(
  basePlayer: PlayerLike,
  override: PlayerLike | null | undefined
): PlayerLike {
  if (!override) {
    return basePlayer;
  }

  // Deep merge: override takes precedence
  const merged: PlayerLike = { ...basePlayer };

  // Merge contract if override has contract changes
  if (override.contract) {
    const mergedContract: ContractLike = {
      ...(basePlayer.contract ?? {}),
      ...override.contract,
    };

    // Merge salariesByYear array if present
    if (override.contract.salariesByYear) {
      mergedContract.salariesByYear = mergeSalariesByYear(
        basePlayer.contract?.salariesByYear || [],
        override.contract.salariesByYear
      );
    }

    merged.contract = mergedContract;
  }

  // Merge bio if override has bio changes
  if (override.bio) {
    merged.bio = {
      ...(basePlayer.bio ?? {}),
      ...override.bio,
    };
  }

  // Merge other top-level fields
  Object.keys(override).forEach((key) => {
    if (key !== 'contract' && key !== 'bio') {
      merged[key] = override[key];
    }
  });

  return merged;
}

/**
 * Merge salariesByYear arrays
 * Override entries replace base entries for matching seasons
 *
 * @param baseSalaries - Base salariesByYear array
 * @param overrideSalaries - Override salariesByYear array
 * @returns Merged salariesByYear array
 */
function mergeSalariesByYear(
  baseSalaries: SalaryByYearEntry[],
  overrideSalaries: SalaryByYearEntry[] | undefined
): SalaryByYearEntry[] {
  if (!overrideSalaries || overrideSalaries.length === 0) {
    return baseSalaries;
  }

  const merged = [...baseSalaries];
  overrideSalaries.forEach((override) => {
    const idx = merged.findIndex((s) => s.season === override.season);
    if (idx >= 0) {
      // Replace existing entry
      merged[idx] = { ...merged[idx], ...override };
    } else {
      // Add new entry
      merged.push(override);
    }
  });

  // Sort by season
  return merged.sort((a, b) => {
    const aYear = parseInt(a.season.split('-')[0]);
    const bYear = parseInt(b.season.split('-')[0]);
    return aYear - bYear;
  });
}

function readTeamDoc(
  value: unknown,
  fallbackTeamCode: string,
  context: string,
  worldLineage: readonly string[] = []
): TeamLike {
  const team = readArchitectTeam(value, context, fallbackTeamCode);
  if (worldLineage.length && team.players && Array.isArray(team.activeContracts)) {
    const services = serviceByPlayer(team);
    team.players = team.players.map((player) => withPublishedService(player, services));
  }
  if (team.hardCapLedger === null) return team;
  if (team.hardCapLedger !== undefined) {
    const parsedLedger = parsePersistedTradeHardCapLedger(team.hardCapLedger, {
      containingTeamCode: fallbackTeamCode,
      worldLineage,
      cashLedger: team.cashLedger,
    });
    if (!parsedLedger.valid) {
      throw new Error(`${context}.hardCapLedger is not governed authority.`);
    }
    team.hardCapLedger = parsedLedger.entries;
  }
  return team;
}

function readPlayerDoc(
  value: unknown,
  fallbackPlayerId: string,
  context: string
): PlayerLike {
  return readArchitectPlayer(value, context, fallbackPlayerId);
}

function readWorldMetadata(value: unknown): WorldMetadataLike {
  const record = readArchitectRecord(value);
  if (!record) {
    return {};
  }

  return {
    ...record,
    parentWorldId: readArchitectString(record.parentWorldId) ?? null,
  };
}

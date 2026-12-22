/**
 * The Sandbox's free-agent pool: players on no roster at the start, kept in
 * the Sandbox itself (freeAgents/{playerId}). Free Agency lists these, not the
 * shared player collection, which also holds retired and overseas players.
 */
import type { FreeAgent } from '@/features/architect/GMDashboard/hooks/useArchitectState.types';
import { GovernedWaiverLifecycleZ, type GovernedWaiverLifecycle } from '@/schemas/governedWaiver';
import { hasGovernedWaiverTerminated } from '@/features/architect/utils/waivers/governedWaiverProjection';
import type { SandboxStore } from './sandboxStore';
import { readArchitectRecord } from '@/features/architect/utils/architectFirestoreBoundary';

export const SANDBOX_FREE_AGENTS = 'freeAgents';

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value : null;
const int = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) ? value : null;

/** One stored free agent as a Free Agency row. */
export function sandboxFreeAgentRow(
  playerId: string,
  value: unknown
): FreeAgent | null {
  const record = readArchitectRecord(value);
  if (!record) return null;
  const bio = readArchitectRecord(record.bio) ?? {};
  const name = text(record.displayName) ?? text(record.name) ?? playerId;
  const yearsOfService = int(bio.yearsOfService);
  return {
    id: playerId,
    player_id: playerId,
    name,
    displayName: name,
    teamCode: null,
    teamName: null,
    position: text(bio.position),
    yearsOfService,
    bio: { playerId, displayName: name, position: text(bio.position) },
    contract: null,
    // No previous salary is recorded for a free agent here: unknown, not $0.
    previousSalary: null,
    birdRights: 'None',
    freeAgentType: 'UFA',
  };
}

/** The Sandbox's current free-agent pool, in name order. */
export async function loadSandboxFreeAgents(
  store: SandboxStore
): Promise<FreeAgent[]> {
  const documents = await store.list(SANDBOX_FREE_AGENTS);
  return freeAgentRows(documents);
}

export function freeAgentRows(
  documents: readonly { id: string; data: unknown }[]
): FreeAgent[] {
  return documents
    .map((document) => sandboxFreeAgentRow(document.id, document.data))
    .filter((row): row is FreeAgent => row !== null)
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
}


/** Only a recorded, unclaimed termination creates a new free agent. Being
 * absent from a roster alone cannot distinguish a pending waiver. */
export function leagueWaivers(teams: readonly unknown[]): GovernedWaiverLifecycle[] {
  const result: GovernedWaiverLifecycle[] = [];
  for (const input of teams) {
    const team = readArchitectRecord(input);
    if (!Array.isArray(team?.deadCap)) continue;
    for (const item of team.deadCap) {
      const entry = readArchitectRecord(item);
      if (entry?.governedLifecycle == null) continue;
      const parsed = GovernedWaiverLifecycleZ.safeParse(entry.governedLifecycle);
      if (!parsed.success ||
          parsed.data.playerId !== entry.playerId ||
          parsed.data.teamId !== team.teamCode) {
        throw new Error('The waiver history does not match the saved player and team.');
      }
      result.push(parsed.data);
    }
  }
  return result.sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt));
}

export function releasedPlayer(waiver: GovernedWaiverLifecycle) {
  return {
    id: waiver.playerId,
    playerId: waiver.playerId,
    name: waiver.playerName,
    displayName: waiver.playerName,
    teamCode: waiver.teamId,
    bio: {
      yearsOfService: waiver.serviceAtWaiver ?? null,
      birthdate: waiver.birthdateAtWaiver ?? null,
      position: waiver.positionAtWaiver ?? null,
    },
  };
}

export function availableFreeAgents(
  starting: readonly FreeAgent[],
  roster: ReadonlySet<string>,
  waivers: readonly GovernedWaiverLifecycle[],
  asOfDate: string | null
): FreeAgent[] {
  const pool = new Map(starting.map((row) => [String(row.id), row]));
  for (const waiver of waivers) {
    pool.delete(waiver.playerId);
    if (hasGovernedWaiverTerminated(asOfDate, waiver.expiresAt)) {
      const row = sandboxFreeAgentRow(waiver.playerId, releasedPlayer(waiver));
      if (row) pool.set(waiver.playerId, row);
    }
  }
  return Array.from(pool.values())
    .filter((row) => !roster.has(String(row.id)))
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

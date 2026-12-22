/**
 * The Sandbox's free-agent pool: players on no roster at the start, kept in
 * the Sandbox itself (freeAgents/{playerId}). Free Agency lists these, not the
 * shared player collection, which also holds retired and overseas players.
 */
import type { FreeAgent } from '@/features/architect/GMDashboard/hooks/useArchitectState.types';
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

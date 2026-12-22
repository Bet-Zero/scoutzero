/**
 * FILE: src/features/architect/shared/LeagueView/leagueWorkspace.ts
 * PURPOSE: Pick the workspace League View reads, by the same rule as the
 *          team desk: the account's saved World when one is selected and
 *          usable, otherwise this browser's Sandbox.
 * OWNERSHIP: Feature: architect/shared/LeagueView
 */
import {
  readPersistedActiveWorldId,
  resolveUsableActiveWorldId,
} from '@/features/architect/GMDashboard/hooks/useArchitectState.helpers';
import { loadWorldTeamData } from '@/features/architect/utils/worldTeamData';
import { getWorldMetadata } from '@/features/architect/utils/worldManager';
import { openBrowserSandbox } from '@/features/architect/workspace/browserSandbox';
import { bundledStartDate } from '@/features/architect/workspace/sandboxStart';
import { isSandboxScopeId } from '@/features/architect/workspace/sandboxStore';

export type LeagueWorkspace = {
  kind: 'sandbox' | 'world';
  scopeId: string;
  backupDate?: string | null;
  worldName: string | null;
  asOfDate: string | null;
  /** The workspace's own current season (end year), as the desk opens it. */
  seasonEndYear: number | null;
  /** Rights-ledger version, for the governed cap-hold check. */
  rightsLedgerVersion: number | null;
  readTeam: (teamCode: string) => Promise<unknown>;
};

export type LeagueWorkspaceDeps = {
  readStoredWorldId?: (userId: string) => string | null;
  resolveUsableWorldId?: (
    worldId: string,
    userId: string
  ) => Promise<string | null>;
  openSandbox?: () => Promise<{ scopeId: string; version?: { sourceVersion: string } }>;
  readMetadata?: (
    scopeId: string
  ) => Promise<{
    worldName?: string | null;
    asOfDate?: string | null;
    currentSeason?: string | null;
    rightsLedgerVersion?: number | null;
  }>;
  readTeam?: (scopeId: string, teamCode: string) => Promise<unknown>;
};

/** "2026-27" -> 2027, the same reading the desk uses for a World's season. */
const seasonEndYearOf = (season: string | null | undefined): number | null =>
  typeof season === 'string' && /^\d{4}-\d{2}$/.test(season)
    ? Number(season.slice(0, 4)) + 1
    : null;

const readStoredWorldIdSafely = (userId: string): string | null => {
  try {
    return readPersistedActiveWorldId(userId);
  } catch {
    return null;
  }
};

export const openLeagueWorkspace = async (
  userId: string,
  deps: LeagueWorkspaceDeps = {}
): Promise<LeagueWorkspace> => {
  const readStoredWorldId = deps.readStoredWorldId ?? readStoredWorldIdSafely;
  const resolveUsableWorldId =
    deps.resolveUsableWorldId ?? resolveUsableActiveWorldId;
  const openSandbox = deps.openSandbox ?? openBrowserSandbox;
  const readMetadata = deps.readMetadata ?? getWorldMetadata;
  // The team desk's own loader, so totals match the desk header exactly.
  const readTeam = deps.readTeam ?? loadWorldTeamData;

  const storedWorldId = readStoredWorldId(userId);
  const worldId =
    storedWorldId && !isSandboxScopeId(storedWorldId)
      ? await resolveUsableWorldId(storedWorldId, userId)
      : null;

  const kind = worldId ? 'world' : 'sandbox';
  const sandbox = worldId ? null : await openSandbox();
  const scopeId = worldId ?? sandbox!.scopeId;
  const metadata = await readMetadata(scopeId);

  return {
    kind,
    scopeId,
    backupDate: bundledStartDate(sandbox?.version?.sourceVersion),
    worldName: metadata?.worldName || null,
    asOfDate: metadata?.asOfDate || null,
    seasonEndYear: seasonEndYearOf(metadata?.currentSeason),
    rightsLedgerVersion:
      typeof metadata?.rightsLedgerVersion === 'number'
        ? metadata.rightsLedgerVersion
        : null,
    readTeam: (teamCode) => readTeam(scopeId, teamCode),
  };
};

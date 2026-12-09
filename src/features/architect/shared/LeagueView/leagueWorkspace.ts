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
import { getTeam } from '@/features/architect/utils/teamLoader';
import { getWorldMetadata } from '@/features/architect/utils/worldManager';
import { openBrowserSandbox } from '@/features/architect/workspace/browserSandbox';
import { isSandboxScopeId } from '@/features/architect/workspace/sandboxStore';

export type LeagueWorkspace = {
  kind: 'sandbox' | 'world';
  scopeId: string;
  worldName: string | null;
  asOfDate: string | null;
  readTeam: (teamCode: string) => Promise<unknown>;
};

export type LeagueWorkspaceDeps = {
  readStoredWorldId?: (userId: string) => string | null;
  resolveUsableWorldId?: (
    worldId: string,
    userId: string
  ) => Promise<string | null>;
  openSandbox?: () => Promise<{ scopeId: string }>;
  readMetadata?: (
    scopeId: string
  ) => Promise<{ worldName?: string | null; asOfDate?: string | null }>;
  readTeam?: (scopeId: string, teamCode: string) => Promise<unknown>;
};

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
  const readTeam = deps.readTeam ?? getTeam;

  const storedWorldId = readStoredWorldId(userId);
  const worldId =
    storedWorldId && !isSandboxScopeId(storedWorldId)
      ? await resolveUsableWorldId(storedWorldId, userId)
      : null;

  const kind = worldId ? 'world' : 'sandbox';
  const scopeId = worldId ?? (await openSandbox()).scopeId;
  const metadata = await readMetadata(scopeId);

  return {
    kind,
    scopeId,
    worldName: metadata?.worldName || null,
    asOfDate: metadata?.asOfDate || null,
    readTeam: (teamCode) => readTeam(scopeId, teamCode),
  };
};

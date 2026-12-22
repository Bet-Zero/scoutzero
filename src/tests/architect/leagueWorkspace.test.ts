/**
 * FILE: src/tests/architect/leagueWorkspace.test.ts
 * PURPOSE: League View reads the same workspace as the team desk: the saved
 *          World when one is selected and usable, otherwise this browser's
 *          Sandbox. It never falls back to account-only base data.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/features/architect/GMDashboard/hooks/useArchitectState.helpers', () => ({
  readPersistedActiveWorldId: vi.fn(),
  resolveUsableActiveWorldId: vi.fn(),
}));
vi.mock('@/features/architect/utils/worldTeamData', () => ({
  loadWorldTeamData: vi.fn(),
}));
vi.mock('@/features/architect/utils/worldManager', () => ({
  getWorldMetadata: vi.fn(),
}));
vi.mock('@/features/architect/workspace/browserSandbox', () => ({
  openBrowserSandbox: vi.fn(),
}));
vi.mock('@/features/architect/workspace/sandboxStore', () => ({
  isSandboxScopeId: (id: string | null | undefined) =>
    typeof id === 'string' && id.startsWith('sandbox:'),
}));

import { openLeagueWorkspace } from '@/features/architect/shared/LeagueView/leagueWorkspace';
import { resolveLeagueViewSeason } from '@/features/architect/shared/LeagueView/leagueViewModel';

const makeDeps = (storedWorldId: string | null, usable: boolean) => {
  const readTeam = vi.fn(async (scopeId: string, code: string) => ({
    scopeId,
    code,
  }));
  return {
    readTeam,
    deps: {
      readStoredWorldId: vi.fn(() => storedWorldId),
      resolveUsableWorldId: vi.fn(async (id: string) => (usable ? id : null)),
      openSandbox: vi.fn(async () => ({ scopeId: 'sandbox:browser-1' })),
      readMetadata: vi.fn(async (scopeId: string) =>
        scopeId.startsWith('sandbox:')
          ? { worldName: 'Sandbox', asOfDate: '2026-12-08', currentSeason: '2026-27' }
          : // A World still in an earlier season than the calendar.
            { worldName: 'My World', asOfDate: '2026-03-01', currentSeason: '2025-26' }
      ),
      readTeam,
    },
  };
};

describe('openLeagueWorkspace', () => {
  it('opens the Sandbox when no saved World is selected', async () => {
    const { deps, readTeam } = makeDeps(null, false);
    const workspace = await openLeagueWorkspace('user-1', deps);

    expect(workspace).toMatchObject({
      kind: 'sandbox',
      scopeId: 'sandbox:browser-1',
      asOfDate: '2026-12-08',
      seasonEndYear: 2027,
    });
    await workspace.readTeam('ATL');
    expect(readTeam).toHaveBeenCalledWith('sandbox:browser-1', 'ATL');
  });

  it('labels a backup by its starting date even after advancing the plan date', async () => {
    const { deps } = makeDeps(null, false);
    const workspace = await openLeagueWorkspace('user-1', {
      ...deps,
      openSandbox: async () => ({
        scopeId: 'sandbox:browser-1',
        version: { sourceVersion: 'scoutzero-start-2026-11-14-v3' },
      }),
    });
    const season = resolveLeagueViewSeason(workspace);
    expect(season.sourceBoundaryLabel).toContain('backup from 2026-11-14');
    expect(season.sourceBoundaryLabel).not.toContain('data through 2026-12-08');
  });

  it('reads the saved World when one is selected and usable', async () => {
    const { deps, readTeam } = makeDeps('world-7', true);
    const workspace = await openLeagueWorkspace('user-1', deps);

    expect(workspace).toMatchObject({
      kind: 'world',
      scopeId: 'world-7',
      worldName: 'My World',
      asOfDate: '2026-03-01',
      seasonEndYear: 2026,
    });
    expect(deps.openSandbox).not.toHaveBeenCalled();
    await workspace.readTeam('BOS');
    expect(readTeam).toHaveBeenCalledWith('world-7', 'BOS');
  });

  it('falls back to the Sandbox when the saved World is not usable', async () => {
    const { deps } = makeDeps('world-archived', false);
    const workspace = await openLeagueWorkspace('user-1', deps);

    expect(workspace.kind).toBe('sandbox');
    expect(workspace.scopeId).toBe('sandbox:browser-1');
  });

  it('never treats a stored Sandbox scope as a saved World', async () => {
    const { deps } = makeDeps('sandbox:old', true);
    const workspace = await openLeagueWorkspace('user-1', deps);

    expect(deps.resolveUsableWorldId).not.toHaveBeenCalled();
    expect(workspace.kind).toBe('sandbox');
    expect(workspace.scopeId).toBe('sandbox:browser-1');
  });

  it("shows a saved World in its own season, not the calendar's", async () => {
    const { deps } = makeDeps('world-7', true);
    const workspace = await openLeagueWorkspace('user-1', deps);
    const season = resolveLeagueViewSeason(workspace);

    // The calendar default on 2026-12-09 would be 2026-27 (2027).
    expect(season.endYear).toBe(2026);
    expect(season.seasonCode).toBe('2025-26');
    expect(season.asOfDate).toBe('2026-03-01');
    expect(season.seasonSourceLabel).toBe("Saved World's current season");
    expect(season.sourceBoundaryLabel).toBe(
      'Saved World: My World, data through 2026-03-01'
    );
  });

  it('uses the calendar season only when the workspace names none', async () => {
    const { deps } = makeDeps(null, false);
    deps.readMetadata.mockResolvedValueOnce({
      worldName: 'Sandbox',
      asOfDate: '2026-12-08',
      currentSeason: null as unknown as string,
    });
    const workspace = await openLeagueWorkspace('user-1', deps);

    expect(workspace.seasonEndYear).toBeNull();
    expect(resolveLeagueViewSeason(workspace).seasonSourceLabel).toBe(
      'Default current season'
    );
  });
});

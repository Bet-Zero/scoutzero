// @vitest-environment jsdom
/**
 * The unified Sandbox in the dashboard (behind its rollout switch): with no
 * saved World selected, the dashboard opens this browser's Sandbox, presents
 * it as Sandbox, never stores it as the account's World, and the selector
 * treats it as the Sandbox choice. With the switch off nothing changes.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  enabled: false,
  openBrowserSandbox: vi.fn(),
  resetBrowserSandbox: vi.fn(),
  loadWorldTeamData: vi.fn(),
  getWorldMetadata: vi.fn(),
  getLeague: vi.fn(),
  listUserWorlds: vi.fn(),
  resolveUsableActiveWorldId: null as
    | null
    | ((worldId: string | null | undefined, userId: string) => Promise<string | null>),
}));

vi.mock('@/features/architect/workspace/sandboxRollout', () => ({
  isSandboxWorkspaceEnabled: () => mocks.enabled,
}));
vi.mock('@/features/architect/workspace/browserSandbox', () => ({
  openBrowserSandbox: mocks.openBrowserSandbox,
  resetBrowserSandbox: mocks.resetBrowserSandbox,
}));
vi.mock('@/features/architect/utils/worldTeamData', () => ({
  loadWorldTeamData: mocks.loadWorldTeamData,
}));
vi.mock('@/features/architect/utils/worldManager', async () => {
  const actual = await vi.importActual<
    typeof import('@/features/architect/utils/worldManager')
  >('@/features/architect/utils/worldManager');
  return {
    ...actual,
    getWorldMetadata: mocks.getWorldMetadata,
    listUserWorlds: mocks.listUserWorlds,
    updateWorldAsOfDate: vi.fn(),
  };
});
vi.mock('@/features/architect/utils/teamLoader', async () => {
  const actual = await vi.importActual<
    typeof import('@/features/architect/utils/teamLoader')
  >('@/features/architect/utils/teamLoader');
  return { ...actual, getLeague: mocks.getLeague };
});
vi.mock(
  '@/features/architect/GMDashboard/hooks/useArchitectState.helpers',
  async () => {
    const actual = await vi.importActual<
      typeof import('@/features/architect/GMDashboard/hooks/useArchitectState.helpers')
    >('@/features/architect/GMDashboard/hooks/useArchitectState.helpers');
    return {
      ...actual,
      resolveUsableActiveWorldId: (
        worldId: string | null | undefined,
        userId: string
      ) =>
        mocks.resolveUsableActiveWorldId
          ? mocks.resolveUsableActiveWorldId(worldId, userId)
          : actual.resolveUsableActiveWorldId(worldId, userId),
    };
  }
);
vi.mock('@/features/architect/hooks/useArchitectPlayerData', () => ({
  useArchitectPlayerData: () => ({ players: [], loading: false, error: null }),
}));

import { useArchitectState } from '@/features/architect/GMDashboard/hooks/useArchitectState';
import { getActiveWorldStorageKey } from '@/features/architect/GMDashboard/hooks/useArchitectState.helpers';
import { deriveArchitectModePresentation } from '@/features/architect/GMDashboard/hooks/useArchitectModePresentation';
import { WorldSelector } from '@/features/architect/GMDashboard/components/WorldSelector';
import { applyWorldMutation } from '@/features/architect/utils/mutationPipeline';
import { registerActiveSandbox } from '@/features/architect/workspace/workspaceRegistry';

const SCOPE = 'sandbox-abc123def456-g1';

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  mocks.enabled = false;
  mocks.resolveUsableActiveWorldId = null;
  mocks.openBrowserSandbox.mockResolvedValue({ scopeId: SCOPE });
  mocks.loadWorldTeamData.mockResolvedValue({
    teamCode: 'LAL',
    roster: [],
    players: [],
  });
  mocks.getWorldMetadata.mockResolvedValue({
    worldId: SCOPE,
    worldName: 'Sandbox',
    createdBy: 'sandbox-local',
    asOfDate: '2026-06-05',
    currentSeason: '2025-26',
  });
  mocks.getLeague.mockResolvedValue([]);
  mocks.listUserWorlds.mockResolvedValue([]);
});

afterEach(() => cleanup());

const renderState = () =>
  renderHook(() =>
    useArchitectState({ teamId: 'LAL', userId: 'user_1', authLoading: false })
  );

describe('unified Sandbox in the dashboard', () => {
  it('opens this browser Sandbox when no saved World is selected', async () => {
    mocks.enabled = true;
    const { result } = renderState();

    await waitFor(() => expect(result.current.worldId).toBe(SCOPE));
    expect(mocks.openBrowserSandbox).toHaveBeenCalledTimes(1);
    expect(result.current.worldModeBoundary).toMatchObject({
      kind: 'sandbox',
      worldId: SCOPE,
    });
    expect(result.current.worldModeBoundary.onReloadWorldData).toBeTypeOf(
      'function'
    );
    await waitFor(() => expect(result.current.worldAsOfDate).toBe('2026-06-05'));
    // The old local Sandbox (no scope) was never loaded.
    expect(
      mocks.loadWorldTeamData.mock.calls.every(([worldId]) => worldId === SCOPE)
    ).toBe(true);
    // Never stored as the account's active World.
    expect(
      window.localStorage.getItem(getActiveWorldStorageKey('user_1'))
    ).toBeNull();
  });

  it('lists the Sandbox free-agent pool, not the shared player collection', async () => {
    mocks.enabled = true;
    const pool = [
      {
        path: 'freeAgents/aaron_holiday',
        id: 'aaron_holiday',
        data: {
          id: 'aaron_holiday',
          playerId: 'aaron_holiday',
          name: 'Aaron Holiday',
          displayName: 'Aaron Holiday',
          lastTeam: 'HOU',
          bio: { position: 'G', yearsOfService: null },
        },
      },
    ];
    registerActiveSandbox({
      scopeId: SCOPE,
      list: async (path: string) => (path === 'freeAgents' ? pool : []),
    } as never);
    const { result } = renderState();
    await waitFor(() =>
      expect(result.current.freeAgents.map((agent) => agent.id)).toEqual([
        'aaron_holiday',
      ])
    );
    expect(result.current.freeAgents[0]).toMatchObject({
      name: 'Aaron Holiday',
      teamCode: null,
      freeAgentType: 'UFA',
      yearsOfService: null,
      // Unknown, shown as N/A, never an invented $0.
      previousSalary: null,
      bio: { position: 'G' },
    });
    registerActiveSandbox(null);
  });

  it('drops the account World on sign-out and returns to the same browser Sandbox', async () => {
    mocks.enabled = true;
    // Signed in with a saved World selected.
    window.localStorage.setItem(getActiveWorldStorageKey('user_1'), 'world_1');
    // world_1 belongs to user_1 only.
    mocks.resolveUsableActiveWorldId = async (worldId, userId) =>
      worldId === 'world_1' && userId === 'user_1' ? 'world_1' : null;
    const { result, rerender } = renderHook(
      ({ userId }: { userId: string | null }) =>
        useArchitectState({ teamId: 'LAL', userId, authLoading: false }),
      { initialProps: { userId: 'user_1' as string | null } }
    );
    await waitFor(() => expect(result.current.worldId).toBe('world_1'));
    expect(mocks.openBrowserSandbox).not.toHaveBeenCalled();

    // Sign-out passes through no user, then a fresh guest session.
    rerender({ userId: null });
    await waitFor(() => expect(result.current.worldId).toBeNull());
    rerender({ userId: 'guest_2' });

    await waitFor(() => expect(result.current.worldId).toBe(SCOPE));
    expect(mocks.openBrowserSandbox).toHaveBeenCalledTimes(1);
    // The Sandbox is never reset by an account change, and the guest gets
    // no account World.
    expect(mocks.resetBrowserSandbox).not.toHaveBeenCalled();
    expect(
      window.localStorage.getItem(getActiveWorldStorageKey('guest_2'))
    ).toBeNull();
  });

  it('keeps the existing Sandbox when the switch is off', async () => {
    const { result } = renderState();
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(mocks.openBrowserSandbox).not.toHaveBeenCalled();
    expect(result.current.worldId).toBeNull();
    expect(result.current.worldModeBoundary).toMatchObject({
      kind: 'sandbox',
      worldId: null,
    });
  });

  it('reports an honest error when the Sandbox cannot open', async () => {
    mocks.enabled = true;
    mocks.openBrowserSandbox.mockRejectedValue(new Error('storage blocked'));
    const { result } = renderState();
    await waitFor(() =>
      expect(result.current.error).toMatch(
        /Sandbox could not open on this browser: storage blocked/
      )
    );
    expect(result.current.worldId).toBeNull();
    expect(result.current.isLoading).toBe(false);
    // No fallback to the old local Sandbox, whose moves would not be saved.
    expect(mocks.loadWorldTeamData).not.toHaveBeenCalled();
  });

  it('stays loading, without the old Sandbox, while the Sandbox opens', async () => {
    mocks.enabled = true;
    mocks.openBrowserSandbox.mockReturnValue(new Promise(() => undefined));
    const { result } = renderState();
    await waitFor(() => expect(mocks.openBrowserSandbox).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(result.current.isLoading).toBe(true);
    expect(result.current.worldId).toBeNull();
    expect(mocks.loadWorldTeamData).not.toHaveBeenCalled();
  });

  it('presents a Sandbox scope as Sandbox, not as a saved World', () => {
    const presentation = deriveArchitectModePresentation({
      worldId: SCOPE,
      worldModeBoundary: {
        kind: 'sandbox',
        worldId: SCOPE,
        onReloadWorldData: async () => null,
      },
    });
    expect(presentation).toMatchObject({
      kind: 'sandbox',
      label: 'Sandbox',
      worldId: SCOPE,
      isCommittedWorldTruth: false,
    });
    expect(presentation.detail).toMatch(/Saved on this browser/);
  });

  it('shows the Sandbox as the selected choice in the World selector', async () => {
    mocks.listUserWorlds.mockResolvedValue([
      { worldId: 'world_1', worldName: 'My World' },
    ]);
    render(
      <WorldSelector
        userId="user_1"
        activeWorldOwner={{
          worldId: SCOPE,
          identityToken: 1,
          setActiveWorld: vi.fn(),
        }}
        worldModeBoundary={{
          kind: 'sandbox',
          worldId: SCOPE,
          onReloadWorldData: async () => null,
        }}
      />
    );
    const select = (await screen.findByLabelText(
      /world/i,
      { selector: 'select' }
    )) as HTMLSelectElement;
    expect(select.value).toBe('');
    expect(
      screen.getByRole('option', { name: 'Sandbox (saved on this browser)' })
    ).toBeTruthy();
    expect(screen.getByText(/Saved on this browser until you reset it/)).toBeTruthy();
  });

  it('resets the Sandbox only after confirmation, then opens the new one', async () => {
    const setActiveWorld = vi.fn();
    mocks.resetBrowserSandbox.mockResolvedValue({ scopeId: 'sandbox-abc123def456-g2' });
    const confirm = vi.spyOn(window, 'confirm');
    render(
      <WorldSelector
        userId="user_1"
        activeWorldOwner={{ worldId: SCOPE, identityToken: 1, setActiveWorld }}
        worldModeBoundary={{
          kind: 'sandbox',
          worldId: SCOPE,
          onReloadWorldData: async () => null,
        }}
      />
    );
    const button = await screen.findByRole('button', { name: 'Reset Sandbox' });

    confirm.mockReturnValueOnce(false);
    fireEvent.click(button);
    expect(mocks.resetBrowserSandbox).not.toHaveBeenCalled();
    expect(setActiveWorld).not.toHaveBeenCalled();

    confirm.mockReturnValueOnce(true);
    fireEvent.click(button);
    await waitFor(() =>
      expect(setActiveWorld).toHaveBeenCalledWith('sandbox-abc123def456-g2')
    );
    expect(mocks.resetBrowserSandbox).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[1][0]).toMatch(/Every move saved on this browser will be gone/);

    mocks.resetBrowserSandbox.mockRejectedValueOnce(new Error('storage blocked.'));
    confirm.mockReturnValueOnce(true);
    fireEvent.click(button);
    expect(
      await screen.findByText(/The Sandbox could not be reset: storage blocked\. Nothing was reset\./)
    ).toBeTruthy();
    expect(setActiveWorld).toHaveBeenCalledTimes(1);
    confirm.mockRestore();
  });

  it('keeps a newer selection when a reset finishes late', async () => {
    const setActiveWorld = vi.fn();
    let finishReset: (value: { scopeId: string }) => void = () => undefined;
    mocks.resetBrowserSandbox.mockReturnValue(
      new Promise((resolve) => {
        finishReset = resolve;
      })
    );
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const boundary = {
      kind: 'sandbox' as const,
      worldId: SCOPE,
      onReloadWorldData: async () => null,
    };
    const { rerender } = render(
      <WorldSelector
        userId="user_1"
        activeWorldOwner={{ worldId: SCOPE, identityToken: 1, setActiveWorld }}
        worldModeBoundary={boundary}
      />
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Reset Sandbox' }));
    // While the reset runs the World choice is locked.
    expect(
      (screen.getByLabelText(/world/i, { selector: 'select' }) as HTMLSelectElement)
        .disabled
    ).toBe(true);
    // The visitor ends up on a saved World before the reset finishes.
    rerender(
      <WorldSelector
        userId="user_1"
        activeWorldOwner={{ worldId: 'world_1', identityToken: 2, setActiveWorld }}
        worldModeBoundary={{
          kind: 'world',
          worldId: 'world_1',
          onReloadWorldData: async () => null,
        }}
      />
    );
    finishReset({ scopeId: 'sandbox-abc123def456-g2' });
    await waitFor(() => expect(mocks.resetBrowserSandbox).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(setActiveWorld).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it('offers no Reset for the old local Sandbox or a saved World', async () => {
    render(
      <WorldSelector
        userId="user_1"
        activeWorldOwner={{ worldId: null, identityToken: 1, setActiveWorld: vi.fn() }}
        worldModeBoundary={{ kind: 'sandbox', worldId: null, onReloadWorldData: null }}
      />
    );
    await screen.findByLabelText(/world/i, { selector: 'select' });
    expect(screen.queryByRole('button', { name: 'Reset Sandbox' })).toBeNull();
  });

  it('refuses action families not yet activated for Sandbox', async () => {
    const result = await applyWorldMutation({
      userId: 'user_1',
      worldId: SCOPE,
      seasonId: '2025-26',
      mutationType: 'extendPlayer',
      payload: { teamCode: 'LAL' },
    });
    expect(result.success).toBe(false);
    expect(result.error).toBe(
      "This action isn't available in Sandbox yet. Nothing was changed."
    );
  });
});

import { deriveArchitectWorkspaceContext } from '@/features/architect/GMDashboard/hooks/useArchitectWorkspaceContext';
import { pruneRemovedMinimumAcquisitions } from '@/features/architect/hooks/useTradeMachine.helpers';
import { deriveTeamPlanTruthPanel } from '@/features/architect/cockpit/teamPlanTrustPanelModel';
import { deriveArchitectTeamPlanSaveState } from '@/features/architect/GMDashboard/hooks/teamPlanSaveState';

describe('Sandbox presentation and trade editing', () => {
  it('labels a Sandbox scope as Sandbox, not as a saved World', () => {
    const context = deriveArchitectWorkspaceContext({
      teamCapSheet: null,
      teamId: 'LAL',
      currentYear: 2027,
      worldId: SCOPE,
      activeWorldLabel: 'SIMULATION — Sandbox',
      worldAsOfDate: '2026-11-14',
      worldCurrentSeason: '2026-27',
      worldModeBoundary: {
        kind: 'sandbox',
        worldId: SCOPE,
        onReloadWorldData: async () => null,
      },
    });
    expect(context.world).toEqual({
      status: 'sandbox',
      id: SCOPE,
      label: 'Sandbox',
      labelSource: 'sandbox',
    });
  });

  it('names the browser Sandbox in the plan panel, not as a saved plan', () => {
    const panel = deriveTeamPlanTruthPanel(
      deriveArchitectTeamPlanSaveState({ worldId: SCOPE })
    );
    expect(panel.modeLabel).toBe('Sandbox (saved on this browser)');
    expect(
      deriveTeamPlanTruthPanel(
        deriveArchitectTeamPlanSaveState({ worldId: 'world_1' })
      ).modeLabel
    ).toBe('Saved plan');
  });

  it('drops a Minimum Exception pick when its player leaves the trade', () => {
    const slots = [
      {
        salaryMatchingElection: {
          minimumExceptionPlayerIds: ['caleb_martin', 'max_christie'],
        },
      },
      { salaryMatchingElection: null },
    ];
    const pruned = pruneRemovedMinimumAcquisitions(slots, [
      { players: [{ id: 'max_christie' }] },
      { players: [] },
    ]);
    expect(pruned[0].salaryMatchingElection?.minimumExceptionPlayerIds).toEqual([
      'max_christie',
    ]);
    // Nothing to drop: the same array comes back, so React state settles.
    expect(
      pruneRemovedMinimumAcquisitions(pruned, [
        { players: [{ player_id: 'max_christie' }] },
        { players: [] },
      ])
    ).toBe(pruned);
  });
});

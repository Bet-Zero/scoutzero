/**
 * @vitest-environment jsdom
 *
 * The Cap Sheet and League page use the shared "Team Salary needs input"
 * check (governedCapHoldsNeedingInput) the same way the team header does.
 * sandboxHoldNeedsInput.test.ts proves the check matches the Full Cap Table
 * and covers the header; this covers the other two screens' wiring, on the
 * real Sandbox start, team by team.
 */
import React from 'react';
import { cleanup, render, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@/firebaseConfig', () => ({
  isSyntheticDraftReviewEnvironment: () => false,
  isGovernedDraftFixtureEnvironment: () => false,
  isSimulationDraftLiveEnabled: () => true,
  db: {},
  functions: {},
  auth: {},
}));

import { TeamListFull } from '@/constants/teamList';
import { CapSheet } from '@/features/architect/capSheet/CapSheet/CapSheet';
import {
  loadLeagueTeamSummary,
  resolveLeagueViewSeason,
} from '@/features/architect/shared/LeagueView/leagueViewModel';
import { governedCapHoldsNeedingInput } from '@/features/architect/utils/governedCapHoldNeedsInput';
import { loadWorldTeamData } from '@/features/architect/utils/worldTeamData';
import { getWorldMetadata } from '@/features/architect/utils/worldManager.core';
import { openBrowserSandbox } from '@/features/architect/workspace/browserSandbox';
import type { SandboxStart } from '@/features/architect/workspace/sandboxStart';
import { createMemorySandboxStorage } from '@/features/architect/workspace/sandboxStore';
import { registerActiveSandbox } from '@/features/architect/workspace/workspaceRegistry';
import { loadSandboxStartWithEvidence } from './sandboxStartWithEvidence';

let start: SandboxStart;
beforeAll(async () => {
  start = await loadSandboxStartWithEvidence();
});
afterEach(() => {
  cleanup();
  registerActiveSandbox(null);
});

describe('Team Salary "needs input" on the Cap Sheet and League page', () => {
  it('follows the shared check for every team on the real start', async () => {
    const store = await openBrowserSandbox({
      storage: createMemorySandboxStorage(),
      loadStart: async () => start,
      sourceVersion: start.startId,
      now: () => '2026-11-30T00:00:00.000Z',
    });
    const metadata = (await getWorldMetadata(store.scopeId)) as {
      asOfDate?: string;
      currentSeason?: string;
      rightsLedgerVersion?: number;
    };
    const year = Number(String(metadata.currentSeason).slice(0, 4)) + 1;
    const asOfDate = metadata.asOfDate ?? null;
    const worldVersion = metadata.rightsLedgerVersion ?? null;
    const season = { ...resolveLeagueViewSeason(null), endYear: year, asOfDate };
    let teamsNeedingInput = 0;
    let teamsComplete = 0;

    for (const listed of TeamListFull) {
      const code = listed.code;
      const team = await loadWorldTeamData(store.scopeId, code);
      expect(team).not.toBeNull();
      const context = { worldId: store.scopeId, teamId: code, asOfDate, worldVersion };
      const needsInput =
        governedCapHoldsNeedingInput(team as never, context, year).length > 0;

      // League page
      const league = await loadLeagueTeamSummary(
        listed,
        season,
        async () => team,
        { scopeId: store.scopeId, rightsLedgerVersion: worldVersion }
      );
      expect(league.sourceState).toBe('loaded');
      expect({ code, teamSalaryNull: league.teamSalary === null }).toEqual({
        code,
        teamSalaryNull: needsInput,
      });

      // Cap Sheet: the Team Salary figure on the totals line
      const { container, unmount } = render(
        <MemoryRouter>
          <CapSheet
            teamCapSheet={team as never}
            currentYear={year}
            asOfDate={asOfDate}
            governedHoldContext={context}
          />
        </MemoryRouter>
      );
      const label = within(container).getByText('Canonical Totals Consumer')
        .parentElement as HTMLElement;
      const figure = label.nextElementSibling as HTMLElement;
      expect({ code, shown: figure.textContent === 'Needs input' }).toEqual({
        code,
        shown: needsInput,
      });
      unmount();

      if (needsInput) teamsNeedingInput += 1;
      else teamsComplete += 1;
    }

    // The start has both kinds, so the comparison is not vacuous.
    expect(teamsNeedingInput).toBeGreaterThan(0);
    expect(teamsComplete).toBeGreaterThan(0);
  });
});

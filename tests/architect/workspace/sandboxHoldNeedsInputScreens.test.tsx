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
import { deriveArchitectWorkspaceContext } from '@/features/architect/GMDashboard/hooks/useArchitectWorkspaceContext';
import { TeamPosturePanel } from '@/features/architect/cockpit/TeamPosturePanel';
import { CapSheetFull } from '@/features/architect/capSheet/CapSheetFull/CapSheetFull';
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

      const workspace = deriveArchitectWorkspaceContext({
        teamCapSheet: team as never,
        teamId: code,
        currentYear: year,
        worldId: store.scopeId,
        worldAsOfDate: asOfDate,
        rightsLedgerWorldVersion: worldVersion,
      });
      const cap = workspace.cap;
      if (cap.status !== 'available') throw new Error(code);
      expect(cap.capEstimate).toEqual(league.capEstimate);
      if (needsInput) {
        expect(cap.teamSalary).toBeNull();
        expect(cap.capSpace).toBeNull();
        expect(cap.books.teamSalary.status).toBe('needs-input');
        expect(cap.capEstimate, code).toBeTruthy();
        expect(cap.capEstimate?.capSpace).toBe(cap.salaryCap - cap.capEstimate!.teamSalary);
      } else {
        expect(cap.capEstimate).toBeNull();
      }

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
      const salary = cap.capEstimate?.teamSalary ?? cap.teamSalary!;
      expect(figure.textContent, code).toContain('$' + salary.toLocaleString('en-US'));
      expect(figure.textContent?.includes('Est.')).toBe(needsInput);
      unmount();

      const panel = render(<TeamPosturePanel workspace={workspace} orientation="horizontal" />);
      const strip = within(panel.container).getByTestId('cockpit-team-status-strip');
      expect(strip.textContent, code).not.toMatch(/Needs input|Apr 11/);
      expect(strip.textContent).toContain('Est. tax room');
      expect(cap.taxSalary).toBeNull();
      expect(cap.estimatedTaxRoom).toBe(cap.luxuryTax - salary);
      expect(strip.hasAttribute('data-tax-salary')).toBe(false);
      expect(strip.hasAttribute('data-team-salary')).toBe(!needsInput);
      expect(strip.textContent?.includes('Est. team salary')).toBe(needsInput);
      panel.unmount();

      const table = render(
        <MemoryRouter>
          <CapSheetFull teamCapSheet={team as never} currentYear={year} governedRightsContext={context} />
        </MemoryRouter>
      );
      const total = table.container.querySelector(`[data-salary-cap-year="${year}"][data-testid^="cap-sheet-full-total-cell"]`);
      expect(total?.textContent, code).toContain('$' + salary.toLocaleString('en-US'));
      expect(total?.textContent?.includes('Estimated')).toBe(needsInput);
      if (needsInput) {
        expect(table.container.textContent).toContain(cap.capEstimate!.detail);
        expect(table.container.textContent).not.toContain('source/version');
      }
      table.unmount();

      if (needsInput) teamsNeedingInput += 1;
      else teamsComplete += 1;
    }

    // The start has both kinds, so the comparison is not vacuous.
    expect(teamsNeedingInput).toBeGreaterThan(0);
    expect(teamsComplete).toBeGreaterThan(0);
  });
});

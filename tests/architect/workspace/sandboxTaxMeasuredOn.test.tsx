/**
 * @vitest-environment jsdom
 *
 * Before the last Regular Season game, Tax Salary has no value by rule
 * (CBA2-C08.1), so screens show the day it is measured instead of "Needs
 * input". On the real Sandbox start, the team header, the League page and the
 * Trade Machine tile must give the same answer for every team.
 */
import React from 'react';
import { cleanup, render } from '@testing-library/react';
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
import {
  loadLeagueTeamSummary,
  resolveLeagueViewSeason,
} from '@/features/architect/shared/LeagueView/leagueViewModel';
import { CapImpactTiles } from '@/features/architect/tradeMachine/CapImpactTiles';
import { taxSalaryMeasuredDateLabel } from '@/features/architect/utils/capTotals/projectTaxPosition';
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

describe('Tax Salary "measured on" across screens', () => {
  it('agrees between the header, League page and Trade Machine', async () => {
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
    const season = {
      ...resolveLeagueViewSeason(null),
      endYear: year,
      asOfDate,
    };
    let measured = 0;

    for (const listed of TeamListFull) {
      const code = listed.code;
      const team = await loadWorldTeamData(store.scopeId, code);
      expect(team).not.toBeNull();

      const header = deriveArchitectWorkspaceContext({
        teamCapSheet: team as never,
        teamId: code,
        currentYear: year,
        worldId: store.scopeId,
        worldAsOfDate: asOfDate,
        rightsLedgerWorldVersion: metadata.rightsLedgerVersion ?? null,
      }).cap;
      expect(header.status).toBe('available');
      if (header.status !== 'available') continue;
      const headerDate = header.taxSalaryMeasuredOn ?? null;

      const league = await loadLeagueTeamSummary(
        listed,
        season,
        async () => team
      );
      expect({ code, date: league.taxSalaryMeasuredOn ?? null }).toEqual({
        code,
        date: headerDate,
      });

      const { container, unmount } = render(
        <CapImpactTiles team={team as never} yearKey={year} asOfDate={asOfDate} />
      );
      if (headerDate) {
        measured += 1;
        expect(container.textContent).toContain(
          `Measured ${taxSalaryMeasuredDateLabel(headerDate)}`
        );
      } else {
        expect(container.textContent).not.toContain('Measured');
      }
      unmount();
    }

    // The start is in November, before the last game, so this is not vacuous.
    expect(measured).toBe(TeamListFull.length);
  });
});

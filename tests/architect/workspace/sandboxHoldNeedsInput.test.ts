/**
 * @vitest-environment jsdom
 *
 * One rule for "Team Salary needs input" across salary surfaces. On the real
 * Sandbox start (with the publisher's rights records), the shared check the
 * header, Cap Sheet and League View use names exactly the cap holds the Full
 * Cap Table's own hook marks incomplete, team by team.
 */
import { renderHook } from '@testing-library/react';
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
import { useGovernedCapHoldResolution } from '@/features/architect/capSheet/CapSheetFull/useGovernedCapHoldResolution';
import { deriveArchitectWorkspaceContext } from '@/features/architect/GMDashboard/hooks/useArchitectWorkspaceContext';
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
afterEach(() => registerActiveSandbox(null));

type Hold = {
  playerId?: string;
  season?: string;
  isSigned?: boolean;
};

describe('Team Salary "needs input" from cap holds', () => {
  it('matches the Full Cap Table for every team on the real start', async () => {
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
    let teamsNeedingInput = 0;
    let teamsComplete = 0;

    for (const { code } of TeamListFull) {
      const team = await loadWorldTeamData(store.scopeId, code);
      expect(team).not.toBeNull();
      const context = {
        worldId: store.scopeId,
        teamId: code,
        asOfDate: metadata.asOfDate ?? null,
        worldVersion: metadata.rightsLedgerVersion ?? null,
      };

      const shared = governedCapHoldsNeedingInput(team, context, year)
        .map((entry) => entry.playerId)
        .sort();

      const holds = ((team?.capHolds ?? []) as Hold[]).filter(
        (hold) => !hold.isSigned
      );
      const { result } = renderHook(() =>
        useGovernedCapHoldResolution({
          displayedCapHolds: holds,
          playersMap: {},
          rosterLookupKeys: new Set<string>(),
          rightsLedger: team?.rightsLedger,
          governedRightsContext: context,
          currentYear: year,
        })
      );
      const fullCapTable = result.current.incompleteEntries
        .filter((entry) => entry.hold.season === `${year - 1}-${String(year).slice(2)}`)
        .map((entry) => String(entry.hold.playerId))
        .sort();

      expect({ code, holds: shared }).toEqual({ code, holds: fullCapTable });
      expect(result.current.governedRightsIncompleteYears.has(year)).toBe(
        shared.length > 0
      );
      // The team header follows the same rule.
      const header = deriveArchitectWorkspaceContext({
        teamCapSheet: team as never,
        teamId: code,
        currentYear: year,
        worldId: store.scopeId,
        worldAsOfDate: metadata.asOfDate ?? null,
        rightsLedgerWorldVersion: metadata.rightsLedgerVersion ?? null,
      }).cap;
      expect(header.status).toBe('available');
      if (header.status === 'available') {
        if (shared.length > 0) {
          expect(header.teamSalary).toBeNull();
          expect(header.capSpace).toBeNull();
          expect(header.books.teamSalary.status).toBe('needs-input');
          expect(header.teamSalaryNeedsInput).toMatch(/^Team Salary needs input/);
        } else {
          expect(header.teamSalaryNeedsInput).toBeNull();
        }
      }
      if (shared.length > 0) teamsNeedingInput += 1;
      else teamsComplete += 1;
    }

    // The start has both kinds, so the comparison is not vacuous.
    expect(teamsNeedingInput).toBeGreaterThan(0);
    expect(teamsComplete).toBeGreaterThan(0);
  });
});

describe('Using a reported cap hold for a planning estimate', () => {
  const hold = {
    playerId: 'example',
    playerName: 'Example',
    type: 'FA Cap Hold',
    season: '2026-27',
    amount: 2_500_000,
    isSigned: false,
  };
  const context = {
    worldId: 'example-world',
    teamId: 'SAS',
    asOfDate: '2026-12-22',
    worldVersion: 1,
  };
  const baseline = { teamCode: 'SAS', season: hold.season, capHolds: [hold] };
  const reported = (current: object, starting: object | null = baseline, version = 1) =>
    governedCapHoldsNeedingInput(
      { capHolds: [current], baseline: starting },
      { ...context, worldVersion: version },
      2027
    )[0]?.reportedAmount;

  it('requires a unique matching amount from this team and season', () => {
    expect(reported(hold)).toBe(2_500_000);
    expect(reported(hold, null)).toBeUndefined();
    expect(reported(hold, { ...baseline, teamCode: 'UTA' })).toBeUndefined();
    expect(reported(hold, { ...baseline, season: '2025-26' })).toBeUndefined();
    expect(reported(hold, { ...baseline, capHolds: [hold, hold] })).toBeUndefined();
    expect(reported(hold, baseline, 0)).toBeUndefined();
    expect(reported({ ...hold, amount: 1 })).toBeUndefined();
    expect(reported({ ...hold, active: false })).toBeUndefined();
    expect(reported({ ...hold, priorTeamOfferCeiling: hold.amount })).toBeUndefined();
    for (const amount of [0, -1, NaN, null, '2500000']) {
      const invalid = { ...hold, amount };
      expect(reported(invalid, { ...baseline, capHolds: [invalid] })).toBeUndefined();
    }
  });
});

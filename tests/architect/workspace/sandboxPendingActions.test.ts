/**
 * Stage 5 (offer sheets and sign-and-trade) on the real Nov 14, 2026 start.
 *
 * Neither action can happen on that date, for real NBA reasons rather than a
 * missing feature:
 * - a sign-and-trade must be completed before the regular season opens
 *   (Canon 12.8), and the 2026-27 regular season opened Oct 20, 2026;
 * - offer sheets go only to restricted free agents, and nobody in the start is
 *   one: every pool player is unrestricted, no team carries a current-season
 *   RFA tender, and no offer sheet is pending anywhere.
 *
 * Neither family is switched on in Sandbox. If a new start makes either one
 * possible, these tests fail: activate and prove that family first.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@/firebaseConfig', () => ({
  isSyntheticDraftReviewEnvironment: () => false,
  isGovernedDraftFixtureEnvironment: () => false,
  isSimulationDraftLiveEnabled: () => true,
  db: {},
  functions: {},
  auth: {},
}));

import { applyWorldMutation } from '@/features/architect/utils/mutationPipeline';
import { getLeague } from '@/features/architect/utils/teamLoader';
import { resolveSignAndTradeWindow } from '@/features/architect/utils/tradeMachine/signAndTrade/signAndTradeWindow';
import { openBrowserSandbox } from '@/features/architect/workspace/browserSandbox';
import { loadSandboxFreeAgents } from '@/features/architect/workspace/sandboxFreeAgentPool';
import {
  parseSandboxStart,
  type SandboxStart,
} from '@/features/architect/workspace/sandboxStart';
import { createMemorySandboxStorage } from '@/features/architect/workspace/sandboxStore';
import { registerActiveSandbox } from '@/features/architect/workspace/workspaceRegistry';

const FILE = join(
  __dirname,
  '../../../public/architect/sandbox-starts/scoutzero-start-2026-11-14-v4.json'
);
let start: SandboxStart;

beforeAll(async () => {
  start = await parseSandboxStart(readFileSync(FILE, 'utf8'));
});
afterEach(() => registerActiveSandbox(null));

type Row = Record<string, unknown>;

const openReal = () =>
  openBrowserSandbox({
    storage: createMemorySandboxStorage(),
    loadStart: async () => start,
    now: () => '2026-12-01T00:00:00.000Z',
  });

describe('offer sheets and sign-and-trade on the Nov 14 start', { timeout: 120_000 }, () => {
  it('starts on a date after the 2026-27 regular-season opening', () => {
    expect(start.effectiveAt.slice(0, 10)).toBe('2026-11-14');
    const window = resolveSignAndTradeWindow({
      actionDate: start.effectiveAt,
      teamCode: 'ATL',
    });
    expect(window).toMatchObject({
      state: 'closed',
      regularSeasonOpening: '2026-10-20',
    });
  });

  it('refuses a sign-and-trade for the calendar reason, with nothing saved', async () => {
    const store = await openReal();
    const result = await applyWorldMutation({
      userId: 'anonymous-visitor',
      worldId: store.scopeId,
      seasonId: '2026-27',
      mutationType: 'signAndTrade',
      operationId: 'sandbox_sat_ATL_rayj_dennis',
      payload: {
        teamCode: 'ATL',
        destinationTeamCode: 'BOS',
        playerId: 'rayj_dennis',
        asOfDate: '2026-11-14',
        contract: {
          contractType: 'Standard',
          years: 3,
          contractYears: 3,
          salariesByYear: [
            { season: '2026-27', salary: 2_000_000, guaranteed: true },
            { season: '2027-28', salary: 2_100_000, guaranteed: true },
            { season: '2028-29', salary: 2_200_000, guaranteed: true },
          ],
        },
      },
    });
    expect(result.success).toBe(false);
    expect(result.error).toBe(
      'Sign-and-trades are closed on Nov 14, 2026. A sign-and-trade must be ' +
        'completed before the regular season opens, and the 2026-27 regular ' +
        'season opened Oct 20, 2026. Nothing was changed.'
    );
    expect(store.version.revision).toBe(0);
  });

  it('has no restricted free agent, RFA tender or pending offer sheet', async () => {
    const store = await openReal();
    const pool = await loadSandboxFreeAgents(store);
    expect(pool.length).toBeGreaterThan(0);
    expect(pool.filter((agent) => agent.freeAgentType !== 'UFA')).toEqual([]);

    const league = (await getLeague(store.scopeId)) as Row[];
    expect(league).toHaveLength(30);
    for (const team of league) {
      expect(team.offerSheets ?? []).toEqual([]);
      expect(team.incomingOfferSheets ?? []).toEqual([]);
    }

    // Every team's reconciled current-season RFA tender amount is zero.
    const tenders = Object.values(start.simulation.teams).flatMap((team) => {
      const inputs = team.salaryBookInputs as {
        apronAdjustments?: { lineItems?: Row[] };
      };
      return (inputs?.apronAdjustments?.lineItems ?? []).filter((row) =>
        String(row.id).endsWith(':restricted-free-agent-tenders')
      );
    });
    expect(tenders).toHaveLength(30);
    expect(tenders.every((row) => row.amount === 0)).toBe(true);
  });
});

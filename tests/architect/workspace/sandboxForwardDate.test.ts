/**
 * Moving the Sandbox date forward within the 2026-27 season on the real
 * Nov 14 start (PLAN_FINAL §3.4). The date never moves backward or into the
 * next season. Pick and player trades keep working on later dates from the
 * same immutable starting data, and the trade deadline is enforced.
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
import { getTeam } from '@/features/architect/utils/teamLoader';
import {
  getWorldMetadata,
  updateWorldAsOfDate,
} from '@/features/architect/utils/worldManager.core';
import { decorateEntitlementForTrade } from '@/features/architect/utils/entitlements/entitlementTerms';
import { createEmptyTradeSalaryMatchingElection } from '@/schemas/tradeSalaryMatchingPath';
import { openBrowserSandbox } from '@/features/architect/workspace/browserSandbox';
import {
  parseSandboxStart,
  type SandboxStart,
} from '@/features/architect/workspace/sandboxStart';
import { createMemorySandboxStorage } from '@/features/architect/workspace/sandboxStore';
import { registerActiveSandbox } from '@/features/architect/workspace/workspaceRegistry';

const FILE = join(
  __dirname,
  '../../../public/architect/sandbox-starts/scoutzero-start-2026-11-14-v2.json'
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

const tradeCtx = (scopeId: string, date: string) => ({
  worldId: scopeId,
  seasonId: '2026-27',
  source: 'tradeMachine',
  asOfDate: date,
  yearKey: '2026-27',
});

function firsts(team: string, to: string) {
  const records = (start.simulationDraft.baseline as { records: { entitlement: Row }[] })
    .records;
  return records
    .filter(
      ({ entitlement }) =>
        entitlement.holderTeam === team &&
        entitlement.seasonYear === 2028 &&
        entitlement.round === 1
    )
    .map(({ entitlement }) => ({
      ...decorateEntitlementForTrade(entitlement as never),
      entitlementId: entitlement.id,
      toTeamId: to,
    }));
}

async function playerTrade(scopeId: string, date: string, operationId: string) {
  const send = async (code: string, id: string, to: string) => {
    const team = await getTeam(scopeId, code);
    const player = (team.players as Row[]).find((p) => p.id === id);
    return {
      teamCode: code,
      sends: [{ ...player, playerId: id, tradeTo: to }],
      entitlementsOut: [],
      salaryMatchingElection: createEmptyTradeSalaryMatchingElection('EXPANDED_TPE'),
    };
  };
  return applyWorldMutation({
    userId: 'anonymous-visitor',
    worldId: scopeId,
    seasonId: '2026-27',
    mutationType: 'executeTrade',
    operationId,
    payload: {
      asOfDate: date,
      tradeCtx: tradeCtx(scopeId, date),
      teams: [
        await send('LAL', 'jarred_vanderbilt', 'BOS'),
        await send('BOS', 'sam_hauser', 'LAL'),
      ],
    },
  });
}

describe('Sandbox date moved forward within the season', { timeout: 120_000 }, () => {
  it('moves forward only, and never into the next season', async () => {
    const store = await openReal();
    await expect(updateWorldAsOfDate(store.scopeId, '2026-11-01')).rejects.toThrow(
      'This world cannot move backward. Choose 2026-11-14 or a later date.'
    );
    await expect(updateWorldAsOfDate(store.scopeId, '2027-07-02')).rejects.toThrow(
      'Changing the Salary Cap Year requires a season transition.'
    );
    expect(store.version.revision).toBe(0);

    await updateWorldAsOfDate(store.scopeId, '2026-12-15');
    expect(((await getWorldMetadata(store.scopeId)) as Row).asOfDate).toBe('2026-12-15');
    expect(store.version.revision).toBe(1);
  });

  it('trades a pick and players on a later date, saved on this browser', async () => {
    const store = await openReal();
    await updateWorldAsOfDate(store.scopeId, '2026-12-15');
    const date = '2026-12-15';
    const chiFirst = firsts('CHI', 'TOR');
    expect(chiFirst).toHaveLength(1);
    const pick = await applyWorldMutation({
      userId: 'anonymous-visitor',
      worldId: store.scopeId,
      seasonId: '2026-27',
      mutationType: 'executeTrade',
      operationId: 'sandbox_forward_pick',
      payload: {
        asOfDate: date,
        tradeCtx: tradeCtx(store.scopeId, date),
        teams: [
          { teamCode: 'CHI', sends: [], picksOut: [], entitlementsOut: chiFirst },
          { teamCode: 'TOR', sends: [], picksOut: [], entitlementsOut: firsts('TOR', 'CHI') },
        ],
      },
    });
    expect(pick.error ?? null).toBeNull();
    expect((await getTeam(store.scopeId, 'TOR')).entitlementIds).toContain(
      chiFirst[0].entitlementId
    );

    // The date moves again; the earlier custody stays valid.
    await updateWorldAsOfDate(store.scopeId, '2026-12-20');
    const players = await playerTrade(store.scopeId, '2026-12-20', 'sandbox_forward_players');
    expect(players.error ?? null).toBeNull();
    expect(
      ((await getTeam(store.scopeId, 'BOS')).players as Row[]).map((p) => p.id)
    ).toContain('jarred_vanderbilt');
    expect(store.version.revision).toBe(4);
  });

  it('refuses a trade after the trade deadline, with nothing saved', async () => {
    const store = await openReal();
    await updateWorldAsOfDate(store.scopeId, '2027-03-01');
    const result = await playerTrade(store.scopeId, '2027-03-01', 'sandbox_after_deadline');
    expect(result.success).toBe(false);
    expect(JSON.stringify(result)).toMatch(/trade deadline \(2027-02-11/);
    expect(store.version.revision).toBe(1);
  });
});

/**
 * Re-signing your own free agent with Bird rights in the Sandbox. The Bird
 * type, prior salary and limits come from the rights history the publisher
 * adds for this Season's cap holds (pinned CBA2-C14.10 to C14.22).
 */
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
import { createCanonicalTeamTotalsSnapshot } from '@/features/architect/utils/capTotals/computeTeamCapTotals';
import { openBrowserSandbox } from '@/features/architect/workspace/browserSandbox';
import type { SandboxStart } from '@/features/architect/workspace/sandboxStart';
import { createMemorySandboxStorage } from '@/features/architect/workspace/sandboxStore';
import { registerActiveSandbox } from '@/features/architect/workspace/workspaceRegistry';
import { createEmptyTradeSalaryMatchingElection } from '@/schemas/tradeSalaryMatchingPath';
import { loadSandboxStartWithEvidence } from './sandboxStartWithEvidence';

const DATE = '2026-11-14';
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose team rows
type Row = Record<string, any>;

let start: SandboxStart;
beforeAll(async () => {
  start = await loadSandboxStartWithEvidence();
});
afterEach(() => registerActiveSandbox(null));

const seasons = ['2026-27', '2027-28', '2028-29', '2029-30', '2030-31'];

describe('re-signing your own free agent in the Sandbox', { timeout: 300_000 }, () => {
  it('re-signs with Bird rights, refuses what the rules bar, survives reload and chains with a trade', async () => {
    const storage = createMemorySandboxStorage();
    const open = () =>
      openBrowserSandbox({
        storage,
        sourceVersion: start.startId,
        loadStart: async () => start,
        now: () => '2026-11-30T00:00:00.000Z',
      });
    let store = await open();
    const team = async (code: string) => (await getTeam(store.scopeId, code)) as Row;
    const resign = (teamCode: string, playerId: string, salaries: number[], op: string) =>
      applyWorldMutation({
        userId: 'anonymous-visitor',
        worldId: store.scopeId,
        seasonId: '2026-27',
        mutationType: 'signFreeAgent',
        operationId: op,
        payload: {
          teamCode,
          playerId,
          asOfDate: DATE,
          signedUsing: 'Bird Rights',
          contract: {
            contractType: 'Standard',
            years: salaries.length,
            contractYears: salaries.length,
            totalValue: salaries.reduce((sum, salary) => sum + salary, 0),
            signedUsing: 'Bird Rights',
            salariesByYear: salaries.map((salary, index) => ({
              season: seasons[index],
              salary,
              capHit: salary,
              guaranteed: true,
            })),
          },
        },
      } as never);
    const holds = async (code: string) =>
      ((await team(code)).capHolds as Row[])
        .filter((hold) => hold.season === '2026-27')
        .map((hold) => hold.playerId);
    const teamSalary = async (code: string) =>
      createCanonicalTeamTotalsSnapshot((await team(code)) as never, 2027, { asOfDate: DATE }).teamSalary;
    const green = async () =>
      ((await team('HOU')).players as Row[]).find((player) => player.id === 'jeff_green');

    // Houston is over the Salary Cap and holds Jeff Green's Full Bird rights.
    expect(await holds('HOU')).toEqual(['jeff_green']);
    const salaryBefore = (await teamSalary('HOU')) as number;
    expect(salaryBefore).toBeGreaterThan(164_961_000);
    const exceptionsBefore = JSON.stringify((await team('HOU')).exceptions);

    // Refused, nothing saved:
    // - another team has no Bird rights for him;
    const otherTeam = await resign('POR', 'jeff_green', [5_000_000], 'resign_por');
    expect(otherTeam.error).toMatch(/holds no Bird rights/);
    // - a later season rises by more than 8% of the first year (C14.12);
    const raise = await resign('HOU', 'jeff_green', [5_000_000, 5_500_000], 'resign_raise');
    expect(raise.error).toMatch(/more than 8%/);
    // - above his Maximum Annual Salary (C14.10);
    const overMax = await resign('HOU', 'jeff_green', [60_000_000], 'resign_max');
    expect(overMax.success).toBe(false);
    expect(JSON.stringify(overMax)).toMatch(/max|limit/i);
    // - four seasons for a player who is 40 (Over-38 rule, C17.1).
    const fourYears = await resign(
      'HOU',
      'jeff_green',
      [5_000_000, 5_000_000, 5_000_000, 5_000_000],
      'resign_four'
    );
    expect(fourYears.error).toMatch(/38 or older.*Over-38/);
    expect(store.version.revision).toBe(0);

    // Houston re-signs him over the cap for two seasons with an 8% raise.
    const signed = await resign('HOU', 'jeff_green', [5_000_000, 5_400_000], 'resign_green');
    expect(signed.error ?? null).toBeNull();
    expect(store.version.revision).toBe(1);
    expect(await green()).toMatchObject({
      contract: { signedUsing: 'Bird', signingTeam: 'HOU' },
    });
    // The contract replaces the hold; no exception is used.
    expect(await holds('HOU')).toEqual([]);
    expect(await teamSalary('HOU')).toBe(salaryBefore - 2_449_421 + 5_000_000);
    expect(JSON.stringify((await team('HOU')).exceptions)).toBe(exceptionsBefore);
    expect(await store.get('freeAgents/jeff_green')).toBeNull();

    // He is under contract now: a second re-sign is refused.
    const again = await resign('HOU', 'jeff_green', [5_000_000], 'resign_again');
    expect(again.success).toBe(false);
    expect(store.version.revision).toBe(1);

    // Reload: the re-sign is saved on this browser.
    store = await open();
    expect(store.version.revision).toBe(1);
    expect(await green()).toMatchObject({ contract: { signedUsing: 'Bird' } });
    expect(await holds('HOU')).toEqual([]);

    // Chained trade. A newly signed player cannot be traded until the later
    // of three months and December 15 (CBA2-L03.17), so Green is refused...
    const roster: Record<string, Row[]> = {
      HOU: (await team('HOU')).players as Row[],
      CHA: (await team('CHA')).players as Row[],
    };
    const send = (code: string, ids: readonly string[], to: string) => ({
      teamCode: code,
      sends: ids.map((id) => ({
        ...(roster[code] ?? []).find((p) => p.id === id),
        playerId: id,
        tradeTo: to,
      })),
      entitlementsOut: [],
      salaryMatchingElection: createEmptyTradeSalaryMatchingElection('EXPANDED_TPE'),
    });
    const trade = (teams: unknown[], op: string) =>
      applyWorldMutation({
        userId: 'anonymous-visitor',
        worldId: store.scopeId,
        seasonId: '2026-27',
        mutationType: 'executeTrade',
        operationId: op,
        payload: {
          asOfDate: DATE,
          tradeCtx: { worldId: store.scopeId, seasonId: '2026-27', source: 'tradeMachine', asOfDate: DATE, yearKey: '2026-27' },
          teams,
        },
      } as never);
    const greenTrade = await trade(
      [send('HOU', ['jabari_smith_jr', 'jeff_green'], 'CHA'), send('CHA', ['grayson_allen'], 'HOU')],
      'trade_with_green'
    );
    expect(greenTrade.success).toBe(false);
    expect(JSON.stringify(greenTrade)).toMatch(/L03\.17/);
    expect(store.version.revision).toBe(1);

    // ...while a trade without him goes through and keeps his contract.
    const other = await trade(
      [send('HOU', ['jabari_smith_jr'], 'CHA'), send('CHA', ['grayson_allen'], 'HOU')],
      'trade_hou_cha'
    );
    expect(other.error ?? null).toBeNull();
    store = await open();
    expect(((await team('CHA')).players as Row[]).map((p) => p.id)).toContain('jabari_smith_jr');
    expect(await green()).toMatchObject({ contract: { signedUsing: 'Bird' } });
  });

  it('refuses a Bird re-sign after the rights are renounced', async () => {
    const store = await openBrowserSandbox({
      storage: createMemorySandboxStorage(),
      sourceVersion: start.startId,
      loadStart: async () => start,
      now: () => '2026-11-30T00:00:00.000Z',
    });
    const renounced = await applyWorldMutation({
      userId: 'anonymous-visitor',
      worldId: store.scopeId,
      seasonId: '2026-27',
      mutationType: 'renounceRights',
      operationId: 'renounce_green',
      payload: { teamCode: 'HOU', playerId: 'jeff_green', asOfDate: DATE },
    } as never);
    expect(renounced.error ?? null).toBeNull();
    const result = await applyWorldMutation({
      userId: 'anonymous-visitor',
      worldId: store.scopeId,
      seasonId: '2026-27',
      mutationType: 'signFreeAgent',
      operationId: 'resign_after_renounce',
      payload: {
        teamCode: 'HOU',
        playerId: 'jeff_green',
        asOfDate: DATE,
        signedUsing: 'Bird Rights',
        contract: {
          contractType: 'Standard',
          years: 1,
          contractYears: 1,
          totalValue: 5_000_000,
          signedUsing: 'Bird Rights',
          salariesByYear: [{ season: '2026-27', salary: 5_000_000, capHit: 5_000_000, guaranteed: true }],
        },
      },
    } as never);
    expect(result.error).toMatch(/renounced his rights/);
    expect(store.version.revision).toBe(1);
  });
});

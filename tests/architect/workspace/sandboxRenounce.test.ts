/**
 * Renouncing rights in the Sandbox: the saved-World renunciation runs on the
 * public starting data (with the rights history the publisher adds for this
 * Season's cap holds) and commits to this browser.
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
import { projectRightsStateAsOf } from '@/features/architect/utils/rightsHistory';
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

describe('renouncing rights in the Sandbox', { timeout: 300_000 }, () => {
  it('renounces, refuses, survives reload and chains with a trade', async () => {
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
    const renounce = (teamCode: string, playerId: string, op: string) =>
      applyWorldMutation({
        userId: 'anonymous-visitor',
        worldId: store.scopeId,
        seasonId: '2026-27',
        mutationType: 'renounceRights',
        operationId: op,
        payload: { teamCode, playerId, asOfDate: DATE },
      } as never);
    const holds = async (code: string) =>
      ((await team(code)).capHolds as Row[]).filter((hold) => hold.season === '2026-27').map((hold) => hold.playerId);
    const teamSalary = async (code: string) =>
      createCanonicalTeamTotalsSnapshot((await team(code)) as never, 2027, { asOfDate: DATE }).teamSalary;
    const rights = async (code: string, playerId: string) =>
      projectRightsStateAsOf({
        ledger: (await team(code)).rightsLedger,
        worldId: store.scopeId,
        teamId: code,
        playerId,
        asOfDate: DATE,
        salaryCapYear: 2027,
      });

    // Houston holds Jeff Green's Full Bird rights at $2,449,421.
    expect(await holds('HOU')).toEqual(['jeff_green']);
    expect(await rights('HOU', 'jeff_green')).toMatchObject({ status: 'available', birdType: 'Full Bird', freeAgentAmount: 2_449_421 });
    const salaryBefore = await teamSalary('HOU');
    expect(salaryBefore).not.toBeNull();

    // Refused: Kelly Olynyk's amount depends on the unpublished average
    // salary, so his rights cannot be renounced yet. Nothing is saved.
    const olynyk = await renounce('SAS', 'kelly_olynyk', 'renounce_olynyk');
    expect(olynyk.success).toBe(false);
    expect(JSON.stringify(olynyk)).toMatch(/Estimated Average Player Salary/);
    expect(store.version.revision).toBe(0);

    // Houston renounces Green: the hold leaves Team Salary.
    const green = await renounce('HOU', 'jeff_green', 'renounce_green');
    expect(green.error ?? null).toBeNull();
    expect(await holds('HOU')).toEqual([]);
    expect(await teamSalary('HOU')).toBe((salaryBefore as number) - 2_449_421);
    expect((await rights('HOU', 'jeff_green')).status).toBe('renounced');

    // Renouncing again is refused.
    const again = await renounce('HOU', 'jeff_green', 'renounce_green_again');
    expect(again.success).toBe(false);

    // Reload: the renunciation is saved on this browser.
    const revision = store.version.revision;
    store = await open();
    expect(store.version.revision).toBe(revision);
    expect(await holds('HOU')).toEqual([]);
    expect((await rights('HOU', 'jeff_green')).status).toBe('renounced');

    // Chained trade: Jabari Smith Jr. to Charlotte for Grayson Allen. The
    // renunciation stays, and so does Charlotte's own hold (Xavier Tillman).
    const send = async (code: string, ids: readonly string[], to: string) => ({
      teamCode: code,
      sends: ids.map((id) => ({
        ...(roster[code] ?? []).find((p) => p.id === id),
        playerId: id,
        tradeTo: to,
      })),
      entitlementsOut: [],
      salaryMatchingElection: createEmptyTradeSalaryMatchingElection('EXPANDED_TPE'),
    });
    const roster: Record<string, Row[]> = {
      HOU: (await team('HOU')).players as Row[],
      CHA: (await team('CHA')).players as Row[],
    };
    const trade = await applyWorldMutation({
      userId: 'anonymous-visitor',
      worldId: store.scopeId,
      seasonId: '2026-27',
      mutationType: 'executeTrade',
      operationId: 'trade_hou_cha',
      payload: {
        asOfDate: DATE,
        tradeCtx: { worldId: store.scopeId, seasonId: '2026-27', source: 'tradeMachine', asOfDate: DATE, yearKey: '2026-27' },
        teams: [await send('HOU', ['jabari_smith_jr'], 'CHA'), await send('CHA', ['grayson_allen'], 'HOU')],
      },
    } as never);
    expect(trade.error ?? null).toBeNull();
    store = await open();
    expect(((await team('CHA')).players as Row[]).map((p) => p.id)).toContain('jabari_smith_jr');
    expect(await holds('HOU')).toEqual([]);
    expect((await rights('HOU', 'jeff_green')).status).toBe('renounced');
    expect(await holds('CHA')).toEqual(['xavier_tillman']);
  });
});


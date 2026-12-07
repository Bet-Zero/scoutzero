/**
 * Option decisions in the Sandbox: the saved-World option pipeline runs on
 * the public starting data (with the option terms the publisher adds) and
 * commits to this browser.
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
import { loadWorldGovernedOptionEntries } from '@/features/architect/utils/optionDecisions';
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

// Notice delivered, received by the league and forwarded on the Sandbox
// date, after the starting contracts take effect.
const notice = (recipient: string) => ({
  deliveredAt: '2026-11-14T10:00:00-05:00',
  method: 'email' as const,
  recipient,
  leagueReceivedAt: '2026-11-14T11:00:00-05:00',
  playersAssociationForwardedAt: '2026-11-14T12:00:00-05:00',
});

describe('option decisions in the Sandbox', { timeout: 300_000 }, () => {
  it('decides, refuses, survives reload and chains with a trade', async () => {
    const storage = createMemorySandboxStorage();
    const open = () =>
      openBrowserSandbox({
        storage,
        sourceVersion: start.startId,
        loadStart: async () => start,
        now: () => '2026-11-30T00:00:00.000Z',
      });
    let store = await open();
    const entry = async (team: string, playerId: string, targetYear: number) =>
      (
        await loadWorldGovernedOptionEntries({
          worldId: store.scopeId,
          teamId: team,
          worldAsOfDate: DATE,
          overlays: ((await getTeam(store.scopeId, team)) as Row).contractEventLedgers ?? [],
        })
      ).find((e) => e.playerId === playerId && e.targetYear === targetYear)!;
    const decide = async (
      team: string,
      playerId: string,
      targetYear: number,
      accepted: boolean,
      recipient: string,
      op: string
    ) => {
      const option = await entry(team, playerId, targetYear);
      return applyWorldMutation({
        userId: 'anonymous-visitor',
        worldId: store.scopeId,
        seasonId: '2026-27',
        mutationType: 'optionDecision',
        operationId: op,
        payload: {
          teamCode: team,
          playerId,
          contractId: option.contractId,
          targetYear,
          accepted,
          optionNotice: notice(recipient),
          asOfDate: DATE,
        },
      } as never);
    };
    const player = async (team: string, playerId: string) =>
      ((await getTeam(store.scopeId, team)).players as Row[]).find((p) => p.id === playerId);

    // Refused: Asa Newell's 2028-29 Rookie Scale option cannot be exercised
    // before its window opens. Nothing is saved.
    expect((await entry('ATL', 'asa_newell', 2029)).availability.status).toBe('ready');
    const early = await decide('ATL', 'asa_newell', 2029, true, 'asa_newell', 'opt_newell_early');
    expect(early.success).toBe(false);
    expect(JSON.stringify(early)).toMatch(/before the governed decision window opened/);
    expect(store.version.revision).toBe(0);

    // Paul George exercises his 2027-28 Player Option (notice to the team).
    expect((await entry('BOS', 'paul_george', 2028)).availability.status).toBe('ready');
    const george = await decide('BOS', 'paul_george', 2028, true, 'BOS', 'opt_george');
    expect(george.error ?? null).toBeNull();
    const afterGeorge = store.version.revision;
    expect(afterGeorge).toBe(1); // nothing saved by the refused early decision
    // Brooklyn exercises its 2027-28 Team Option on Josh Minott (notice to
    // the player).
    const minott = await decide('BKN', 'josh_minott', 2028, true, 'josh_minott', 'opt_minott');
    expect(minott.error ?? null).toBeNull();
    // Julius Randle declines his 2027-28 Player Option today. He stays under
    // contract (and on the roster) through 2026-27; the option year is gone.
    const holdsBefore = JSON.stringify((await getTeam(store.scopeId, 'BKN')).capHolds);
    const randle = await decide('BKN', 'julius_randle', 2028, false, 'BKN', 'opt_randle');
    expect(randle.error ?? null).toBeNull();
    // A decided option cannot be decided again.
    const again = await decide('BOS', 'paul_george', 2028, false, 'BOS', 'opt_george_again');
    expect(again.success).toBe(false);

    // Reload: both decisions are saved on this browser.
    const revision = store.version.revision;
    store = await open();
    expect(store.version.revision).toBe(revision);
    expect((await entry('BOS', 'paul_george', 2028)).availability.status).toBe('decided');
    expect((await entry('BKN', 'josh_minott', 2028)).availability.status).toBe('decided');
    const randleRow = await player('BKN', 'julius_randle');
    expect(randleRow).toBeTruthy();
    expect((randleRow!.contract.salariesByYear as Row[]).map((row) => row.season)).toEqual(['2025-26', '2026-27']);
    expect(randleRow!.contract.freeAgency).toMatchObject({ type: 'UFA', year: 2028 });
    // No cap hold is created now; his hold comes with free agency at the end.
    // The hold projected for his original end (2028-29) is removed; every
    // other hold is unchanged.
    const holdsAfter = (await getTeam(store.scopeId, 'BKN')).capHolds as Row[];
    expect(holdsAfter.filter((h) => h.playerId === 'julius_randle')).toEqual([]);
    expect(JSON.stringify(holdsAfter)).toBe(
      JSON.stringify((JSON.parse(holdsBefore) as Row[]).filter((h) => h.playerId !== 'julius_randle'))
    );
    // The declined option is no longer offered.
    expect(await entry('BKN', 'julius_randle', 2028)).toBeUndefined();
    const optionRow = async (team: string, playerId: string) =>
      ((await player(team, playerId))?.contract?.salariesByYear as Row[]).find(
        (row) => row.season === '2027-28'
      );
    expect(await optionRow('BOS', 'paul_george')).toMatchObject({ option: 'PO', optionUsed: true, salary: 56_586_670 });
    expect(await optionRow('BKN', 'josh_minott')).toMatchObject({ option: 'TO', optionUsed: true, salary: 4_500_000 });

    // Chained trades.
    const send = async (code: string, id: string, to: string) => ({
      teamCode: code,
      sends: [{ ...(await player(code, id)), playerId: id, tradeTo: to }],
      entitlementsOut: [],
      salaryMatchingElection: createEmptyTradeSalaryMatchingElection('EXPANDED_TPE'),
    });
    const trade = async (a: [string, string], b: [string, string], op: string) =>
      applyWorldMutation({
        userId: 'anonymous-visitor',
        worldId: store.scopeId,
        seasonId: '2026-27',
        mutationType: 'executeTrade',
        operationId: op,
        payload: {
          asOfDate: DATE,
          tradeCtx: { worldId: store.scopeId, seasonId: '2026-27', source: 'tradeMachine', asOfDate: DATE, yearKey: '2026-27' },
          teams: [await send(a[0], a[1], b[0]), await send(b[0], b[1], a[0])],
        },
      } as never);
    // Minott signed this summer: he cannot be traded until December 15.
    const barred = await trade(['BKN', 'josh_minott'], ['ATL', 'mouhamed_gueye'], 'trade_minott');
    expect(barred.success).toBe(false);
    expect(JSON.stringify(barred)).toMatch(/josh_minott: Free-agent signing cannot be traded until .*2026-12-15/);

    // Grayson Allen exercises his 2027-28 Player Option, then is traded for
    // Onyeka Okongwu; the exercised option goes with him.
    expect((await decide('CHA', 'grayson_allen', 2028, true, 'CHA', 'opt_allen')).error ?? null).toBeNull();
    const legal = await trade(['CHA', 'grayson_allen'], ['ATL', 'onyeka_okongwu'], 'trade_allen');
    expect(legal.error ?? null).toBeNull();
    store = await open();
    expect(await optionRow('ATL', 'grayson_allen')).toMatchObject({ option: 'PO', optionUsed: true, salary: 19_375_000 });
    // His contract history moved with him: Charlotte keeps none of it.
    const ledgersOf = async (t: string) =>
      (((await getTeam(store.scopeId, t)) as Row).contractEventLedgers ?? [])
        .map((l: Row) => String(l.ledgerId))
        .filter((id: string) => id.includes('grayson-allen'));
    expect(await ledgersOf('ATL')).toHaveLength(1);
    expect(await ledgersOf('CHA')).toHaveLength(0);
    expect((await entry('ATL', 'grayson_allen', 2028)).availability.status).toBe('decided');
    // Atlanta cannot decide the same option again.
    const twice = await decide('ATL', 'grayson_allen', 2028, false, 'ATL', 'opt_allen_again');
    expect(twice.success).toBe(false);
    expect(await optionRow('BOS', 'paul_george')).toMatchObject({ optionUsed: true });
  });
});

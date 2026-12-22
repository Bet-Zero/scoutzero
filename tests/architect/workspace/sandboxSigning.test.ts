/**
 * Free-agent signings in the Sandbox: the saved-World signing pipeline runs
 * on the real starting data and commits to this browser. A signing puts the
 * player on the team, uses the exception, and takes him out of the Sandbox's
 * free-agent pool in the same commit. Signings that need inputs the pool does
 * not have yet (years of service) stop with nothing saved.
 */
import { readFileSync } from 'node:fs';
import { prorateSigningMinimum, minimumSigningSeasonDays } from '@/features/architect/utils/signings/minimumSigningProration';
import { getCapRulesForYear } from '@/features/architect/utils/capRulesProfile/capRulesProfile';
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
import { createCanonicalTeamTotalsSnapshot } from '@/features/architect/utils/capTotals/computeTeamCapTotals';
import { getTeam } from '@/features/architect/utils/teamLoader';
import { openBrowserSandbox } from '@/features/architect/workspace/browserSandbox';
import {
  parseSandboxStart,
  type SandboxStart,
} from '@/features/architect/workspace/sandboxStart';
import { createMemorySandboxStorage } from '@/features/architect/workspace/sandboxStore';
import { registerActiveSandbox } from '@/features/architect/workspace/workspaceRegistry';
import { loadSandboxFreeAgents } from '@/features/architect/workspace/sandboxFreeAgentPool';
import { createEmptyTradeSalaryMatchingElection } from '@/schemas/tradeSalaryMatchingPath';
import { loadSandboxStartWithEvidence } from './sandboxStartWithEvidence';

const FILE = join(
  __dirname,
  '../../../public/architect/sandbox-starts/scoutzero-start-2026-11-14-v3.json'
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

function sign(
  scopeId: string,
  teamCode: string,
  playerId: string,
  signedUsing: string,
  salary: number,
  // As the Free Agency room sends it, from the free agent's row.
  yearsOfService?: number,
  capHit: number = salary
) {
  return applyWorldMutation({
    userId: 'anonymous-visitor',
    worldId: scopeId,
    seasonId: '2026-27',
    mutationType: 'signFreeAgent',
    operationId: `sandbox_sign_${teamCode}_${playerId}`,
    payload: {
      teamCode,
      playerId,
      asOfDate: '2026-11-14',
      signedUsing,
      contract: {
        contractType: 'Standard',
        years: 1,
        contractYears: 1,
        totalValue: salary,
        signedUsing,
        ...(yearsOfService === undefined ? {} : { yearsOfService }),
        salariesByYear: [
          { season: '2026-27', salary, capHit, guaranteed: true },
        ],
      },
    },
  });
}

async function portlandTrade(scopeId: string) {
  const team = (code: string) => getTeam(scopeId, code);
  const roster: Record<string, Row[]> = {
    POR: (await team('POR')).players ?? [],
    CHA: (await team('CHA')).players ?? [],
  };
  const send = (code: string, playerIds: readonly string[], to: string) => ({
    teamCode: code,
    sends: playerIds.map((id) => ({ ...(roster[code] ?? []).find((p) => p.id === id), playerId: id, tradeTo: to })),
    entitlementsOut: [],
    salaryMatchingElection: createEmptyTradeSalaryMatchingElection('EXPANDED_TPE'),
  });
  const trade = (teams: unknown[], op: string) =>
    applyWorldMutation({
      userId: 'anonymous-visitor',
      worldId: scopeId,
      seasonId: '2026-27',
      mutationType: 'executeTrade',
      operationId: op,
      payload: {
        asOfDate: '2026-11-14',
        tradeCtx: { worldId: scopeId, seasonId: '2026-27', source: 'tradeMachine', asOfDate: '2026-11-14', yearKey: '2026-27' },
        teams,
      },
    } as never);
  return { trade, send };
}

describe('free-agent signings in the Sandbox', { timeout: 120_000 }, () => {
  it('signs a free agent with the Mid-Level Exception and takes him off the pool', async () => {
    const store = await openReal();
    const before = (await getTeam(store.scopeId, 'POR')) as Row;
    const mleBefore = (before.exceptions as { mle: Row }).mle;

    const result = await sign(store.scopeId, 'POR', 'aaron_holiday', 'Full MLE', 5_000_000);
    expect(result.error ?? null).toBeNull();

    const por = (await getTeam(store.scopeId, 'POR')) as Row;
    const signed = (por.players as Row[]).find((p) => p.id === 'aaron_holiday');
    expect(signed).toBeDefined();
    expect((por.exceptions as { mle: Row }).mle).toMatchObject({
      usedAmount: Number(mleBefore.usedAmount) + 5_000_000,
      remainingAmount: Number(mleBefore.remainingAmount) - 5_000_000,
    });
    expect(await store.get('freeAgents/aaron_holiday')).toBeNull();
    expect((await loadSandboxFreeAgents(store)).map((agent) => agent.id)).not.toContain(
      'aaron_holiday'
    );
    expect(store.version.revision).toBe(1);

    // He is no longer a free agent: a second signing is refused.
    const again = await sign(store.scopeId, 'NYK', 'aaron_holiday', 'Full MLE', 1_000_000);
    expect(again.success).toBe(false);
    expect(store.version.revision).toBe(1);
  });

  it('removes only the previous team’s live hold when another team signs the player', async () => {
    const published = await loadSandboxStartWithEvidence();
    const storage = createMemorySandboxStorage();
    const open = () => openBrowserSandbox({
      storage, sourceVersion: published.startId, loadStart: async () => published,
      now: () => '2026-12-01T00:00:00.000Z',
    });
    let store = await open();
    // The pool's last-team label says MIL, but PHX actually carries this hold.
    const team = async (code: string) => getTeam(store.scopeId, code);
    // First save a roster change. Its new team document can omit season.
    const { trade, send } = await portlandTrade(store.scopeId);
    const swapped = await trade([
      send('POR', ['sidy_cissoko'], 'CHA'),
      send('CHA', ['ryan_kalkbrenner'], 'POR'),
    ], 'trade_before_signing');
    expect(swapped.error ?? null).toBeNull();
    store = await open();
    const before = await team('PHX');
    const other = await team('MIL');
    const salary = (snapshot: typeof before) =>
      Number(createCanonicalTeamTotalsSnapshot(snapshot, 2027, { asOfDate: '2026-11-14' }).teamSalary);
    expect(salary(before)).toBeGreaterThan(160_000_000);
    const holds = (snapshot: typeof before) => snapshot.capHolds ?? [];
    const playerId = 'amir_coffey';
    expect(holds(before)).toContainEqual(expect.objectContaining({
      playerId, season: '2026-27', amount: 2_449_421,
    }));
    const result = await sign(store.scopeId, 'POR', playerId, 'Full MLE', 5_000_000);
    expect(result.error ?? null).toBeNull();
    store = await open();
    const after = await team('PHX');
    // CBA2-C01.2 and .8: a signed veteran no longer counts as an unsigned free agent.
    expect(salary(after)).toBe(salary(before) - 2_449_421);
    expect(holds(after)).toEqual(holds(before).filter((row) => row.playerId !== playerId));
    expect(salary(await team('MIL'))).toBe(salary(other));
    expect((await team('POR')).roster).toContain(playerId);
    expect(store.version.revision).toBe(2);
  });

  it('survives reload and chains with a trade', async () => {
    // The published start, with the contract evidence trades check.
    const published = await loadSandboxStartWithEvidence();
    const storage = createMemorySandboxStorage();
    const open = () =>
      openBrowserSandbox({ storage, sourceVersion: published.startId, loadStart: async () => published, now: () => '2026-12-01T00:00:00.000Z' });
    let store = await open();
    const team = async (code: string) => (await getTeam(store.scopeId, code)) as Row;
    const ids = async (code: string) => ((await team(code)).players as Row[]).map((p) => p.id);

    expect((await sign(store.scopeId, 'POR', 'aaron_holiday', 'Full MLE', 5_000_000)).error ?? null).toBeNull();
    const mleAfter = JSON.stringify(((await team('POR')).exceptions as { mle: Row }).mle);

    // Reload: the signing is saved on this browser, exception use included.
    store = await open();
    expect(store.version.revision).toBe(1);
    expect(await ids('POR')).toContain('aaron_holiday');
    expect(JSON.stringify(((await team('POR')).exceptions as { mle: Row }).mle)).toBe(mleAfter);
    expect(await store.get('freeAgents/aaron_holiday')).toBeNull();

    // Chained trade. A newly signed free agent cannot be traded until the
    // later of three months and December 15 (CBA2-L03.17)...
    const { trade, send } = await portlandTrade(store.scopeId);
    const withHoliday = await trade(
      [send('POR', ['sidy_cissoko', 'aaron_holiday'], 'CHA'), send('CHA', ['ryan_kalkbrenner'], 'POR')],
      'trade_with_holiday'
    );
    expect(withHoliday.success).toBe(false);
    expect(JSON.stringify(withHoliday)).toMatch(/L03\.17/);
    expect(store.version.revision).toBe(1);

    // ...while a trade without him goes through and keeps the signing.
    const other = await trade([send('POR', ['sidy_cissoko'], 'CHA'), send('CHA', ['ryan_kalkbrenner'], 'POR')], 'trade_por_cha');
    expect(other.error ?? null).toBeNull();
    store = await open();
    expect(store.version.revision).toBe(2);
    expect(await ids('CHA')).toContain('sidy_cissoko');
    expect(await ids('POR')).toEqual(expect.arrayContaining(['aaron_holiday', 'ryan_kalkbrenner']));
  });

  it('charges the full MLE the agreed salary, down to the veteran’s prorated floor', async () => {
    const store = await openReal();
    // 149 of 174 days on Nov 14, including the signing day, at $3,876,529.
    // C05.1–.2: for a one-year veteran minimum, only the two-year
    // service charge hits the books. The MLE still spends the actual offer.
    const offer = (salary: number, charge: number = salary) =>
      sign(store.scopeId, 'POR', 'alec_burks', 'Full MLE', salary, 14, charge);
    const failed = await offer(3_319_555);
    expect(failed.success).toBe(false);
    expect(failed.error).toMatch(/below.*minimum/i);
    expect(store.version.revision).toBe(0);
    expect((await offer(4_000_000, 3_319_556)).error).toMatch(/cap hit/);
    expect(store.version.revision).toBe(0);
    const signed = await offer(3_319_556, 2_097_493);
    expect(signed.error ?? null).toBeNull();
    const team = await getTeam(store.scopeId, 'POR');
    expect(team.players).toContainEqual(expect.objectContaining({
      id: 'alec_burks',
      contract: expect.objectContaining({
        salariesByYear: [expect.objectContaining({ salary: 3_319_556, capHit: 2_097_493 })],
      }),
    }));
    expect(team.exceptions).toMatchObject({ mle: { usedAmount: 3_319_556 } });
  });

  it.each(['Minimum', 'Full MLE'])('stops a %s signing that needs years of service, with nothing saved', async (method) => {
    const store = await openReal();
    // Alex Antetokounmpo's only seasons were two-way: unresolved, so it stops.
    const result = await sign(store.scopeId, 'POR', 'alex_antetokounmpo', method, 2_500_000);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/years of service/i);
    expect(await store.get('freeAgents/alex_antetokounmpo')).not.toBeNull();
    expect(store.version.revision).toBe(0);
  });

  it('signs a minimum contract at the prorated minimum for the free agent\'s years of service', async () => {
    const store = await openReal();
    // Alec Burks: 14 years of service from the NBA's own season list (10+).
    // He is paid his own prorated minimum; for a one-year veteran minimum the
    // team is charged the two-year minimum (CBA2-C07.2).
    const days = minimumSigningSeasonDays('2026-11-14', 2027);
    const minimums = getCapRulesForYear(2027).salaries;
    const salary = prorateSigningMinimum(minimums.getMinimumForYOS(14), days);
    const charge = prorateSigningMinimum(minimums.getMinimumForYOS(2), days);
    expect(salary).toBeGreaterThan(charge);
    const result = await sign(store.scopeId, 'POR', 'alec_burks', 'Minimum', salary, 14, charge);
    expect(result.error ?? null).toBeNull();
    const por = (await getTeam(store.scopeId, 'POR')) as Row;
    expect((por.players as Row[]).some((p) => p.id === 'alec_burks')).toBe(true);
    expect(await store.get('freeAgents/alec_burks')).toBeNull();
  });

  it('gives Brooklyn its Room MLE, not a mislabeled Non-Taxpayer MLE', async () => {
    const store = await openReal();
    const exceptions = ((await getTeam(store.scopeId, 'BKN')) as Row).exceptions as Row;
    expect(exceptions.mle ?? null).toBeNull();
    expect(JSON.stringify(exceptions)).toContain('"type":"Room"');
    // Brooklyn carries 15 players, so the signing stops on the roster limit,
    // not on the exception.
    const result = await sign(store.scopeId, 'BKN', 'aaron_holiday', 'Room MLE', 5_000_000, 8);
    expect(result.error).toMatch(/15-player roster limit/);
  });

  it('treats the Knicks\' Mid-Level as the Taxpayer MLE it is', async () => {
    const store = await openReal();
    const exceptions = ((await getTeam(store.scopeId, 'NYK')) as Row).exceptions as Row;
    expect(exceptions.mle ?? null).toBeNull();
    expect(JSON.stringify(exceptions)).toContain('"type":"Taxpayer"');
    // New York is over the First Apron with about $0.82M below the Second
    // Apron: a $5M Taxpayer MLE signing stops on that limit, not because a
    // "Non-Taxpayer" MLE is unavailable above the First Apron.
    const result = await sign(store.scopeId, 'NYK', 'aaron_holiday', 'Taxpayer MLE', 5_000_000, 8);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/second apron/i);
    expect(result.error).not.toMatch(/Non-taxpayer MLE unavailable/i);
  });

  it('refuses a signing that would overfill the roster', async () => {
    const store = await openReal();
    // Detroit carries 15 Standard players.
    const result = await sign(store.scopeId, 'DET', 'alec_burks', 'Full MLE', 5_000_000);
    expect(result.success).toBe(false);
    expect(JSON.stringify(result)).toMatch(/15-player roster limit/);
    expect(store.version.revision).toBe(0);
  });
});

/**
 * Waivers in the Sandbox: the saved-World waiver pipeline runs on the real
 * public starting data and commits to this browser. Standard, stretch and
 * buyout waivers apply; a waiver whose Contract still has an undecided option
 * stops with nothing saved. A Sandbox player comes from the Sandbox's own
 * starting data, never the shared base player collection.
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
import { updateWorldAsOfDate } from '@/features/architect/utils/worldManager';
import {
  availableFreeAgents, leagueWaivers, loadSandboxFreeAgents,
} from '@/features/architect/workspace/sandboxFreeAgentPool';
import { getPlayer, getTeam } from '@/features/architect/utils/teamLoader';
import { loadWorldGovernedWaiverEntries } from '@/features/architect/utils/waivers/worldWaiverAuthority';
import { openBrowserSandbox } from '@/features/architect/workspace/browserSandbox';
import {
  parseSandboxStart,
  type SandboxStart,
} from '@/features/architect/workspace/sandboxStart';
import { createMemorySandboxStorage } from '@/features/architect/workspace/sandboxStore';
import { registerActiveSandbox } from '@/features/architect/workspace/workspaceRegistry';
import { createEmptyTradeSalaryMatchingElection } from '@/schemas/tradeSalaryMatchingPath';
import { loadSandboxStartWithEvidence } from './sandboxStartWithEvidence';

const FILE = join(
  __dirname,
  '../../../public/architect/sandbox-starts/scoutzero-start-2026-11-14-v3.json'
);
const RECEIVED_AT = '2026-11-14T12:00:00-05:00';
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
    now: () => '2026-11-30T00:00:00.000Z',
  });

function waive(
  scopeId: string,
  teamCode: string,
  playerId: string,
  contractId: string,
  path: 'standard' | 'waive-and-stretch' | 'buyout',
  buyoutReduction = 0
) {
  const buyout = path === 'buyout';
  return applyWorldMutation({
    userId: 'anonymous-visitor',
    worldId: scopeId,
    seasonId: '2026-27',
    mutationType: 'waivePlayer',
    operationId: `sandbox_waive_${playerId}`,
    payload: {
      teamCode,
      playerId,
      contractId,
      asOfDate: '2026-11-14',
      stretch: path === 'waive-and-stretch',
      buyout,
      buyoutAmount: buyoutReduction,
      waiverProposal: {
        proposalVersion: 1,
        contractId,
        path,
        leagueReceivedAt: RECEIVED_AT,
        writtenStretchElection: path === 'waive-and-stretch',
        buyoutReduction,
        writtenBuyoutAgreement: buyout,
        playerSignatureRecorded: buyout,
        teamSignatureRecorded: buyout,
      },
    },
  });
}

const playerIds = async (scopeId: string, teamCode: string) =>
  ((await getTeam(scopeId, teamCode)).players as Row[]).map((p) => p.id);
const deadCapFor = async (scopeId: string, teamCode: string, playerId: string) =>
  ((await getTeam(scopeId, teamCode)).deadCap as Row[]).find(
    (row) => row.playerId === playerId
  );

describe('waivers in the Sandbox', { timeout: 120_000 }, () => {
  it('waives, stretches and buys out on the real starting data', async () => {
    const store = await openReal();

    const standard = await waive(
      store.scopeId,
      'BOS',
      'luka_garza',
      'sz:luka-garza:july-8-2025:2025-26:2026-27:veteran-contract',
      'standard'
    );
    expect(standard.error ?? null).toBeNull();
    expect(await playerIds(store.scopeId, 'BOS')).not.toContain('luka_garza');
    expect(await deadCapFor(store.scopeId, 'BOS', 'luka_garza')).toMatchObject({
      waiveDate: RECEIVED_AT,
    });

    const stretch = await waive(
      store.scopeId,
      'BOS',
      'sam_hauser',
      'sz:sam-hauser:july-23-2024:2025-26:2028-29:veteran-extension',
      'waive-and-stretch'
    );
    expect(stretch.error ?? null).toBeNull();
    expect(await playerIds(store.scopeId, 'BOS')).not.toContain('sam_hauser');
    expect(
      ((await deadCapFor(store.scopeId, 'BOS', 'sam_hauser'))?.amountByYear as Row[])
        .map((row) => row.season)
    ).toEqual(['2026-27', '2027-28', '2028-29']);

    const buyout = await waive(
      store.scopeId,
      'LAL',
      'jake_laravia',
      'sz:jake-laravia:july-6-2025:2025-26:2026-27:veteran-contract',
      'buyout',
      1_000_000
    );
    expect(buyout.error ?? null).toBeNull();
    expect(await playerIds(store.scopeId, 'LAL')).not.toContain('jake_laravia');
    // While the waiver is pending the full protected salary stays on the
    // books; the written reduction applies at expiry.
    expect(await deadCapFor(store.scopeId, 'LAL', 'jake_laravia')).toMatchObject({
      amountByYear: [{ season: '2026-27', amount: 6_000_000 }],
      waiveDate: RECEIVED_AT,
    });
    expect(store.version.revision).toBe(3);
    await updateWorldAsOfDate(store.scopeId, '2026-11-17');
    await expect(getPlayer(store.scopeId, 'BOS', 'sam_hauser')).rejects.toThrow(/cannot reacquire/);
    await expect(getPlayer(store.scopeId, 'LAL', 'jake_laravia')).rejects.toThrow(/cannot reacquire/);
  });

  it('keeps waivers pending until expiry, then signs the released player with prior-team set-off', async () => {
    const storage = createMemorySandboxStorage();
    const open = () => openBrowserSandbox({
      storage, loadStart: async () => start, now: () => '2026-11-30T00:00:00.000Z',
    });
    const store = await open();
    const room = await waive(store.scopeId, 'POR', 'branden_carlson',
      'sz:branden-carlson:july-1-2026:2026-27:2026-27:veteran-contract', 'standard');
    expect(room.error ?? null).toBeNull();
    const id = 'luka_garza';
    const waived = await waive(store.scopeId, 'BOS', id,
      'sz:luka-garza:july-8-2025:2025-26:2026-27:veteran-contract', 'standard');
    expect(waived.error ?? null).toBeNull();
    const original = await loadSandboxFreeAgents(store);
    const waivers = leagueWaivers([await getTeam(store.scopeId, 'BOS')]);
    const visible = (when: string) =>
      availableFreeAgents(original, new Set(), waivers, when).some((row) => row.id === id);
    expect(visible('2026-11-16T11:59:59-05:00')).toBe(false);
    expect(visible('2026-11-16T12:00:00-05:00')).toBe(true);
    expect(visible('2026-11-16')).toBe(false);
    expect(visible('2026-11-17')).toBe(true);
    await expect(getPlayer(store.scopeId, 'POR', id)).rejects.toThrow(/on waivers/);
    await updateWorldAsOfDate(store.scopeId, '2026-11-17');
    const reopened = await open();
    expect(await getPlayer(reopened.scopeId, 'POR', id)).toMatchObject({
      teamCode: 'BOS', bio: { yearsOfService: expect.any(Number) },
    });
    const sign = (salary: number) => applyWorldMutation({
      userId: 'anonymous-visitor', worldId: reopened.scopeId, seasonId: '2026-27',
      mutationType: 'signFreeAgent', operationId: 'sign-cleared-waiver-' + salary,
      payload: {
        teamCode: 'POR', playerId: id, asOfDate: '2026-11-17', signedUsing: 'Full MLE',
        contract: {
          contractType: 'Standard', years: 1, contractYears: 1,
          totalValue: salary, signedUsing: 'Full MLE',
          salariesByYear: [{ season: '2026-27', salary, capHit: salary, guaranteed: true }],
        },
      },
    });
    const signed = await sign(5_000_000);
    expect(signed.error ?? null).toBeNull();
    const after = await open();
    expect(await playerIds(after.scopeId, 'POR')).toContain(id);
    const revision = after.version.revision;
    expect((await sign(6_000_000)).error).toMatch(/already on POR/);
    expect(after.version.revision).toBe(revision);
    expect(await getPlayer(after.scopeId, 'POR', id)).toMatchObject({
      contract: { salariesByYear: [{ salary: 5_000_000 }] },
    });
    expect(await deadCapFor(after.scopeId, 'BOS', id)).toMatchObject({
      governedLifecycle: {
        setOffStatus: 'applied-nba-signing',
        setOffApplication: { signingTeamId: 'POR', reduction: 1_407_442 },
      },
    });
    expect(availableFreeAgents(original, new Set([id]), waivers, '2026-11-17')
      .some((row) => row.id === id)).toBe(false);
    await expect(getPlayer(after.scopeId, 'LAL', id)).rejects.toThrow(/already on POR/);
  });

  it.each([null, 0])('uses the published service count for waiver set-off (%s)', async (service) => {
    const id = 'alpha_diallo';
    const simulation = structuredClone(start.simulation);
    const contracts = simulation.teams.DEN.activeContracts as Row[];
    contracts.find((entry) => entry.player_id === id)!.yearsOfService = service;
    const store = await openBrowserSandbox({
      storage: createMemorySandboxStorage(),
      loadStart: async () => ({ ...start, simulation }),
      now: () => '2026-11-30T00:00:00.000Z',
    });
    // A prior roster move replaces the original active-contract rows.
    const first = await waive(store.scopeId, 'DEN', 'demar_derozan',
      'sz:demar-derozan:september-8-2026:2026-27:2026-27:veteran-contract', 'standard');
    expect(first.error ?? null).toBeNull();
    const rookie = await getPlayer(store.scopeId, 'DEN', id);
    expect(rookie.bio?.yearsOfService ?? null).toBe(service);
    const waived = await waive(store.scopeId, 'DEN', id,
      'sz:alpha-diallo:july-12-2026:2026-27:2026-27:rookie-contract', 'standard');
    expect(waived.error ?? null).toBeNull();
    await updateWorldAsOfDate(store.scopeId, '2026-11-17');
    const revision = store.version.revision;
    const signed = await applyWorldMutation({
      userId: 'anonymous-visitor', worldId: store.scopeId, seasonId: '2026-27',
      mutationType: 'signFreeAgent', operationId: 'sign-cleared-rookie',
      payload: {
        teamCode: 'POR', playerId: id, asOfDate: '2026-11-17', signedUsing: 'Full MLE',
        contract: {
          contractType: 'Standard', years: 1, contractYears: 1,
          totalValue: 2_500_000, signedUsing: 'Full MLE',
          salariesByYear: [{ season: '2026-27', salary: 2_500_000, capHit: 2_500_000, guaranteed: true }],
        },
      },
    });
    if (service === null) {
      expect(signed.error).toMatch(/years of service/i);
      expect(store.version.revision).toBe(revision);
    } else {
      expect(signed.error ?? null).toBeNull();
      expect(await deadCapFor(store.scopeId, 'DEN', id)).toMatchObject({
        governedLifecycle: {
          serviceAtWaiver: 0, setOffApplication: { applicableMinimumSalary: 1_357_763, reduction: 571_118 },
        },
      });
    }
  });

  it('applies the waiver first apron even on a veteran Minimum signing', async () => {
    const store = await openReal();
    const id = 'cj_mccollum';
    const waived = await waive(store.scopeId, 'ATL', id,
      'sz:cj-mccollum:june-22-2026:2026-27:2026-27:veteran-extension', 'standard');
    expect(waived.error ?? null).toBeNull();
    await updateWorldAsOfDate(store.scopeId, '2026-11-17');
    // His terminated deal paid $21M, above the $15,044,000 full MLE.
    const sign = (teamCode: string) => applyWorldMutation({
      userId: 'anonymous-visitor', worldId: store.scopeId, seasonId: '2026-27',
      mutationType: 'signFreeAgent', operationId: 'sign-cleared-' + teamCode,
      payload: {
        teamCode, playerId: id, asOfDate: '2026-11-17', signedUsing: 'Minimum',
        contract: {
          contractType: 'Standard', years: 1, contractYears: 1, yearsOfService: 13,
          totalValue: 3_252_720, signedUsing: 'Minimum',
          salariesByYear: [{ season: '2026-27', salary: 3_252_720, capHit: 2_055_261, guaranteed: true }],
        },
      },
    });
    const before = store.version.revision;
    expect((await sign('NYK')).error).toMatch(/first apron/i);
    expect(store.version.revision).toBe(before);
    expect((await sign('POR')).error ?? null).toBeNull();
    expect(await getTeam(store.scopeId, 'POR')).toMatchObject({
      hardCapLevel: 'firstApron', hardCapTriggeredBy: 'waivedPlayer',
    });
  });

  it('survives reload and chains with a trade', async () => {
    // The published start, with the contract evidence trades check.
    const published = await loadSandboxStartWithEvidence();
    const storage = createMemorySandboxStorage();
    const open = () =>
      openBrowserSandbox({ storage, sourceVersion: published.startId, loadStart: async () => published, now: () => '2026-11-30T00:00:00.000Z' });
    let store = await open();

    const waived = await waive(
      store.scopeId,
      'BOS',
      'luka_garza',
      'sz:luka-garza:july-8-2025:2025-26:2026-27:veteran-contract',
      'standard'
    );
    expect(waived.error ?? null).toBeNull();
    const deadCap = JSON.stringify(await deadCapFor(store.scopeId, 'BOS', 'luka_garza'));

    // Reload: the waiver and its dead money are saved on this browser.
    store = await open();
    expect(store.version.revision).toBe(1);
    expect(await playerIds(store.scopeId, 'BOS')).not.toContain('luka_garza');
    expect(JSON.stringify(await deadCapFor(store.scopeId, 'BOS', 'luka_garza'))).toBe(deadCap);

    // Chained trade: Boston trades after the waiver, and the dead money stays.
    const roster: Record<string, Row[]> = {
      BOS: (await getTeam(store.scopeId, 'BOS')).players as Row[],
      CHA: (await getTeam(store.scopeId, 'CHA')).players as Row[],
    };
    const send = (code: string, id: string, to: string) => ({
      teamCode: code,
      sends: [{ ...(roster[code] ?? []).find((p) => p.id === id), playerId: id, tradeTo: to }],
      entitlementsOut: [],
      salaryMatchingElection: createEmptyTradeSalaryMatchingElection('EXPANDED_TPE'),
    });
    const traded = await applyWorldMutation({
      userId: 'anonymous-visitor',
      worldId: store.scopeId,
      seasonId: '2026-27',
      mutationType: 'executeTrade',
      operationId: 'trade_bos_cha',
      payload: {
        asOfDate: '2026-11-14',
        tradeCtx: { worldId: store.scopeId, seasonId: '2026-27', source: 'tradeMachine', asOfDate: '2026-11-14', yearKey: '2026-27' },
        teams: [send('BOS', 'baylor_scheierman', 'CHA'), send('CHA', 'ryan_kalkbrenner', 'BOS')],
      },
    } as never);
    expect(traded.error ?? null).toBeNull();
    store = await open();
    expect(store.version.revision).toBe(2);
    expect(await playerIds(store.scopeId, 'BOS')).toContain('ryan_kalkbrenner');
    expect(await playerIds(store.scopeId, 'CHA')).toContain('baylor_scheierman');
    expect(JSON.stringify(await deadCapFor(store.scopeId, 'BOS', 'luka_garza'))).toBe(deadCap);
  });

  it('stops a waiver that needs an undecided option, with nothing saved', async () => {
    const store = await openReal();
    const before = await getTeam(store.scopeId, 'LAL');
    const result = await waive(
      store.scopeId,
      'LAL',
      'jaden_hardy',
      'sz:jaden-hardy:october-22-2024:2025-26:2027-28:veteran-extension',
      'standard'
    );
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/TO decision for 2027-28 is unresolved/);
    expect(await getTeam(store.scopeId, 'LAL')).toEqual(before);
    expect(store.version.revision).toBe(0);
  });

  it('stops a waiver that would also end a signed later extension', async () => {
    const store = await openReal();
    const before = await getTeam(store.scopeId, 'DAL');
    // Naji Marshall's 2026-27 Contract is followed by a signed 2027-28 to
    // 2029-30 extension whose protected salary the waiver does not count.
    const result = await waive(
      store.scopeId,
      'DAL',
      'naji_marshall',
      'sz:naji-marshall:july-6-2024:2024-25:2026-27:veteran-contract',
      'standard'
    );
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/signed later Contract \(an extension\)/);
    expect(await getTeam(store.scopeId, 'DAL')).toEqual(before);
    expect(store.version.revision).toBe(0);

    // The Full Cap Table shows the same stop before the action is offered.
    const entries = await loadWorldGovernedWaiverEntries({
      worldId: store.scopeId,
      teamId: 'DAL',
      worldAsOfDate: '2026-11-14',
    });
    const marshall = entries.find(
      (entry) =>
        entry.contractId ===
        'sz:naji-marshall:july-6-2024:2024-25:2026-27:veteran-contract'
    );
    expect(marshall?.availability).toMatchObject({
      status: 'needs-input',
      reasons: [expect.stringMatching(/signed later Contract/)],
    });
    // A player whose only Contract is the waived one is not stopped by it.
    const gafford = entries.find((entry) =>
      entry.contractId.startsWith('sz:daniel-gafford:')
    );
    expect(gafford?.availability.reasons ?? []).not.toContainEqual(
      expect.stringMatching(/signed later Contract/)
    );
  });

  it('reads a Sandbox player from the Sandbox, not the base collection', async () => {
    const store = await openReal();
    // No base player documents exist here; the Sandbox's own data is enough.
    const player = await getPlayer(store.scopeId, 'LAL', 'jake_laravia');
    expect(player).toMatchObject({ id: 'jake_laravia' });
    await expect(getPlayer(store.scopeId, 'LAL', 'sam_hauser')).rejects.toThrow(
      /not on LAL in this Sandbox/
    );
    // A free agent comes from the Sandbox's free-agent pool.
    expect(await getPlayer(store.scopeId, 'LAL', 'aaron_holiday')).toMatchObject({
      id: 'aaron_holiday',
      displayName: 'Aaron Holiday',
    });
  });
});

/**
 * The Sandbox on the real public starting data: the same 2026-27 contracts,
 * team finances and draft picks a current World starts from, published
 * without source identity. A player trade and a pick trade run the saved-
 * World pipeline and commit to this browser.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@/firebaseConfig', () => ({
  isSyntheticDraftReviewEnvironment: () => false,
  isGovernedDraftFixtureEnvironment: () => false,
  // As on the normal site, where current Worlds trade picks.
  isSimulationDraftLiveEnabled: () => true,
  db: {},
  functions: {},
  auth: {},
}));

import { applyWorldMutation } from '@/features/architect/utils/mutationPipeline';
import { loadStateForMutation } from '@/features/architect/utils/mutationPipeline.read.stateLoader';
import { getTeam } from '@/features/architect/utils/teamLoader';
import { isTwoWayTradePlayer } from '@/features/architect/utils/tradeMachine/utils/twoWayTradeSalary';
import { getWorldMetadata } from '@/features/architect/utils/worldManager.core';
import { decorateEntitlementForTrade } from '@/features/architect/utils/entitlements/entitlementTerms';
import { createEmptyTradeSalaryMatchingElection } from '@/schemas/tradeSalaryMatchingPath';
import { openBrowserSandbox } from '@/features/architect/workspace/browserSandbox';
import {
  SANDBOX_START_PIN,
  SandboxStartError,
  parseSandboxStart,
  type SandboxStart,
} from '@/features/architect/workspace/sandboxStart';
import {
  createMemorySandboxStorage,
  openSandbox,
} from '@/features/architect/workspace/sandboxStore';
import { registerActiveSandbox } from '@/features/architect/workspace/workspaceRegistry';
import { SOURCE_TRACE } from '../../../scripts/architect/publicSandboxStart';
import { buildSandboxFreeAgents } from '../../../scripts/architect/sandboxFreeAgents';

const FILE = join(
  __dirname,
  '../../../public/architect/sandbox-starts/scoutzero-start-2026-11-14-v4.json'
);
const NOW = () => '2026-11-30T00:00:00.000Z';
let text: string;
let start: SandboxStart;

beforeAll(async () => {
  text = readFileSync(FILE, 'utf8');
  start = await parseSandboxStart(text);
});
afterEach(() => registerActiveSandbox(null));

const openReal = () =>
  openBrowserSandbox({
    storage: createMemorySandboxStorage(),
    loadStart: async () => start,
    now: NOW,
  });

type Row = Record<string, unknown>;

describe('the public Sandbox starting data', () => {
  it('is the exact pinned file and carries no source identity', async () => {
    expect(start.startId).toBe(SANDBOX_START_PIN.startId);
    expect(text).not.toMatch(SOURCE_TRACE);
    expect(text).not.toMatch(/"representation"|"original"/);
    // The contract file has no source snapshots (the draft data's own apron
    // "observations" are season measurements, not source copies).
    expect(start.release).not.toHaveProperty('observations');
    await expect(parseSandboxStart(text.replace('2026-27', '2026-28'))).rejects.toThrow(
      SandboxStartError
    );
  });
});

describe('the Sandbox free-agent pool', { timeout: 120_000 }, () => {
  it('is rebuilt exactly from the free-agent list and the June 5 records', async () => {
    const list = JSON.parse(
      readFileSync(
        join(__dirname, '../../../scripts/architect/data/sandbox-free-agents-2026-11-14.json'),
        'utf8'
      )
    );
    const rebuilt = await buildSandboxFreeAgents({
      june5Release: JSON.parse(
        readFileSync(
          join(
            __dirname,
            '../../../server/assets/contract-source-releases/salaryswish-retained-2026-06-05-v1.json'
          ),
          'utf8'
        )
      ),
      players: list.players,
      yearsOfService: new Map(
        (
          JSON.parse(
            readFileSync(
              join(__dirname, '../../../scripts/architect/data/nba-years-of-service-2026-11-14.json'),
              'utf8'
            )
          ) as { players: { playerId: string; yearsOfService: number | null }[] }
        ).players.map((record) => [record.playerId, record.yearsOfService])
      ),
      rosteredPlayerIds: new Set(start.release.records.map((record) => record.playerId)),
    });
    expect(start.freeAgents).toEqual(rebuilt);
    expect(start.freeAgents).toHaveLength(197);
    // Years of service comes from the years-of-service file (one rule for
    // every player); unresolved players stay null for review.
    expect(
      start.freeAgents.filter((agent) => agent.bio.yearsOfService !== null)
    ).toHaveLength(194);
    const byId = new Map(start.freeAgents.map((agent) => [agent.playerId, agent]));
    expect(byId.get('chris_paul')?.bio.yearsOfService).toBe(21);
    expect(byId.get('aaron_holiday')?.bio.yearsOfService).toBe(8);
    // Lonzo Ball missed two seasons injured on a roster: they count.
    expect(byId.get('lonzo_ball')?.bio.yearsOfService).toBe(9);
    // Found once his NBA ID was corrected: 3 seasons, both sources agree.
    expect(byId.get('jared_rhoden')?.bio.yearsOfService).toBe(3);
    // Two-way seasons count: a two-way rookie whose games cover every season
    // he could have been on a roster has that many.
    expect(byId.get('alex_antetokounmpo')?.bio.yearsOfService).toBe(1);
    // A 2025-26 two-way contract without a game can't show a list day: blank.
    expect(byId.get('tamar_bates')?.bio.yearsOfService).toBeNull();
  });

  it('carries every rostered years-of-service value from the years-of-service file', () => {
    const file = JSON.parse(
      readFileSync(
        join(__dirname, '../../../scripts/architect/data/nba-years-of-service-2026-11-14.json'),
        'utf8'
      )
    ) as { players: { playerId: string; yearsOfService: number | null }[] };
    const expected = new Map(file.players.map((p) => [p.playerId, p.yearsOfService]));
    const teams = (
      JSON.parse(text) as { financial: { teams: Record<string, { activeContracts: Row[] }> } }
    ).financial.teams;
    const rostered = Object.values(teams).flatMap((team) => team.activeContracts);
    expect(rostered.length).toBeGreaterThan(500);
    for (const contract of rostered) {
      const id = String(contract.player_id);
      expect(expected.has(id), id).toBe(true);
      expect(contract.yearsOfService, id).toBe(expected.get(id));
    }
    // Every rostered player has a value: a 2026 draftee 0, an undrafted rookie
    // signed after last season 0, and Gary Trent Jr. 8 (games in all 8 seasons
    // since 2018; the salary site's 7 was short).
    expect(rostered.every((c) => typeof c.yearsOfService === 'number')).toBe(true);
    const byId = new Map(rostered.map((c) => [String(c.player_id), c.yearsOfService]));
    expect(byId.get('aj_dybantsa')).toBe(0);
    expect(byId.get('tre_donaldson')).toBe(0);
    expect(byId.get('gary_trent_jr')).toBe(8);
  });

  it('is stored in a new Sandbox, apart from every roster', async () => {
    const store = await openReal();
    const pool = await store.list('freeAgents');
    expect(pool).toHaveLength(start.freeAgents.length);
    expect(await store.get('freeAgents/aaron_holiday')).toMatchObject({
      displayName: 'Aaron Holiday',
      lastTeam: 'HOU',
      bio: { draftYear: '2018', yearsOfService: 8 },
    });
    const rostered = new Set<string>();
    for (const team of await store.list('teams'))
      for (const player of ((await getTeam(store.scopeId, team.id)).players as Row[]))
        rostered.add(String(player.id));
    expect(pool.filter((agent) => rostered.has(agent.id))).toEqual([]);
  });
});

describe('Sandbox on the real starting data', { timeout: 120_000 }, () => {
  it('starts like a current World with complete salary books', async () => {
    const store = await openReal();
    const metadata = await getWorldMetadata(store.scopeId);
    expect(metadata).toMatchObject({
      asOfDate: '2026-11-14',
      currentSeason: '2026-27',
      createdBy: 'sandbox-local',
    });
    const teams = (await store.list('teams')).map((doc) => doc.id);
    expect(teams).toHaveLength(30);
    // Every team's Apron Team Salary is fully evidenced (was "needs input").
    const state = (await loadStateForMutation(store.scopeId, 'executeTrade', {
      asOfDate: '2026-11-14',
      teams: teams.map((teamCode) => ({ teamCode, sends: [] })),
      tradeCtx: { source: 'tradeMachine', asOfDate: '2026-11-14', yearKey: '2026-27' },
    } as never)) as { teams: { teamCode: string; team: Row }[] };
    for (const { teamCode, team } of state.teams) {
      expect(typeof team.apronTeamSalary, teamCode).toBe('number');
    }
    // Every team starts inside the Regular Season list bounds, so the
    // roster rules never block a trade that does not change its count.
    for (const teamCode of teams) {
      const players = (await getTeam(store.scopeId, teamCode)).players as Row[];
      const twoWay = players.filter((player) => isTwoWayTradePlayer(player)).length;
      const standard = players.length - twoWay;
      expect(standard, teamCode).toBeGreaterThanOrEqual(14);
      expect(standard, teamCode).toBeLessThanOrEqual(15);
      expect(twoWay, teamCode).toBeLessThanOrEqual(3);
    }
  });

  it('applies a player trade and a pick trade, saved on this browser', async () => {
    const store = await openReal();
    const date = '2026-11-14';
    const tradeCtx = {
      worldId: store.scopeId,
      seasonId: '2026-27',
      source: 'tradeMachine',
      asOfDate: date,
      yearKey: '2026-27',
    };
    const send = async (code: string, id: string, to: string) => {
      const team = await getTeam(store.scopeId, code);
      const player = (team.players as Row[]).find((p) => p.id === id);
      return {
        teamCode: code,
        sends: [{ ...player, playerId: id, tradeTo: to }],
        entitlementsOut: [],
        salaryMatchingElection: createEmptyTradeSalaryMatchingElection('EXPANDED_TPE'),
      };
    };
    const playerTrade = await applyWorldMutation({
      userId: 'anonymous-visitor',
      worldId: store.scopeId,
      seasonId: '2026-27',
      mutationType: 'executeTrade',
      payload: {
        asOfDate: date,
        teams: [
          await send('LAL', 'jarred_vanderbilt', 'BOS'),
          await send('BOS', 'sam_hauser', 'LAL'),
        ],
        tradeCtx,
      },
    });
    expect(playerTrade.error ?? null).toBeNull();
    expect(((await getTeam(store.scopeId, 'BOS')).players as Row[]).map((p) => p.id)).toContain(
      'jarred_vanderbilt'
    );

    const records = (start.simulationDraft.baseline as { records: { entitlement: Row }[] })
      .records;
    const firsts = (team: string, to: string) =>
      records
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
    const chiFirst = firsts('CHI', 'TOR');
    const torFirst = firsts('TOR', 'CHI');
    expect(chiFirst).toHaveLength(1);
    const pickTrade = await applyWorldMutation({
      userId: 'anonymous-visitor',
      worldId: store.scopeId,
      seasonId: '2026-27',
      mutationType: 'executeTrade',
      operationId: 'sandbox_pick_trade_1',
      payload: {
        asOfDate: date,
        tradeCtx,
        teams: [
          { teamCode: 'CHI', sends: [], picksOut: [], entitlementsOut: chiFirst },
          { teamCode: 'TOR', sends: [], picksOut: [], entitlementsOut: torFirst },
        ],
      },
    });
    expect(pickTrade.error ?? null).toBeNull();
    const tor = await getTeam(store.scopeId, 'TOR');
    expect(tor.entitlementIds).toContain(chiFirst[0].entitlementId);
    expect(store.version.revision).toBe(2);
  });

  it('refuses a trade that overfills a roster, then routes a three-team trade', async () => {
    const store = await openReal();
    const date = '2026-11-14';
    const tradeCtx = {
      worldId: store.scopeId,
      seasonId: '2026-27',
      source: 'tradeMachine',
      asOfDate: date,
      yearKey: '2026-27',
    };
    const side = async (
      code: string,
      moves: [string, string][],
      path: 'EXPANDED_TPE' | 'STANDARD_TPE' = 'EXPANDED_TPE'
    ) => {
      const team = await getTeam(store.scopeId, code);
      return {
        teamCode: code,
        sends: moves.map(([id, to]) => ({
          ...(team.players as Row[]).find((p) => p.id === id),
          playerId: id,
          tradeTo: to,
        })),
        entitlementsOut: [],
        salaryMatchingElection: createEmptyTradeSalaryMatchingElection(path),
      };
    };
    const trade = (operationId: string, teams: unknown[]) =>
      applyWorldMutation({
        userId: 'anonymous-visitor',
        worldId: store.scopeId,
        seasonId: '2026-27',
        mutationType: 'executeTrade',
        operationId,
        payload: { asOfDate: date, teams, tradeCtx },
      });

    const ids = async (code: string) =>
      ((await getTeam(store.scopeId, code)).players as Row[]).map((p) => p.id);
    // LAL has 15 Standard players; receiving two for one would leave it 16.
    const before = await ids('LAL');
    const overfilled = await trade('sandbox_overfilled_1', [
      await side('LAL', [['jarred_vanderbilt', 'BOS']]),
      await side('BOS', [['sam_hauser', 'LAL']]),
      // DAL only sends salary out.
      await side('DAL', [['marcus_sasser', 'LAL']], 'STANDARD_TPE'),
    ]);
    expect(overfilled.success).toBe(false);
    expect(JSON.stringify(overfilled)).toMatch(/16 standard contracts \(max 15\)/);
    expect(await ids('LAL')).toEqual(before);
    expect(store.version.revision).toBe(0);

    const threeTeam = await trade('sandbox_three_team_1', [
      await side('LAL', [['jarred_vanderbilt', 'BOS']]),
      await side('BOS', [['sam_hauser', 'DAL']]),
      await side('DAL', [['max_christie', 'LAL']]),
    ]);
    expect(threeTeam.error ?? null).toBeNull();
    expect(await ids('BOS')).toContain('jarred_vanderbilt');
    expect(await ids('DAL')).toContain('sam_hauser');
    expect(await ids('LAL')).toContain('max_christie');
    expect(store.version.revision).toBe(1);
  });

  it('replaces an untouched Sandbox on older data, and keeps one with moves', async () => {
    const storage = createMemorySandboxStorage();
    const old = await openSandbox({
      storage,
      currentSourceVersion: 'older-start-v1',
      now: NOW,
      buildBaseline: async (_version, scopeId) => ({ '': { worldId: scopeId } }),
    });
    registerActiveSandbox(null);
    const replaced = await openBrowserSandbox({ storage, loadStart: async () => start, now: NOW });
    expect(replaced.version.sourceVersion).toBe(SANDBOX_START_PIN.startId);
    expect(replaced.scopeId).not.toBe(old.scopeId);

    const kept = createMemorySandboxStorage();
    const withMoves = await openSandbox({
      storage: kept,
      currentSourceVersion: 'older-start-v1',
      now: NOW,
      buildBaseline: async (_version, scopeId) => ({ '': { worldId: scopeId } }),
    });
    await withMoves.runTransaction(async (tx) => {
      tx.update('', { lastModifiedTeams: ['LAL'] });
    });
    registerActiveSandbox(null);
    const reopened = await openBrowserSandbox({ storage: kept, loadStart: async () => start, now: NOW });
    expect(reopened.version.sourceVersion).toBe('older-start-v1');
  });

  it('keeps a move another tab saved while the upgrade was being decided', async () => {
    const real = createMemorySandboxStorage();
    const old = await openSandbox({
      storage: real,
      currentSourceVersion: 'older-start-v1',
      now: NOW,
      buildBaseline: async (_version, scopeId) => ({ '': { worldId: scopeId } }),
    });
    const untouched = await real.readCheckpoint();
    // Another tab saves its first move after this tab saw revision 0.
    await old.runTransaction(async (tx) => {
      tx.update('', { lastModifiedTeams: ['LAL'] });
    });
    registerActiveSandbox(null);
    let firstRead = true;
    const racing = {
      ...real,
      readCheckpoint: async () => {
        if (firstRead) {
          firstRead = false;
          return untouched;
        }
        return real.readCheckpoint();
      },
    };
    const reopened = await openBrowserSandbox({ storage: racing, loadStart: async () => start, now: NOW });
    expect(reopened.version).toMatchObject({ sourceVersion: 'older-start-v1', revision: 1 });
    expect(await reopened.get('')).toMatchObject({ lastModifiedTeams: ['LAL'] });
  });
});

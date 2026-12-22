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
import { prepareGovernedDraftWorldPreview } from '@/features/architect/utils/governedDraftWorld.preview';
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
  '../../../public/architect/sandbox-starts/scoutzero-start-2026-11-14-v3.json'
);
const NOW = () => '2026-11-30T00:00:00.000Z';
let text: string;
let start: SandboxStart;

beforeAll(async () => {
  text = readFileSync(FILE, 'utf8');
  start = await parseSandboxStart(text);
});
afterEach(() => registerActiveSandbox(null));

const openReal = (storage = createMemorySandboxStorage()) =>
  openBrowserSandbox({
    storage,
    loadStart: async () => start,
    now: NOW,
  });

type Row = Record<string, unknown>;
/** The site's server names this start as current. */
const served = async () => ({ ...SANDBOX_START_PIN, bundled: false });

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
    // The bundled start predates the two-way rule (owner, 2026-12-05): the
    // file only fills its blanks, never changes a value it has. Published
    // snapshots are built from the file itself.
    const withoutYears = (agents: typeof rebuilt) =>
      agents.map((agent) => ({ ...agent, bio: { ...agent.bio, yearsOfService: null } }));
    expect(withoutYears(start.freeAgents)).toEqual(withoutYears(rebuilt));
    start.freeAgents.forEach((agent, index) => {
      if (agent.bio.yearsOfService !== null)
        expect(rebuilt[index].bio.yearsOfService, agent.playerId).toBe(agent.bio.yearsOfService);
    });
    expect(start.freeAgents).toHaveLength(197);
    // Years of service comes from the years-of-service file (one rule for
    // every player); unresolved players stay null for review.
    expect(
      start.freeAgents.filter((agent) => agent.bio.yearsOfService !== null)
    ).toHaveLength(167);
    const byId = new Map(start.freeAgents.map((agent) => [agent.playerId, agent]));
    expect(byId.get('chris_paul')?.bio.yearsOfService).toBe(21);
    expect(byId.get('aaron_holiday')?.bio.yearsOfService).toBe(8);
    // Lonzo Ball missed two seasons injured on a roster: they count.
    expect(byId.get('lonzo_ball')?.bio.yearsOfService).toBe(9);
    // A two-way-era rookie with no salary-site count waits for a rules call.
    expect(byId.get('alex_antetokounmpo')?.bio.yearsOfService).toBeNull();
  });

  it('takes a refresh-added player from his profile and keeps the team he left', async () => {
    const june5Release = JSON.parse(
      readFileSync(
        join(__dirname, '../../../server/assets/contract-source-releases/salaryswish-retained-2026-06-05-v1.json'),
        'utf8'
      )
    );
    const agents = await buildSandboxFreeAgents({
      june5Release,
      players: [
        // Has a June 5 record; the refresh names the team that waived him.
        { playerId: 'mason_plumlee', displayName: 'Mason Plumlee', lastTeam: 'SAC' },
        // Signed after June 5 and waived since: no June 5 record, so his profile.
        {
          playerId: 'late_signing',
          displayName: 'Late Signing',
          lastTeam: 'UTA',
          profile: { teamCode: 'UTA', bio: { position: 'G', height: '6-3', draftYear: '2025', draftRound: 2 } },
          // Not in the years-of-service file: his verified value travels with him.
          yearsOfService: 1,
        },
      ],
      yearsOfService: new Map(),
      rosteredPlayerIds: new Set(),
    });
    expect(agents.map((agent) => [agent.playerId, agent.lastTeam])).toEqual([
      ['late_signing', 'UTA'],
      ['mason_plumlee', 'SAC'],
    ]);
    expect(agents[0].bio).toMatchObject({ position: 'G', height: '6-3', draftYear: '2025', draftRound: 2, yearsOfService: 1 });
    await expect(
      buildSandboxFreeAgents({ june5Release, players: [{ playerId: 'nobody', displayName: 'Nobody' }], yearsOfService: new Map(), rosteredPlayerIds: new Set() })
    ).rejects.toThrow(/no June 5 record or profile/);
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
    const storage = createMemorySandboxStorage();
    const store = await openReal(storage);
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
    const proposal = {
      asOfDate: date,
      tradeCtx,
      teams: [
        { teamCode: 'CHI', sends: [], picksOut: [], entitlementsOut: chiFirst },
        { teamCode: 'TOR', sends: [], picksOut: [], entitlementsOut: torFirst },
      ],
    };
    // Validate is the browser's gate to Apply. No user or Firestore World
    // exists for this Sandbox, and a preview must not commit the picks.
    const preview = await prepareGovernedDraftWorldPreview(proposal, '2026-27');
    expect(preview?.softwareFixture).toBe(false);
    expect(preview?.preparation.validatedContext.legal).toBe(true);
    expect(store.version.revision).toBe(1);
    const pickTrade = await applyWorldMutation({
      userId: 'anonymous-visitor',
      worldId: store.scopeId,
      seasonId: '2026-27',
      mutationType: 'executeTrade',
      operationId: 'sandbox_pick_trade_1',
      payload: proposal,
    });
    expect(pickTrade.error ?? null).toBeNull();
    const tor = await getTeam(store.scopeId, 'TOR');
    expect(tor.entitlementIds).toContain(chiFirst[0].entitlementId);
    expect(store.version.revision).toBe(2);
    // A reset in a second tab leaves this tab registered with the old scope.
    const current = (await storage.readCheckpoint())!;
    expect(await storage.writeCheckpoint(
      { ...current, generation: current.generation + 1, revision: 0, changes: {} },
      store.version
    )).toBe(true);
    await expect(prepareGovernedDraftWorldPreview(proposal, '2026-27'))
      .rejects.toThrow(/reset in another tab/);
    registerActiveSandbox(null);
    await expect(prepareGovernedDraftWorldPreview(proposal, '2026-27'))
      .rejects.toThrow(/no longer active/);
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
    const replaced = await openBrowserSandbox({
      storage,
      loadStart: async () => start,
      currentPin: served,
      now: NOW,
    });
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
    const reopened = await openBrowserSandbox({
      storage: kept,
      loadStart: async () => start,
      currentPin: served,
      now: NOW,
    });
    expect(reopened.version.sourceVersion).toBe('older-start-v1');
  });

  it('never replaces a Sandbox while only the bundled start is available', async () => {
    // Server unreachable or no snapshot yet: an untouched Sandbox on another
    // (possibly newer) start stays as it is.
    const storage = createMemorySandboxStorage();
    const other = await openSandbox({
      storage,
      currentSourceVersion: 'scoutzero-start-2026-12-01-abcdef12',
      now: NOW,
      buildBaseline: async (_version, scopeId) => ({ '': { worldId: scopeId } }),
    });
    registerActiveSandbox(null);
    const reopened = await openBrowserSandbox({
      storage,
      loadStart: async () => start,
      currentPin: async () => SANDBOX_START_PIN,
      now: NOW,
    });
    expect(reopened.scopeId).toBe(other.scopeId);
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
    const reopened = await openBrowserSandbox({
      storage: racing,
      loadStart: async () => start,
      currentPin: served,
      now: NOW,
    });
    expect(reopened.version).toMatchObject({ sourceVersion: 'older-start-v1', revision: 1 });
    expect(await reopened.get('')).toMatchObject({ lastModifiedTeams: ['LAL'] });
  });
});

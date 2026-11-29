/**
 * A Sandbox trade runs the saved-World trade pipeline end to end: the same
 * governed salary basis, rules and computation, then one atomic commit of
 * every affected record to this browser's Sandbox. Nothing reaches Firestore.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { applyWorldMutation } from '@/features/architect/utils/mutationPipeline';
import { loadStateForMutation } from '@/features/architect/utils/mutationPipeline.read.stateLoader';
import { getTeam } from '@/features/architect/utils/teamLoader';
import { getWorldMetadata } from '@/features/architect/utils/worldManager.core';
import {
  createMemorySandboxStorage,
  openSandbox,
} from '@/features/architect/workspace/sandboxStore';
import { registerActiveSandbox } from '@/features/architect/workspace/workspaceRegistry';
import { createEmptyTradeSalaryMatchingElection } from '@/schemas/tradeSalaryMatchingPath';
import { SANDBOX_NOW, sandboxFromJune5 } from './sandboxFixture';

afterEach(() => registerActiveSandbox(null));

const DATE = '2026-06-05';
const VANDERBILT = { id: 'jarred_vanderbilt', team: 'LAL', salary: 11_571_429 };
const HAUSER = { id: 'sam_hauser', team: 'BOS', salary: 10_044_644 };

type Row = Record<string, unknown>;

async function tradePayload(scopeId: string) {
  const tradeCtx = {
    worldId: scopeId,
    seasonId: '2025-26',
    source: 'tradeMachine',
    asOfDate: DATE,
    yearKey: '2025-26',
  };
  const sides = [
    { from: VANDERBILT, to: HAUSER.team },
    { from: HAUSER, to: VANDERBILT.team },
  ];
  const draft = {
    asOfDate: DATE,
    teams: await Promise.all(
      sides.map(async ({ from, to }) => {
        const team = await getTeam(scopeId, from.team);
        const player = (team.players as Row[]).find((p) => p.id === from.id);
        return {
          teamCode: from.team,
          sends: [{ ...player, playerId: from.id, tradeTo: to }],
          entitlementsOut: [],
        };
      })
    ),
    tradeCtx,
  };
  // The apron salary the Trade Machine shows comes from this same loader.
  const state = (await loadStateForMutation(
    scopeId,
    'executeTrade',
    draft as never
  )) as { teams: { teamCode: string; team: Row }[] };
  const apron = (code: string) =>
    Number(state.teams.find((entry) => entry.teamCode === code)!.team.apronTeamSalary);
  // Expanded TPE (CBA2-A02.7): Boston takes back more Salary than it sends.
  const election = (out: typeof VANDERBILT, incoming: typeof VANDERBILT) => ({
    ...createEmptyTradeSalaryMatchingElection('EXPANDED_TPE'),
    postAssignmentApronTeamSalary:
      apron(out.team) - out.salary + incoming.salary,
    tradedPlayerPreTradeSalaries: { [out.id]: out.salary },
  });
  draft.teams[0] = {
    ...draft.teams[0],
    salaryMatchingElection: election(VANDERBILT, HAUSER),
  } as (typeof draft.teams)[number];
  draft.teams[1] = {
    ...draft.teams[1],
    salaryMatchingElection: election(HAUSER, VANDERBILT),
  } as (typeof draft.teams)[number];
  return { payload: draft, apronBefore: { LAL: apron('LAL'), BOS: apron('BOS') } };
}

const rosterIds = async (scopeId: string, code: string) =>
  ((await getTeam(scopeId, code)).players as Row[]).map((p) => String(p.id));

describe('Sandbox trade through the saved-World pipeline', { timeout: 60_000 }, () => {
  it('commits a two-team player trade to every affected team and survives reopening', async () => {
    const { store, storage } = await sandboxFromJune5();
    const { payload } = await tradePayload(store.scopeId);
    const revisionBefore = store.version.revision;

    const result = await applyWorldMutation({
      userId: 'local',
      worldId: store.scopeId,
      seasonId: '2025-26',
      mutationType: 'executeTrade',
      payload,
    });
    expect(result.error ?? null, JSON.stringify(result.violations)).toBeNull();
    expect(result.success).toBe(true);
    expect(result.persistedToWorld).toBe(true);

    const lal = await rosterIds(store.scopeId, 'LAL');
    const bos = await rosterIds(store.scopeId, 'BOS');
    expect(lal).toContain(HAUSER.id);
    expect(lal).not.toContain(VANDERBILT.id);
    expect(bos).toContain(VANDERBILT.id);
    expect(bos).not.toContain(HAUSER.id);
    // One commit carries the trade and the world's activity counters.
    expect(store.version.revision).toBe(revisionBefore + 1);

    const metadata = await getWorldMetadata(store.scopeId);
    expect(metadata.asOfDate).toBe(DATE);
    expect(metadata.stats?.totalTrades).toBe(1);

    // A reload reopens the same Sandbox from this browser's storage.
    registerActiveSandbox(null);
    const reopened = await openSandbox({
      storage,
      currentSourceVersion: store.version.sourceVersion,
      now: SANDBOX_NOW,
      newInstanceId: () => 'should-not-be-used',
      buildBaseline: async () => {
        throw new Error('An existing Sandbox must not rebuild its baseline.');
      },
    });
    registerActiveSandbox(reopened);
    expect(reopened.scopeId).toBe(store.scopeId);
    expect(await rosterIds(reopened.scopeId, 'LAL')).toContain(HAUSER.id);
    expect(await rosterIds(reopened.scopeId, 'BOS')).toContain(VANDERBILT.id);
  });

  it('refuses an illegal trade and changes nothing', async () => {
    const { store } = await sandboxFromJune5();
    const { payload } = await tradePayload(store.scopeId);
    // Overstate Hauser's salary: the saved Contract ledger disagrees.
    payload.teams[1] = {
      ...payload.teams[1],
      salaryMatchingElection: {
        ...createEmptyTradeSalaryMatchingElection('STANDARD_TPE'),
        postAssignmentApronTeamSalary: 1,
        tradedPlayerPreTradeSalaries: { [HAUSER.id]: HAUSER.salary + 1 },
      },
    } as (typeof payload.teams)[number];
    const revisionBefore = store.version.revision;

    const result = await applyWorldMutation({
      userId: 'local',
      worldId: store.scopeId,
      seasonId: '2025-26',
      mutationType: 'executeTrade',
      payload,
    });
    expect(result.success).toBe(false);
    expect(store.version.revision).toBe(revisionBefore);
    expect(await rosterIds(store.scopeId, 'LAL')).toContain(VANDERBILT.id);
    expect(await rosterIds(store.scopeId, 'BOS')).toContain(HAUSER.id);
  });

  it('commits only one of two moves evaluated against the same checkpoint', async () => {
    const { store } = await sandboxFromJune5();
    const { payload } = await tradePayload(store.scopeId);
    const revisionBefore = store.version.revision;
    const apply = () =>
      applyWorldMutation({
        userId: 'local',
        worldId: store.scopeId,
        seasonId: '2025-26',
        mutationType: 'executeTrade',
        payload,
      });

    const results = await Promise.all([apply(), apply()]);
    expect(results.filter((result) => result.success)).toHaveLength(1);
    const refused = results.find((result) => !result.success)!;
    expect(refused.error).toMatch(/changed after the move was checked/);
    expect(store.version.revision).toBe(revisionBefore + 1);
    const events = await store.list('events');
    expect(events).toHaveLength(1);
    expect((await getWorldMetadata(store.scopeId)).stats?.totalTrades).toBe(1);
  });

  it('reports a storage failure only when nothing was saved', async () => {
    const memory = createMemorySandboxStorage();
    let failWrites = false;
    const storage = {
      ...memory,
      writeCheckpoint: async (...args: Parameters<typeof memory.writeCheckpoint>) => {
        if (failWrites) throw new Error('quota exceeded');
        return memory.writeCheckpoint(...args);
      },
    };
    const { store } = await sandboxFromJune5(storage);
    const { payload } = await tradePayload(store.scopeId);
    const revisionBefore = store.version.revision;
    failWrites = true;

    const result = await applyWorldMutation({
      userId: 'local',
      worldId: store.scopeId,
      seasonId: '2025-26',
      mutationType: 'executeTrade',
      payload,
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/not saved on this browser/);
    expect(store.version.revision).toBe(revisionBefore);
    expect(await store.list('events')).toEqual([]);
    expect(await rosterIds(store.scopeId, 'LAL')).toContain(VANDERBILT.id);
  });
});

/**
 * Extensions in the Sandbox: the saved-World extension pipeline runs on the
 * real public starting data and commits to this browser. The repository's
 * bundled start predates extension evidence, so each record here gets the
 * evidence the publisher adds, built by the same code from the same collected
 * files (scripts/architect/data/).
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
import { loadWorldGovernedExtensionEntries } from '@/features/architect/utils/extensions/worldExtensionAuthority';
import {
  buildExtensionEvidence,
  type LeagueSeasonFacts,
} from '@/features/architect/utils/contractSource/extensionEvidence';
import {
  deterministicStateDigest,
  sha256Digest,
} from '@/features/architect/utils/contractSource/deterministicDigest';
import { openBrowserSandbox } from '@/features/architect/workspace/browserSandbox';
import { parseSandboxStart, type SandboxStart } from '@/features/architect/workspace/sandboxStart';
import { createMemorySandboxStorage } from '@/features/architect/workspace/sandboxStore';
import { registerActiveSandbox } from '@/features/architect/workspace/workspaceRegistry';
import { createEmptyTradeSalaryMatchingElection } from '@/schemas/tradeSalaryMatchingPath';

const ROOT = join(__dirname, '../../..');
const json = (path: string) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
const DATE = '2026-11-14';
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose JSON rows from the start file
type Row = Record<string, any>;

let start: SandboxStart;

beforeAll(async () => {
  const value = json('public/architect/sandbox-starts/scoutzero-start-2026-11-14-v3.json');
  const history = json('scripts/architect/data/nba-contract-history-2026-11-14.json');
  const years = json('scripts/architect/data/nba-years-of-service-2026-11-14.json');
  const league: LeagueSeasonFacts = json('scripts/architect/data/league-season-2026-27.json');
  const yos = new Map(years.players.map((p: Row) => [p.playerId, p.yearsOfService]));
  for (const record of value.contracts.records as Row[]) {
    const player = history.players.find((p: Row) => p.playerId === record.playerId);
    if (!player) continue;
    const state = record.resultingState;
    const evidence = buildExtensionEvidence({
      terms: state.terms,
      teamId: record.teamId,
      bio: { draftedBy: null, draftYear: null },
      sourceIdentity: {
        releaseId: state.source.releaseId,
        releaseVersion: state.source.releaseVersion,
        releaseDigest: state.source.releaseDigest,
        sourceProvider: state.source.sourceProvider,
        sourceRecordVersion: state.source.sourceRecordVersion,
        sourceObservationId: state.source.sourceObservationId,
        sourceArtifactSha256: state.source.sourceArtifactSha256,
        sourceContractPath: state.source.sourceContractPath,
      },
      history: { ...player, yearsOfService: yos.get(record.playerId) ?? null },
      historyObservedAt: '2026-12-05T12:00:00-05:00',
      factsThrough: history.throughDate,
      league,
    });
    state.terms.extensionEvidence = evidence.contract;
    state.terms.extensionLeagueEvidence = evidence.league;
    delete state.stateDigest;
    state.stateDigest = deterministicStateDigest(state);
  }
  const text = JSON.stringify(value);
  start = await parseSandboxStart(text, {
    startId: value.startId,
    sha256: await sha256Digest(text),
    url: 'memory',
  } as never);
});
afterEach(() => registerActiveSandbox(null));

const proposal = (contractId: string, first: number) => ({
  proposalVersion: 1,
  contractId,
  route: 'veteran',
  signedAt: '2026-11-14T12:00:00-05:00',
  conditionalHigherMaxPercentage: null,
  agreedDesignatedVeteranPercentage: null,
  salariesByYear: Array.from({ length: 4 }, (_, i) => ({
    season: `${2027 + i}-${String(28 + i).padStart(2, '0')}`,
    salaryExcludingIncentive: first + Math.floor(first * 0.05) * i,
    regularSalary: first + Math.floor(first * 0.05) * i,
    bonuses: [],
    guaranteed: true,
    option: null,
  })),
});

describe('extensions in the Sandbox', { timeout: 300_000 }, () => {
  it('extends, refuses, survives reload and chains with a trade', async () => {
    const storage = createMemorySandboxStorage();
    const open = () =>
      openBrowserSandbox({
        storage,
        sourceVersion: start.startId,
        loadStart: async () => start,
        now: () => '2026-11-30T00:00:00.000Z',
      });
    let store = await open();
    // As the extension tool reads them: the saved contract history included.
    const entry = async (team: string, playerId: string) =>
      (
        await loadWorldGovernedExtensionEntries({
          worldId: store.scopeId,
          teamId: team,
          worldAsOfDate: DATE,
          overlays: ((await getTeam(store.scopeId, team)) as Row).contractEventLedgers ?? [],
        })
      ).find((e) => e.playerId === playerId)!;
    const extend = (team: string, playerId: string, contractId: string, first: number, op: string) =>
      applyWorldMutation({
        userId: 'anonymous-visitor',
        worldId: store.scopeId,
        seasonId: '2026-27',
        mutationType: 'extendPlayer',
        operationId: op,
        payload: { teamCode: team, playerId, contractId, asOfDate: DATE, extensionProposal: proposal(contractId, first) },
      } as never);
    const future = async (team: string, playerId: string) =>
      (((await getTeam(store.scopeId, team)).players as Row[]).find((p) => p.id === playerId)
        ?.futureContract?.salariesByYear ?? []).map((row: Row) => row.salary);

    // Lu Dort, final season 2026-27 at $17,722,222.
    const dort = await entry('ATL', 'luguentz_dort');
    expect(dort.availability).toMatchObject({ status: 'ready', allowedRoutes: ['veteran'] });
    // Refused: 150% of the final salary, with nothing saved.
    const tooRich = await extend('ATL', 'luguentz_dort', dort.contractId, 26_583_333, 'ext_dort_rich');
    expect(tooRich.success).toBe(false);
    expect(tooRich.error).toMatch(/140% of the final original salary/);
    expect(store.version.revision).toBe(0);
    // A 5% raise is allowed.
    const ok = await extend('ATL', 'luguentz_dort', dort.contractId, 18_608_333, 'ext_dort');
    expect(ok.error ?? null).toBeNull();
    expect(await future('ATL', 'luguentz_dort')).toEqual([18_608_333, 19_538_749, 20_469_165, 21_399_581]);

    // Tyler Herro, on a rookie-scale extension: extended on the Veteran route.
    const herro = await entry('MIL', 'tyler_herro');
    expect(herro.availability).toMatchObject({ status: 'ready', allowedRoutes: ['veteran'] });
    expect((await extend('MIL', 'tyler_herro', herro.contractId, 34_000_000, 'ext_herro')).error ?? null).toBeNull();

    // Reload: both extensions are saved on this browser.
    const revision = store.version.revision;
    store = await open();
    expect(store.version.revision).toBe(revision);
    expect(await future('ATL', 'luguentz_dort')).toHaveLength(4);
    expect(await future('MIL', 'tyler_herro')).toHaveLength(4);

    // Chained trades. Herro's new term (five Seasons with this one) bars
    // trading him for six months (CBA2-A10.7), the real reason, not a
    // Rookie Scale poison-pill question.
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
    const barred = await trade(['ATL', 'corey_kispert'], ['MIL', 'tyler_herro'], 'trade_herro');
    expect(barred.success).toBe(false);
    const why = JSON.stringify(barred);
    expect(why).toMatch(/six calendar months, through 2027-05-14/);
    expect(why).not.toMatch(/poison-pill/);
    // Another trade between the same teams goes through, and the extensions stay.
    const legal = await trade(['ATL', 'corey_kispert'], ['MIL', 'caris_levert'], 'trade_kispert');
    expect(legal.error ?? null).toBeNull();
    store = await open();
    expect(((await getTeam(store.scopeId, 'MIL')).players as Row[]).map((p) => p.id)).toContain('corey_kispert');
    expect(await future('ATL', 'luguentz_dort')).toHaveLength(4);
    expect(await future('MIL', 'tyler_herro')).toHaveLength(4);
  });
});

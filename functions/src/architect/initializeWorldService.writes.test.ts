/**
 * Pins exactly what fresh world initialization writes, so refactors of the
 * initializer (sharing its starting-document construction with Sandbox) can
 * prove they change nothing. A tiny in-memory Firestore records every write.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FieldValue } from 'firebase-admin/firestore';
import { describe, expect, it, vi } from 'vitest';

// The deployed build copies the bundled June 5 release into lib/assets; read
// the same checked-in bytes from public/ instead.
vi.mock('./trustedContractBaseline', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('./trustedContractBaseline')>();
  const registry = new actual.TrustedContractReleaseRegistry({
    releases: actual.RETAINED_TRUSTED_CONTRACT_RELEASES,
    defaultRelease: actual.DEFAULT_TRUSTED_CONTRACT_RELEASE,
    readArtifact: (descriptor) =>
      readFileSync(
        join(
          __dirname,
          '../../../server/assets/contract-source-releases',
          descriptor.filename
        )
      ),
  });
  return {
    ...actual,
    loadTrustedContractRelease: (
      pin?: Parameters<typeof actual.loadTrustedContractRelease>[0]
    ) => (pin ? registry.load(pin) : registry.loadDefault()),
  };
});
import { initializeArchitectWorldService } from './initializeWorldService';
import {
  canonicalStringify,
  DEFAULT_TRUSTED_CONTRACT_RELEASE,
  loadTrustedContractRelease,
} from './trustedContractBaseline';
import { planFreshWorld, STARTING_WORLD_ID } from './startingWorldDocuments';

type Write = { op: string; path: string; data: unknown };

const SERVER_TIMESTAMP = '__serverTimestamp__';

function normalize(value: unknown): unknown {
  if (value instanceof FieldValue) return SERVER_TIMESTAMP;
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        normalize(v),
      ])
    );
  }
  return value;
}

function fakeDb() {
  const writes: Write[] = [];
  const existing = new Set<string>();
  const ref = (path: string): unknown => ({
    path,
    id: path.split('/').at(-1),
    collection: (name: string) => ({
      doc: (id: string) => ref(`${path}/${name}/${id}`),
    }),
    get: async () => ({ exists: existing.has(path), data: () => undefined }),
  });
  const batch = () => {
    const pending: Write[] = [];
    const add = (op: string) => (target: { path: string }, data: unknown) => {
      pending.push({ op, path: target.path, data: normalize(data) });
    };
    return {
      set: add('set'),
      create: add('create'),
      update: add('update'),
      commit: async () => {
        writes.push(...pending, { op: 'commit', path: '', data: null });
      },
    };
  };
  const db = {
    collection: (name: string) => ({
      doc: (id: string) => ref(`${name}/${id}`),
    }),
    batch,
  };
  return { db: db as never, writes };
}

const TEAM_CODES = [
  'ATL',
  'BKN',
  'BOS',
  'CHA',
  'CHI',
  'CLE',
  'DAL',
  'DEN',
  'DET',
  'GSW',
  'HOU',
  'IND',
  'LAC',
  'LAL',
  'MEM',
  'MIA',
  'MIL',
  'MIN',
  'NOP',
  'NYK',
  'OKC',
  'ORL',
  'PHI',
  'PHX',
  'POR',
  'SAC',
  'SAS',
  'TOR',
  'UTA',
  'WAS',
];
const JUNE_5 = '2026-06-05T12:19:56.526Z';

function request(worldId = 'world-plan-test') {
  return {
    auth: { uid: 'user-1' },
    data: { worldId, worldName: 'Plan Test', userId: 'user-1' },
  };
}

function digest(writes: Write[]): string {
  return createHash('sha256').update(canonicalStringify(writes)).digest('hex');
}

/** A complete synthetic SIMULATION pair on the bundled June 5 contract release. */
function simulationInputs() {
  const teams = Object.fromEntries(
    TEAM_CODES.map((code) => [
      code,
      {
        teamCode: code,
        players: [{ id: `${code}-p1` }],
        totals: { yearKey: 2026 },
      },
    ])
  );
  const initialTeams = Object.fromEntries(
    TEAM_CODES.map((code) => [code, { entitlementIds: [`${code}_2027_1st`] }])
  );
  const retainedEntitlements = Object.fromEntries(
    TEAM_CODES.map((code) => [
      `${code}_2027_1st`,
      { holderTeam: code, originalTeam: code, seasonYear: 2027, round: 1 },
    ])
  );
  return {
    loadFinancial: async () => ({
      classification: 'SIMULATION' as const,
      asOf: JUNE_5,
      seasonId: '2025-26',
      teams,
    }),
    loadDraft: async () => ({
      baseline: {
        version: 1 as const,
        releaseId: 'synthetic-draft',
        classification: 'simulation' as const,
        assumptions: [{ id: 'a1', statement: 'Synthetic.' }],
        asOf: JUNE_5,
        seasonId: '2025-26',
        identities: Object.keys(retainedEntitlements),
        retainedEntitlements,
        initialTeams,
      },
      metadata: {
        version: 1,
        releaseId: 'synthetic-draft',
        sha256: 'b'.repeat(64),
        classification: 'simulation',
        asOf: JUNE_5,
        seasonId: '2025-26',
        assumptions: [{ id: 'a1', statement: 'Synthetic.' }],
      },
    }),
    loadFixtureDraft: () => null,
    financialSha256: 'c'.repeat(64),
  };
}

describe('fresh world initialization writes', () => {
  it('writes a stable set of documents with no starting packages', async () => {
    const { db, writes } = fakeDb();
    await initializeArchitectWorldService(db, request(), {
      loadFinancial: async () => null,
      loadDraft: async () => null,
      loadFixtureDraft: () => null,
    });
    expect(writes.filter((w) => w.op === 'commit')).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      op: 'create',
      path: 'architect_worlds/world-plan-test',
    });
    expect(digest(writes)).toMatchInlineSnapshot(
      `"5b4263e41a9911f5feabcedd748661ca72ea653cb4770e7ccf5620bd54f2905d"`
    );
  });

  it('writes a stable set of documents with SIMULATION packages', async () => {
    const { db, writes } = fakeDb();
    await initializeArchitectWorldService(db, request(), simulationInputs());
    const staged = writes.filter((w) => w.path.includes('/teams/'));
    expect(staged).toHaveLength(30);
    expect(staged[0].data).toMatchObject({
      entitlementIds: ['ATL_2027_1st'],
    });
    expect(digest(writes)).toMatchInlineSnapshot(
      `"4749c46d9bd11520a71c9d7eb0bfca8c2541e5d484682766115c32f967aa6b3d"`
    );
  });

  it('retains the server-selected public start on a fresh simulation World', async () => {
    const { db, writes } = fakeDb();
    const publicStart = {
      snapshotId: '2026-06-05-1234abcd',
      startId: 'scoutzero-start-2026-06-05-1234abcd',
      startSha256: 'sha256:' + 'e'.repeat(64),
    };
    await initializeArchitectWorldService(db, request(), { ...simulationInputs(), publicStart });
    const root = writes.find((write) => write.path === 'architect_worlds/world-plan-test');
    expect(root?.data).toMatchObject({
      simulationFinancialBaseline: {
        asOf: JUNE_5, sha256: 'c'.repeat(64), publicStart,
      },
    });
  });

  it('matches the pure starting-world plan that Sandbox builds from the same inputs', async () => {
    const inputs = simulationInputs();
    const simulation = await inputs.loadFinancial();
    const ledger = {
      worldId: STARTING_WORLD_ID,
      teamId: 'TOR',
      events: [{ worldId: STARTING_WORLD_ID, playerId: 'TOR-fa' }],
    };
    Object.assign(simulation.teams.TOR, { rightsLedger: ledger });
    const { db, writes } = fakeDb();
    await initializeArchitectWorldService(db, request(), {
      ...inputs,
      loadFinancial: async () => simulation,
    });
    const toronto = writes.find((write) => write.path.endsWith('/teams/TOR'));
    expect(toronto?.data).toMatchObject({
      rightsLedger: {
        worldId: 'world-plan-test',
        events: [{ worldId: 'world-plan-test', playerId: 'TOR-fa' }],
      },
      entitlementIds: ['TOR_2027_1st'],
    });
    expect(ledger.worldId).toBe(STARTING_WORLD_ID);
    expect(ledger.events[0].worldId).toBe(STARTING_WORLD_ID);
    const release = loadTrustedContractRelease(
      DEFAULT_TRUSTED_CONTRACT_RELEASE
    );
    const simulationDraft = await inputs.loadDraft();
    const plan = planFreshWorld({
      worldId: 'world-plan-test',
      worldName: 'Plan Test',
      description: '',
      userId: 'user-1',
      season: '2025-26',
      release,
      simulation,
      fixture: null,
      simulationDraft,
      financialSha256: inputs.financialSha256,
      serverTimestamp: () => SERVER_TIMESTAMP,
    });
    const root = 'architect_worlds/world-plan-test';
    const expected: Write[] = [];
    for (let index = 0; index < plan.staged.length; index += 5) {
      for (const write of plan.staged.slice(index, index + 5))
        expected.push({
          op: 'set',
          path: `${root}/${write.path.join('/')}`,
          data: write.data,
        });
      expected.push({ op: 'commit', path: '', data: null });
    }
    expected.push({ op: 'create', path: root, data: plan.metadata });
    for (const write of plan.atomic)
      expected.push({
        op: 'create',
        path: `${root}/${write.path.join('/')}`,
        data: write.data,
      });
    expected.push({ op: 'commit', path: '', data: null });
    expect(canonicalStringify(normalize(expected))).toBe(
      canonicalStringify(writes)
    );
  });
});

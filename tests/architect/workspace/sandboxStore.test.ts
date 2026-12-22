import { IDBFactory } from 'fake-indexeddb';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createMemorySandboxStorage,
  isSandboxScopeId,
  openSandbox,
  resetSandbox,
  sandboxScopeId,
  type SandboxCheckpointStorage,
} from '@/features/architect/workspace/sandboxStore';
import {
  createIndexedDbSandboxStorage,
  openSandboxDatabase,
} from '@/features/architect/workspace/indexedDbSandboxStorage';
import { baselineFromStartingPlan } from '@/features/architect/workspace/sandboxBaseline';
import {
  WORKSPACE_ROOT,
  WorkspaceStoreError,
  workspaceFieldOps,
  type WorkspaceData,
} from '@/features/architect/workspace/workspaceStore';
import { verifyContractSourceRelease } from '@/features/architect/utils/contractSource/contractSourceRelease';
import { planFreshWorld } from '../../../functions/src/architect/startingWorldDocuments';
import type { TrustedContractRelease } from '../../../functions/src/architect/contractBaselineDocuments';

const NOW = () => '2026-11-29T12:00:00.000Z';

function syntheticBaseline(version: string) {
  return async (_version: string, scopeId: string) => ({
    [WORKSPACE_ROOT]: { worldId: scopeId, sourceVersion: version },
    'teams/LAL': { teamCode: 'LAL', players: ['a'], picks: ['LAL_2027_1st'] },
    'teams/BOS': { teamCode: 'BOS', players: ['b'] },
  });
}

async function open(storage: SandboxCheckpointStorage, version = 'v1') {
  return openSandbox({
    storage,
    currentSourceVersion: version,
    buildBaseline: syntheticBaseline(version),
    now: NOW,
    newInstanceId: () => 'abc123def456',
  });
}

describe('Sandbox identity', () => {
  it('gives each Reset generation its own scope ID', () => {
    expect(sandboxScopeId('abc123def456', 1)).toBe('sandbox-abc123def456-g1');
    expect(sandboxScopeId('abc123def456', 2)).not.toBe(
      sandboxScopeId('abc123def456', 1)
    );
    expect(isSandboxScopeId('sandbox-abc123def456-g3')).toBe(true);
    expect(isSandboxScopeId('world_123')).toBe(false);
    expect(() => sandboxScopeId('bad:id', 1)).toThrow(WorkspaceStoreError);
  });
});

describe('Sandbox store', () => {
  it('opens on the current NBA version and reads its starting documents', async () => {
    const store = await open(createMemorySandboxStorage());
    expect(store.scopeId).toBe('sandbox-abc123def456-g1');
    expect(store.version).toEqual({
      generation: 1,
      revision: 0,
      sourceVersion: 'v1',
    });
    expect(await store.get(WORKSPACE_ROOT)).toEqual({
      worldId: 'sandbox-abc123def456-g1',
      sourceVersion: 'v1',
    });
    expect((await store.list('teams')).map((doc) => doc.id)).toEqual([
      'BOS',
      'LAL',
    ]);
  });

  it('opens the winning Sandbox and its moves when two first visits overlap', async () => {
    const storage = createMemorySandboxStorage();
    const first = await openSandbox({
      storage,
      currentSourceVersion: 'v2',
      newInstanceId: () => 'latevisitor1',
      buildBaseline: async (version, scopeId) => {
        // A faster tab finishes creating its Sandbox and makes a move
        // while this tab is still constructing its starting data.
        const other = await open(storage);
        await other.runTransaction(async (tx) => {
          tx.update('teams/LAL', { players: ['traded'] });
        });
        return syntheticBaseline(version)(version, scopeId);
      },
    });
    expect(first.scopeId).toBe('sandbox-abc123def456-g1');
    expect(first.version).toEqual({ generation: 1, revision: 1, sourceVersion: 'v1' });
    expect(await first.get('teams/LAL')).toMatchObject({ players: ['traded'] });
    expect((await open(storage)).version).toEqual(first.version);
  });

  it('keeps committed moves across a reload and on its original NBA version', async () => {
    const storage = createMemorySandboxStorage();
    const first = await open(storage);
    await first.runTransaction(async (tx) => {
      tx.update('teams/LAL', { players: ['a', 'b'] });
      tx.update('teams/BOS', { players: [] });
      tx.set('teams/LAL/players/b', { id: 'b', teamCode: 'LAL' });
    });
    // A newer NBA version is current now; the reopened Sandbox keeps v1.
    const reopened = await openSandbox({
      storage,
      currentSourceVersion: 'v2',
      buildBaseline: syntheticBaseline('v2'),
      now: NOW,
    });
    expect(reopened.version).toEqual({
      generation: 1,
      revision: 1,
      sourceVersion: 'v1',
    });
    expect(await reopened.get('teams/LAL')).toMatchObject({
      players: ['a', 'b'],
    });
    expect(await reopened.get('teams/BOS')).toMatchObject({ players: [] });
    expect(await reopened.get('teams/LAL/players/b')).toEqual({
      id: 'b',
      teamCode: 'LAL',
    });
  });

  it('commits all of a move or none of it', async () => {
    const store = await open(createMemorySandboxStorage());
    await expect(
      store.runTransaction(async (tx) => {
        tx.update('teams/LAL', { players: [] });
        tx.update('teams/MIA', { players: ['x'] });
      })
    ).rejects.toMatchObject({ code: 'not-found' });
    expect(await store.get('teams/LAL')).toMatchObject({ players: ['a'] });
    expect(store.version.revision).toBe(0);
  });

  it('applies field operations the way Firestore does', async () => {
    const store = await open(createMemorySandboxStorage());
    await store.runTransaction(async (tx) => {
      tx.update('teams/LAL', {
        picks: workspaceFieldOps.arrayRemove('LAL_2027_1st'),
        players: workspaceFieldOps.arrayUnion('a', 'c', 'c'),
        teamCode: workspaceFieldOps.deleteField(),
        updatedAt: workspaceFieldOps.serverTimestamp(),
      });
    });
    expect(await store.get('teams/LAL')).toEqual({
      picks: [],
      players: ['a', 'c'],
      updatedAt: NOW(),
    });
  });

  it('lets a transaction read its own writes and hides deleted documents', async () => {
    const store = await open(createMemorySandboxStorage());
    const seen = await store.runTransaction(async (tx) => {
      tx.delete('teams/BOS');
      return tx.get('teams/BOS');
    });
    expect(seen).toBeNull();
    expect((await store.list('teams')).map((doc) => doc.id)).toEqual(['LAL']);
  });

  it('keeps both tabs’ moves when two tabs commit on the same revision', async () => {
    const storage = createMemorySandboxStorage();
    const tabA = await open(storage);
    const tabB = await openSandbox({
      storage,
      currentSourceVersion: 'v1',
      buildBaseline: syntheticBaseline('v1'),
      now: NOW,
    });
    await tabA.runTransaction(async (tx) => {
      tx.update('teams/LAL', {
        players: workspaceFieldOps.arrayUnion('fromA'),
      });
    });
    await tabB.runTransaction(async (tx) => {
      tx.update('teams/LAL', {
        players: workspaceFieldOps.arrayUnion('fromB'),
      });
    });
    expect(await tabB.get('teams/LAL')).toMatchObject({
      players: ['a', 'fromA', 'fromB'],
    });
    expect(tabB.version.revision).toBe(2);
  });

  it('sees a document another tab created before this tab updates it', async () => {
    const storage = createMemorySandboxStorage();
    const tabA = await open(storage);
    const tabB = await openSandbox({
      storage,
      currentSourceVersion: 'v1',
      buildBaseline: syntheticBaseline('v1'),
      now: NOW,
    });
    await tabA.runTransaction(async (tx) => {
      tx.set('teams/MIA', { teamCode: 'MIA', players: [] });
    });
    await tabB.runTransaction(async (tx) => {
      tx.update('teams/MIA', { players: ['m'] });
    });
    expect(await tabB.get('teams/MIA')).toEqual({
      teamCode: 'MIA',
      players: ['m'],
    });
  });

  it('compares array entries regardless of key order, as Firestore does', async () => {
    const store = await open(createMemorySandboxStorage());
    await store.runTransaction(async (tx) => {
      tx.set('teams/MIA', { picks: [{ a: 1, b: 2 }] });
    });
    await store.runTransaction(async (tx) => {
      tx.update('teams/MIA', {
        picks: workspaceFieldOps.arrayUnion({ b: 2, a: 1 }),
      });
    });
    expect(await store.get('teams/MIA')).toEqual({ picks: [{ a: 1, b: 2 }] });
    await store.runTransaction(async (tx) => {
      tx.update('teams/MIA', {
        picks: workspaceFieldOps.arrayRemove({ b: 2, a: 1 }),
      });
    });
    expect(await store.get('teams/MIA')).toEqual({ picks: [] });
  });

  it('resets to a new generation, even on the same NBA version', async () => {
    const storage = createMemorySandboxStorage();
    const store = await open(storage);
    await store.runTransaction(async (tx) => {
      tx.update('teams/LAL', { players: [] });
    });
    const fresh = await resetSandbox({
      storage,
      sourceVersion: 'v1',
      buildBaseline: syntheticBaseline('v1'),
      now: NOW,
    });
    expect(fresh.scopeId).toBe('sandbox-abc123def456-g2');
    expect(await fresh.get('teams/LAL')).toMatchObject({ players: ['a'] });
    expect(await fresh.get(WORKSPACE_ROOT)).toMatchObject({
      worldId: 'sandbox-abc123def456-g2',
    });
  });

  it('stops an old tab from writing moves back after a Reset elsewhere', async () => {
    const storage = createMemorySandboxStorage();
    const oldTab = await open(storage);
    await oldTab.runTransaction(async (tx) => {
      tx.update('teams/LAL', { players: [] });
    });
    const fresh = await resetSandbox({
      storage,
      sourceVersion: 'v1',
      buildBaseline: syntheticBaseline('v1'),
      now: NOW,
    });
    await expect(
      oldTab.runTransaction(async (tx) => {
        tx.update('teams/BOS', { players: ['stale'] });
      })
    ).rejects.toMatchObject({ code: 'stale-generation' });
    const current = await open(storage);
    expect(current.scopeId).toBe(fresh.scopeId);
    expect(await current.get('teams/BOS')).toMatchObject({ players: ['b'] });
  });

  it('reports a failed browser write and keeps the last saved state', async () => {
    const storage = createMemorySandboxStorage();
    const store = await open(storage);
    const failing: SandboxCheckpointStorage = {
      ...storage,
      writeCheckpoint: async () => {
        throw new Error('QuotaExceededError');
      },
    };
    const broken = await openSandbox({
      storage: failing,
      currentSourceVersion: 'v1',
      buildBaseline: syntheticBaseline('v1'),
      now: NOW,
    });
    await expect(
      broken.runTransaction(async (tx) => {
        tx.update('teams/LAL', { players: [] });
      })
    ).rejects.toMatchObject({ code: 'storage-failed' });
    expect(await store.get('teams/LAL')).toMatchObject({ players: ['a'] });
    expect((await storage.readCheckpoint())?.revision).toBe(0);
  });

  it('refuses a checkpoint from an unknown format without discarding it', async () => {
    const storage = createMemorySandboxStorage();
    await open(storage);
    const stored = (await storage.readCheckpoint())!;
    await storage.writeCheckpoint(
      { ...stored, formatVersion: 99 as never },
      { generation: 1, revision: 0 }
    );
    await expect(open(storage)).rejects.toMatchObject({
      code: 'storage-failed',
    });
    expect((await storage.readCheckpoint())?.formatVersion).toBe(99);
  });
});

describe('IndexedDB Sandbox storage', () => {
  it('survives reopening the database and enforces compare-and-set', async () => {
    const factory = new IDBFactory();
    const storage = createIndexedDbSandboxStorage(
      await openSandboxDatabase(factory)
    );
    const store = await open(storage);
    await store.runTransaction(async (tx) => {
      tx.update('teams/LAL', { players: ['a', 'z'] });
    });
    const reopenedStorage = createIndexedDbSandboxStorage(
      await openSandboxDatabase(factory)
    );
    const reopened = await open(reopenedStorage);
    expect(await reopened.get('teams/LAL')).toMatchObject({
      players: ['a', 'z'],
    });
    const stored = (await reopenedStorage.readCheckpoint())!;
    expect(
      await reopenedStorage.writeCheckpoint(stored, {
        generation: 1,
        revision: 0,
      })
    ).toBe(false);
  });
});

describe('Sandbox baseline from the shared starting-world builder', () => {
  it('stamps the Sandbox scope into the real June 5 contract records', async () => {
    const release = await verifyContractSourceRelease(
      JSON.parse(
        readFileSync(
          join(
            __dirname,
            '../../../server/assets/contract-source-releases/salaryswish-retained-2026-06-05-v1.json'
          ),
          'utf8'
        )
      )
    );
    const store = await openSandbox({
      storage: createMemorySandboxStorage(),
      currentSourceVersion: release.releaseId,
      now: NOW,
      newInstanceId: () => 'abc123def456',
      buildBaseline: async (_version, scopeId) =>
        baselineFromStartingPlan(
          planFreshWorld({
            worldId: scopeId,
            worldName: 'Sandbox',
            description: '',
            userId: 'local',
            season: '2025-26',
            release: release as unknown as TrustedContractRelease,
            simulation: null,
            fixture: null,
            simulationDraft: null,
            financialSha256: undefined,
            serverTimestamp: NOW,
          })
        ),
    });
    const shards = await store.list('contractBaselines');
    expect(shards.length).toBeGreaterThan(29);
    const ledger = (shards[0].data.ledgers as WorkspaceData[])[0];
    expect(String(ledger.ledgerId)).toMatch(/^sandbox-abc123def456-g1:/);
    expect(await store.get(WORKSPACE_ROOT)).toMatchObject({
      worldId: 'sandbox-abc123def456-g1',
      asOfDate: '2026-06-05',
    });
  });
});

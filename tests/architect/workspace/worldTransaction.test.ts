/**
 * The world commit adapter: a Sandbox transaction commits every write
 * together, keeps Firestore's write semantics, and refuses anything it
 * cannot store exactly or that would leave the active Sandbox.
 */
import { doc } from 'firebase/firestore';
import { afterEach, describe, expect, it } from 'vitest';
import { db } from '@/firebaseConfig';
import {
  createMemorySandboxStorage,
  openSandbox,
} from '@/features/architect/workspace/sandboxStore';
import {
  readWorldDoc,
  registerActiveSandbox,
} from '@/features/architect/workspace/workspaceRegistry';
import {
  runWorldTransaction,
  toWorkspaceValue,
  updateWorldDoc,
} from '@/features/architect/workspace/worldTransaction';
import { WorkspaceStoreError } from '@/features/architect/workspace/workspaceStore';
import { updateWorldAsOfDate } from '@/features/architect/utils/worldManager.core';

const NOW = '2026-11-29T12:00:00.000Z';

async function sandbox() {
  const store = await openSandbox({
    storage: createMemorySandboxStorage(),
    currentSourceVersion: 'release-1',
    now: () => NOW,
    newInstanceId: () => 'abc123def456',
    buildBaseline: async (_version, scopeId) => ({
      '': { worldId: scopeId, asOfDate: '2026-06-05', stats: { totalTrades: 0 } },
      'teams/LAL': { teamCode: 'LAL', roster: ['a'] },
      'teams/BOS': { teamCode: 'BOS', roster: ['b'] },
      'entitlements/pick1': { holderTeam: 'LAL', terms: { round: 1, year: 2027 } },
    }),
  });
  registerActiveSandbox(store);
  const ref = (...segments: string[]) =>
    doc(db, 'architect_worlds', store.scopeId, ...segments);
  return { store, ref };
}

/** A stand-in for an SDK value (FieldValue, Timestamp) compared by isEqual. */
class SdkValue {
  constructor(private readonly type: string) {}
  isEqual(other: unknown) {
    return (other as { __type?: unknown } | null)?.__type === this.type;
  }
}

afterEach(() => registerActiveSandbox(null));

describe('runWorldTransaction for a Sandbox', () => {
  it('commits every write of a move together', async () => {
    const { store, ref } = await sandbox();
    const before = store.version.revision;
    await runWorldTransaction(store.scopeId, async (tx) => {
      const lal = await tx.get(ref('teams', 'LAL'));
      expect(lal.exists()).toBe(true);
      tx.set(ref('teams', 'LAL'), { teamCode: 'LAL', roster: ['b'] });
      tx.set(ref('teams', 'BOS'), { teamCode: 'BOS', roster: ['a'] });
      tx.update(ref(), { lastModifiedTeams: ['LAL', 'BOS'] });
      tx.set(ref('events', 'e1'), { type: 'trade', when: new Date(NOW) });
    });
    expect(store.version.revision).toBe(before + 1);
    expect(await store.get('teams/LAL')).toEqual({ teamCode: 'LAL', roster: ['b'] });
    expect(await store.get('teams/BOS')).toEqual({ teamCode: 'BOS', roster: ['a'] });
    expect(await store.get('')).toMatchObject({ lastModifiedTeams: ['LAL', 'BOS'] });
    expect(await store.get('events/e1')).toEqual({ type: 'trade', when: NOW });
  });

  it('commits nothing when the move throws part-way', async () => {
    const { store, ref } = await sandbox();
    const before = store.version.revision;
    await expect(
      runWorldTransaction(store.scopeId, async (tx) => {
        tx.set(ref('teams', 'LAL'), { teamCode: 'LAL', roster: [] });
        throw new Error('rule failed');
      })
    ).rejects.toThrow('rule failed');
    expect(store.version.revision).toBe(before);
    expect(await store.get('teams/LAL')).toEqual({ teamCode: 'LAL', roster: ['a'] });
  });

  it('merges nested maps like Firestore set with merge', async () => {
    const { store, ref } = await sandbox();
    await runWorldTransaction(store.scopeId, async (tx) => {
      tx.set(
        ref('entitlements', 'pick1'),
        { holderTeam: 'BOS', terms: { protected: 'top-5' } },
        { merge: true }
      );
      tx.set(ref('entitlements', 'pick2'), { holderTeam: 'BOS' }, { merge: true });
    });
    expect(await store.get('entitlements/pick1')).toEqual({
      holderTeam: 'BOS',
      terms: { round: 1, year: 2027, protected: 'top-5' },
    });
    expect(await store.get('entitlements/pick2')).toEqual({ holderTeam: 'BOS' });
  });

  it('refuses a write outside the active Sandbox and commits nothing', async () => {
    const { store, ref } = await sandbox();
    const before = store.version.revision;
    await expect(
      runWorldTransaction(store.scopeId, async (tx) => {
        tx.set(ref('teams', 'LAL'), { teamCode: 'LAL', roster: [] });
        tx.set(doc(db, 'architect_worlds', 'saved-world-1', 'teams', 'LAL'), {
          roster: [],
        });
      })
    ).rejects.toThrow(/outside this Sandbox/);
    await expect(
      runWorldTransaction(store.scopeId, async (tx) => {
        tx.set(doc(db, 'architect_basePlayers', 'a'), { roster: [] });
      })
    ).rejects.toThrow(/outside this Sandbox/);
    expect(store.version.revision).toBe(before);
  });

  it('keeps Firestore rules: no reads after writes, no nested field paths', async () => {
    const { store, ref } = await sandbox();
    await expect(
      runWorldTransaction(store.scopeId, async (tx) => {
        tx.update(ref(), { asOfDate: '2026-06-06' });
        await tx.get(ref());
      })
    ).rejects.toThrow(/before its writes/);
    await expect(
      runWorldTransaction(store.scopeId, async (tx) => {
        tx.update(ref(), { 'stats.totalTrades': 1 });
      })
    ).rejects.toThrow(/nested field paths/);
    expect(await store.get('')).toMatchObject({ asOfDate: '2026-06-05' });
  });

  it('routes a world-document update to the Sandbox', async () => {
    const { store, ref } = await sandbox();
    await updateWorldDoc(ref(), { stats: { totalTrades: 1 } });
    const snapshot = await readWorldDoc(ref());
    expect(snapshot.data()).toMatchObject({ stats: { totalTrades: 1 } });
  });

  it('moves the Sandbox date through the saved-World date writer', async () => {
    const { store } = await sandbox();
    await updateWorldAsOfDate(store.scopeId, '2026-06-20');
    expect(await store.get('')).toMatchObject({ asOfDate: '2026-06-20' });
  });

  it('refuses a Sandbox scope that is no longer active', async () => {
    const { store } = await sandbox();
    registerActiveSandbox(null);
    await expect(
      runWorldTransaction(store.scopeId, async () => undefined)
    ).rejects.toThrow(/no longer active/);
  });
});

describe('toWorkspaceValue', () => {
  it('maps the field values Sandbox reproduces exactly', () => {
    expect(toWorkspaceValue(new SdkValue('serverTimestamp'))).toEqual({
      __workspaceFieldOp: 'serverTimestamp',
    });
    expect(
      toWorkspaceValue({ nested: [new Date(NOW), { skip: undefined, keep: 1 }] })
    ).toEqual({ nested: [NOW, { keep: 1 }] });
  });

  it('refuses SDK values it cannot store exactly', () => {
    expect(() => toWorkspaceValue(new SdkValue('increment'))).toThrow(
      WorkspaceStoreError
    );
    expect(() => toWorkspaceValue(new Map())).toThrow(WorkspaceStoreError);
  });
});

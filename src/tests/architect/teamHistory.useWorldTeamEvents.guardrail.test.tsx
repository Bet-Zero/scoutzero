// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';

const firestoreMocks = vi.hoisted(() => ({
  collection: vi.fn(),
  where: vi.fn(),
  orderBy: vi.fn(),
  limit: vi.fn(),
  startAfter: vi.fn(),
  query: vi.fn(),
  getDocs: vi.fn(),
}));

vi.mock('@/firebaseConfig', () => ({
  db: { __mockDb: true },
}));

vi.mock('firebase/firestore', () => ({
  collection: firestoreMocks.collection,
  where: firestoreMocks.where,
  orderBy: firestoreMocks.orderBy,
  limit: firestoreMocks.limit,
  startAfter: firestoreMocks.startAfter,
  query: firestoreMocks.query,
  getDocs: firestoreMocks.getDocs,
}));

import { createMemorySandboxStorage, openSandbox, resetSandbox } from '@/features/architect/workspace/sandboxStore';
import { registerActiveSandbox } from '@/features/architect/workspace/workspaceRegistry';
import { fetchWorldTeamEvents, useWorldTeamEvents } from '@/features/architect/history/hooks/useWorldTeamEvents';

function makeDoc(id: string, data: Record<string, unknown> = {}) {
  return {
    id,
    data: () => data,
  };
}

describe('useWorldTeamEvents guardrails', () => {
  it('reads local moves for either team, pages once and never queries Firestore for Sandbox', async () => {
    const store = await openSandbox({
      storage: createMemorySandboxStorage(),
      currentSourceVersion: 'example',
      newInstanceId: () => 'localtest',
      buildBaseline: async () => ({ '': {} }),
    });
    registerActiveSandbox(store);
    try {
      await store.runTransaction(async (tx) => {
        tx.set('events/trade', { worldId: store.scopeId, teamCodes: ['CHI', 'WAS'], teamsAffected: ['CHI', 'WAS', 'SAC'], occurredAt: '2026-12-22' });
        tx.set('events/sign', { teamCodes: ['CHI'], occurredAt: '2026-12-21' });
        tx.set('events/unrelated', { teamCodes: ['TOR'], occurredAt: '2026-12-23' });
        tx.set('events/other-scope', { worldId: 'different', teamCodes: ['CHI'], occurredAt: '2026-12-24' });
      });
      const { result, rerender, unmount } = renderHook(
        (teamCode: string) => useWorldTeamEvents({ worldId: store.scopeId, teamCode, limit: 1 }),
        { initialProps: 'CHI' }
      );
      await waitFor(() => expect(result.current.hasMore).toBe(true));
      expect(result.current.events.map(e => e.id)).toEqual(['trade']);
      await act(async () => { await result.current.loadMore!(); });
      expect(result.current.events.map(e => e.id)).toEqual(['trade', 'sign']);
      expect(result.current.hasMore).toBe(false);
      rerender('WAS');
      await waitFor(() => expect(result.current.events.map(e => e.id)).toEqual(['trade']));
      expect(result.current.hasMore).toBe(false);
      rerender('SAC');
      await waitFor(() => expect(result.current.events.map(e => e.id)).toEqual(['trade']));
      expect(result.current.resolution).toBe('legacy-compatible');
      expect(firestoreMocks.getDocs).not.toHaveBeenCalled();
      expect(firestoreMocks.collection).not.toHaveBeenCalled();
      unmount();
    } finally {
      registerActiveSandbox(null);
    }
  });

  it('reads another tab’s committed moves and refuses a cursor after a reset', async () => {
    const storage = createMemorySandboxStorage();
    const buildBaseline = async () => ({ '': {} });
    const args = { storage, currentSourceVersion: 'example', buildBaseline, newInstanceId: () => 'twotabs' };
    const first = await openSandbox(args);
    const second = await openSandbox(args);
    registerActiveSandbox(first);
    try {
      await second.runTransaction(async (tx) => {
        tx.set('events/one', { teamCodes: ['WAS'], occurredAt: '2026-12-21' });
        tx.set('events/two', { teamCodes: ['WAS'], occurredAt: '2026-12-22' });
      });
      const query = { worldId: first.scopeId, teamCode: 'WAS', limit: 1 };
      const page = await fetchWorldTeamEvents(query);
      expect(page.events.map(e => e.id)).toEqual(['two']);
      expect(page.hasMore).toBe(true);
      await resetSandbox({ storage, sourceVersion: 'example', buildBaseline });
      await expect(fetchWorldTeamEvents({ ...query, paginationState: page.paginationState }))
        .rejects.toMatchObject({ code: 'stale-generation' });
      expect(firestoreMocks.collection).not.toHaveBeenCalled();
    } finally {
      registerActiveSandbox(null);
    }
  });

  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    firestoreMocks.getDocs.mockReset();

    firestoreMocks.collection.mockReturnValue({ kind: 'collection' });
    firestoreMocks.where.mockImplementation((field, op, value) => ({
      kind: 'where',
      field,
      op,
      value,
    }));
    firestoreMocks.orderBy.mockImplementation((field, direction) => ({
      kind: 'orderBy',
      field,
      direction,
    }));
    firestoreMocks.limit.mockImplementation((value) => ({
      kind: 'limit',
      value,
    }));
    firestoreMocks.startAfter.mockImplementation((doc) => ({
      kind: 'startAfter',
      doc,
    }));
    firestoreMocks.query.mockImplementation(
      (collectionRef, ...constraints) => ({
        collectionRef,
        constraints,
      })
    );
  });

  it('ignores an earlier page that finishes after switching worlds', async () => {
    const parent = makeDoc('parent-latest', { occurredAt: '2026-11-14T17:00:00.000Z' });
    const parentMid = makeDoc('parent-mid', { occurredAt: '2026-11-14T16:30:00.000Z' });
    const parentOlder = makeDoc('parent-earlier', { occurredAt: '2026-11-14T16:00:00.000Z' });
    const child = makeDoc('child-latest', { occurredAt: '2026-11-14T18:00:00.000Z' });
    let releaseParentPage: (result: { docs: ReturnType<typeof makeDoc>[] }) => void;
    const parentPage = new Promise<{ docs: ReturnType<typeof makeDoc>[] }>((resolve) => {
      releaseParentPage = resolve;
    });
    firestoreMocks.getDocs
      .mockResolvedValueOnce({ docs: [parent, parentMid, parentOlder] })
      .mockResolvedValueOnce({ docs: [] })
      .mockImplementationOnce(() => parentPage)
      .mockResolvedValueOnce({ docs: [child] })
      .mockResolvedValueOnce({ docs: [] });
    const { result, rerender } = renderHook(
      ({ worldId }) => useWorldTeamEvents({ worldId, teamCode: 'LAL', limit: 2 }),
      { initialProps: { worldId: 'parent' } }
    );
    await waitFor(() => expect(result.current.events.map((event) => event.id)).toEqual(['parent-latest', 'parent-mid']));
    let pendingPage: Promise<void> | undefined;
    act(() => { pendingPage = result.current.loadMore?.(); });
    await waitFor(() => expect(result.current.loadingMore).toBe(true));
    rerender({ worldId: 'child' });
    await waitFor(() => expect(result.current.events.map((event) => event.id)).toEqual(['child-latest']));
    await act(async () => {
      releaseParentPage({ docs: [parentOlder] });
      await pendingPage;
    });
    expect(result.current.events.map((event) => event.id)).toEqual(['child-latest']);
    expect(result.current.hasMore).toBe(false);
  });

  it('merges canonical and legacy rows into one paginated feed, reuses both cursors, and preserves newest-first dedupe when pages overlap', async () => {
    const canonicalPageLead = makeDoc('evt_canon_1', {
      mutationType: 'executeTrade',
      occurredAt: '2026-03-05T12:00:00.000Z',
    });
    const sharedCanonicalTrade = makeDoc('evt_shared_1', {
      mutationType: 'signFreeAgent',
      occurredAt: '2026-03-03T12:00:00.000Z',
    });
    const sharedCanonicalTail = makeDoc('evt_shared_2', {
      mutationType: 'waivePlayer',
      occurredAt: '2026-03-02T12:00:00.000Z',
    });
    const sharedCanonicalSentinel = makeDoc('evt_shared_tail', {
      mutationType: 'setExceptions',
      occurredAt: '2026-02-01T12:00:00.000Z',
    });
    const legacyPageLead = makeDoc('evt_legacy_1', {
      type: 'buyoutPlayer',
      timestamp: '2026-03-04T12:00:00.000Z',
      teamsAffected: ['LAL'],
    });
    const sharedLegacyTrade = makeDoc('evt_shared_1', {
      type: 'signFreeAgent',
      timestamp: '2026-03-03T12:00:00.000Z',
      teamsAffected: ['LAL'],
    });
    const sharedLegacyTail = makeDoc('evt_shared_2', {
      type: 'waivePlayer',
      timestamp: '2026-03-02T12:00:00.000Z',
      teamsAffected: ['LAL'],
    });
    const sharedLegacySentinel = makeDoc('evt_shared_tail', {
      type: 'setExceptions',
      timestamp: '2026-02-01T12:00:00.000Z',
      teamsAffected: ['LAL'],
    });
    const canonicalNextRow = makeDoc('evt_canon_2', {
      mutationType: 'setDeadCap',
      occurredAt: '2026-01-15T12:00:00.000Z',
    });
    const legacyNextRow = makeDoc('evt_legacy_2', {
      type: 'createTradeException',
      timestamp: '2026-01-10T12:00:00.000Z',
      teamsAffected: ['LAL'],
    });

    firestoreMocks.getDocs
      .mockResolvedValueOnce({
        docs: [
          canonicalPageLead,
          sharedCanonicalTrade,
          sharedCanonicalTail,
          sharedCanonicalSentinel,
        ],
      })
      .mockResolvedValueOnce({
        docs: [
          legacyPageLead,
          sharedLegacyTrade,
          sharedLegacyTail,
          sharedLegacySentinel,
        ],
      })
      .mockResolvedValueOnce({
        docs: [canonicalNextRow],
      })
      .mockResolvedValueOnce({
        docs: [legacyNextRow],
      });

    const { result } = renderHook(() =>
      useWorldTeamEvents({
        worldId: 'world_1',
        teamCode: 'LAL',
        limit: 3,
      })
    );

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.resolution).toBe('mixed-compatible');
    expect(result.current.hasMore).toBe(true);
    expect(result.current.events.map((event) => event.id)).toEqual([
      'evt_canon_1',
      'evt_legacy_1',
      'evt_shared_1',
    ]);

    await act(async () => {
      await result.current.loadMore?.();
    });

    await waitFor(() => {
      expect(result.current.loadingMore).toBe(false);
    });

    expect(firestoreMocks.where.mock.calls.map((call) => call[0])).toEqual([
      'teamCodes',
      'teamsAffected',
      'teamCodes',
      'teamsAffected',
    ]);
    expect(firestoreMocks.orderBy.mock.calls.map((call) => call[0])).toEqual([
      'occurredAt',
      'timestamp',
      'occurredAt',
      'timestamp',
    ]);
    expect(firestoreMocks.limit).toHaveBeenNthCalledWith(1, 4);
    expect(firestoreMocks.limit).toHaveBeenNthCalledWith(2, 4);
    expect(firestoreMocks.limit).toHaveBeenNthCalledWith(3, 4);
    expect(firestoreMocks.limit).toHaveBeenNthCalledWith(4, 4);
    expect(firestoreMocks.startAfter).toHaveBeenCalledTimes(2);
    expect(firestoreMocks.startAfter).toHaveBeenNthCalledWith(
      1,
      sharedCanonicalSentinel
    );
    expect(firestoreMocks.startAfter).toHaveBeenNthCalledWith(
      2,
      sharedLegacySentinel
    );

    expect(result.current.hasMore).toBe(true);
    expect(result.current.events.map((event) => event.id)).toEqual([
      'evt_canon_1',
      'evt_legacy_1',
      'evt_shared_1',
      'evt_shared_2',
      'evt_shared_tail',
      'evt_canon_2',
    ]);

    await act(async () => {
      await result.current.loadMore?.();
    });

    await waitFor(() => {
      expect(result.current.loadingMore).toBe(false);
    });

    expect(firestoreMocks.getDocs).toHaveBeenCalledTimes(4);
    expect(result.current.hasMore).toBe(false);
    expect(result.current.events.map((event) => event.id)).toEqual([
      'evt_canon_1',
      'evt_legacy_1',
      'evt_shared_1',
      'evt_shared_2',
      'evt_shared_tail',
      'evt_canon_2',
      'evt_legacy_2',
    ]);
  });

  it('reuses the legacy compatibility cursor for load-more after canonical returns no rows', async () => {
    const legacyFirstRow = makeDoc('legacy_evt_1', {
      type: 'waivePlayer',
      timestamp: '2026-03-03T12:00:00.000Z',
      teamsAffected: ['LAL'],
    });
    const legacySecondRow = makeDoc('legacy_evt_2', {
      type: 'executeTrade',
      timestamp: '2026-03-02T12:00:00.000Z',
      teamsAffected: ['LAL', 'BOS'],
    });
    const legacyOverfetchSentinel = makeDoc('legacy_evt_sentinel', {
      type: 'setExceptions',
      timestamp: '2026-03-01T12:00:00.000Z',
      teamsAffected: ['LAL'],
    });
    const legacyThirdRow = makeDoc('legacy_evt_3', {
      type: 'createTradeException',
      timestamp: '2026-02-28T12:00:00.000Z',
      teamsAffected: ['LAL'],
    });

    firestoreMocks.getDocs
      .mockResolvedValueOnce({ docs: [] })
      .mockResolvedValueOnce({
        docs: [legacyFirstRow, legacySecondRow, legacyOverfetchSentinel],
      })
      .mockResolvedValueOnce({
        docs: [legacyThirdRow],
      });

    const { result } = renderHook(() =>
      useWorldTeamEvents({
        worldId: 'world_1',
        teamCode: 'LAL',
        limit: 2,
      })
    );

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.resolution).toBe('legacy-compatible');
    expect(result.current.hasMore).toBe(true);
    expect(result.current.events.map((event) => event.id)).toEqual([
      'legacy_evt_1',
      'legacy_evt_2',
    ]);

    await act(async () => {
      await result.current.loadMore?.();
    });

    await waitFor(() => {
      expect(result.current.loadingMore).toBe(false);
    });

    expect(firestoreMocks.where.mock.calls.map((call) => call[0])).toEqual([
      'teamCodes',
      'teamsAffected',
      'teamsAffected',
    ]);
    expect(firestoreMocks.orderBy.mock.calls.map((call) => call[0])).toEqual([
      'occurredAt',
      'timestamp',
      'timestamp',
    ]);
    expect(firestoreMocks.limit).toHaveBeenNthCalledWith(1, 3);
    expect(firestoreMocks.limit).toHaveBeenNthCalledWith(2, 3);
    expect(firestoreMocks.limit).toHaveBeenNthCalledWith(3, 3);
    expect(firestoreMocks.startAfter).toHaveBeenCalledTimes(1);
    expect(firestoreMocks.startAfter).toHaveBeenCalledWith(
      legacyOverfetchSentinel
    );

    expect(result.current.resolution).toBe('legacy-compatible');
    expect(result.current.hasMore).toBe(false);
    expect(result.current.events.map((event) => event.id)).toEqual([
      'legacy_evt_1',
      'legacy_evt_2',
      'legacy_evt_sentinel',
      'legacy_evt_3',
    ]);
  });
});

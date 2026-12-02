/**
 * FILE: src/tests/architect/entitlementIdentityMove.test.ts
 * PURPOSE: Tests for Entitlement Identity-Change Move/Rekey (R1-R4).
 *          Validates world move, vacuum rekey, and collision handling.
 * OWNERSHIP: Test suite (Entitlement Identity-Change Dedupe)
 *
 * HISTORY:
 *  - 2026-02-20: Created for Entitlement Identity-Change Dedupe execution.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Firestore } from 'firebase/firestore';
import {
  getEntitlementDeterministicId,
} from '@/features/architect/utils/entitlements/entitlementIdentity';

// ─── Mock Firestore for world tests ─────────────────────────────────────────

const mockRunTransaction = vi.fn();
const mockDoc = vi.fn((...segments: string[]) => segments.join('/'));
const mockGetDoc = vi.fn();
const mockArrayUnion = vi.fn((value: string) => ({ __op: 'arrayUnion', value }));
const mockArrayRemove = vi.fn((value: string) => ({
  __op: 'arrayRemove',
  value,
}));
const mockServerTimestamp = vi.fn(() => ({ __op: 'serverTimestamp' }));

vi.mock('firebase/firestore', () => ({
  runTransaction: (...args: unknown[]) => mockRunTransaction(...args),
  doc: (...args: unknown[]) => mockDoc(...(args as string[])),
  getDoc: (...args: unknown[]) => mockGetDoc(...args),
  arrayUnion: (...args: unknown[]) => mockArrayUnion(...(args as [string])),
  arrayRemove: (...args: unknown[]) =>
    mockArrayRemove(...(args as [string])),
  serverTimestamp: () => mockServerTimestamp(),
}));

const mockIsEntitlementAuthoringEnabled = vi.fn().mockReturnValue(true);
const mockBuildWorldEntitlementWritePayload = vi.fn();
const mockAssertNoEntitlementIdCollision = vi.fn();
const mockResolveEntitlementsForTeam = vi.fn().mockResolvedValue([]);
const mockResolveEntitlement = vi.fn();
const mockRunLeagueClaimUniquenessGate = vi
  .fn()
  .mockResolvedValue({ ok: true });

class MockEntitlementIdCollisionError extends Error {
  readonly code = 'ENTITLEMENT_ID_COLLISION';
}

vi.mock('@/features/architect/utils/entitlements/entitlementWriter', () => ({
  isEntitlementAuthoringEnabled: () => mockIsEntitlementAuthoringEnabled(),
  buildWorldEntitlementWritePayload: (...args: unknown[]) =>
    mockBuildWorldEntitlementWritePayload(...args),
  assertNoEntitlementIdCollision: (...args: unknown[]) =>
    mockAssertNoEntitlementIdCollision(...args),
  EntitlementIdCollisionError: MockEntitlementIdCollisionError,
}));

vi.mock('@/features/architect/utils/entitlements/entitlementResolver', () => ({
  resolveEntitlement: (...args: unknown[]) => mockResolveEntitlement(...args),
  resolveEntitlementsForTeam: (...args: unknown[]) =>
    mockResolveEntitlementsForTeam(...args),
}));

vi.mock(
  '@/features/architect/utils/entitlements/leagueClaimUniquenessGate',
  () => ({
    runLeagueClaimUniquenessGate: (...args: unknown[]) =>
      mockRunLeagueClaimUniquenessGate(...args),
  })
);

// ─── Mock localStorage for vacuum tests ──────────────────────────────────────

let mockStorage: Record<string, string> = {};

beforeEach(() => {
  mockStorage = {};
  vi.stubGlobal('localStorage', {
    getItem: vi.fn((key: string) => mockStorage[key] || null),
    setItem: vi.fn((key: string, value: string) => {
      mockStorage[key] = value;
    }),
    removeItem: vi.fn((key: string) => {
      delete mockStorage[key];
    }),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makePickOwnershipDoc(team: string, year: number, pickId: string) {
  return {
    holderTeam: team,
    seasonYear: year,
    round: 1,
    kind: 'pick_ownership' as const,
    underlyingPickId: pickId,
  };
}

function makeMockFirestore(): Firestore {
  return {} as Firestore;
}

// ═══════════════════════════════════════════════════════════════════════════════
// WORLD TESTS — moveWorldEntitlement
// ═══════════════════════════════════════════════════════════════════════════════

describe('World: moveWorldEntitlement', () => {
  // Import after mocks are set up
  let moveWorldEntitlement: typeof import('@/features/architect/utils/entitlements/moveWorldEntitlement').moveWorldEntitlement;
  let tx: {
    set: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    mockIsEntitlementAuthoringEnabled.mockReturnValue(true);
    tx = {
      set: vi.fn(),
      delete: vi.fn(),
      update: vi.fn(),
    };
    mockRunTransaction.mockImplementation(
      async (
        _db: unknown,
        callback: (transaction: typeof tx) => unknown
      ) => callback(tx)
    );
    mockBuildWorldEntitlementWritePayload.mockImplementation(
      ({ entitlementId, document }) => ({
        ...document,
        id: entitlementId,
      })
    );
    mockGetDoc.mockResolvedValue({
      exists: () => false,
      id: '',
      data: () => ({}),
    });
    mockAssertNoEntitlementIdCollision.mockImplementation(() => {});
    mockResolveEntitlement.mockResolvedValue({ holderTeam: 'LAL' });
    mockResolveEntitlementsForTeam.mockResolvedValue([]);
    mockRunLeagueClaimUniquenessGate.mockResolvedValue({ ok: true });

    const mod = await import(
      '@/features/architect/utils/entitlements/moveWorldEntitlement'
    );
    moveWorldEntitlement = mod.moveWorldEntitlement;
  });

  it('Test 1: Edit with no identity-change calls normal write only', async () => {
    const doc = makePickOwnershipDoc('LAL', 2026, 'LAL_2026_1st');
    const id = getEntitlementDeterministicId(doc);
    const fakeDb = makeMockFirestore();

    const result = await moveWorldEntitlement(fakeDb, {
      worldId: 'world1',
      fromId: id,
      toId: id,
      document: doc,
      userId: 'user1',
    });

    expect(result.success).toBe(true);
    expect(result.toId).toBe(id);
    expect(mockRunTransaction).toHaveBeenCalledTimes(1);
    expect(tx.set).toHaveBeenCalledTimes(1);
    expect(tx.delete).not.toHaveBeenCalled();
    // No inventory update needed when ID and holder team are unchanged.
    expect(tx.update).not.toHaveBeenCalled();
    expect(mockRunLeagueClaimUniquenessGate).toHaveBeenCalledWith(
      expect.objectContaining({
        context: 'ENTITLEMENT_MOVE',
        scopeMode: 'FULL_LEAGUE',
      })
    );
  });

  it('Test 2: Edit with identity-change writes to new ID AND deletes old ID', async () => {
    const oldDoc = makePickOwnershipDoc('LAL', 2026, 'LAL_2026_1st');
    const newDoc = makePickOwnershipDoc('LAL', 2027, 'LAL_2027_1st'); // Changed year + pickId
    const oldId = getEntitlementDeterministicId(oldDoc);
    const newId = getEntitlementDeterministicId(newDoc);
    const fakeDb = makeMockFirestore();

    // Verify IDs are actually different
    expect(oldId).not.toBe(newId);

    const result = await moveWorldEntitlement(fakeDb, {
      worldId: 'world1',
      fromId: oldId,
      toId: newId,
      document: newDoc,
      userId: 'user1',
    });

    expect(result.success).toBe(true);
    expect(result.toId).toBe(newId);
    expect(mockRunTransaction).toHaveBeenCalledTimes(1);
    expect(tx.set).toHaveBeenCalledTimes(1);
    expect(tx.delete).toHaveBeenCalledTimes(1);
    // Same team move with new ID: remove old inventory ID then add new ID.
    expect(tx.update).toHaveBeenCalledTimes(2);
    expect(tx.update.mock.calls[0][1]).toEqual(
      expect.objectContaining({
        entitlementIds: { __op: 'arrayRemove', value: oldId },
      })
    );
    expect(tx.update.mock.calls[1][1]).toEqual(
      expect.objectContaining({
        entitlementIds: { __op: 'arrayUnion', value: newId },
      })
    );
  });

  it('Test 3: Cross-team move updates source and destination inventories', async () => {
    const oldDoc = makePickOwnershipDoc('BOS', 2026, 'BOS_2026_1st');
    const newDoc = makePickOwnershipDoc('LAL', 2027, 'LAL_2027_1st');
    const oldId = getEntitlementDeterministicId(oldDoc);
    const newId = getEntitlementDeterministicId(newDoc);
    const fakeDb = makeMockFirestore();

    mockResolveEntitlement.mockResolvedValue({ holderTeam: 'BOS' });

    const result = await moveWorldEntitlement(fakeDb, {
      worldId: 'world1',
      fromId: oldId,
      toId: newId,
      document: newDoc,
      userId: 'user1',
    });

    expect(result.success).toBe(true);
    expect(tx.set).toHaveBeenCalledTimes(1);
    expect(tx.delete).toHaveBeenCalledTimes(1);
    expect(tx.update).toHaveBeenCalledTimes(2);
    expect(tx.update.mock.calls[0][1]).toEqual(
      expect.objectContaining({
        entitlementIds: { __op: 'arrayRemove', value: oldId },
      })
    );
    expect(tx.update.mock.calls[1][1]).toEqual(
      expect.objectContaining({
        entitlementIds: { __op: 'arrayUnion', value: newId },
      })
    );
  });

  it('Test 3b: claim uniqueness gate failure blocks move', async () => {
    const oldDoc = makePickOwnershipDoc('BOS', 2026, 'BOS_2026_1st');
    const oldId = getEntitlementDeterministicId(oldDoc);
    const newId = getEntitlementDeterministicId({
      ...oldDoc,
      seasonYear: 2027,
      underlyingPickId: 'BOS_2027_1st',
    });
    const fakeDb = makeMockFirestore();

    mockResolveEntitlementsForTeam.mockResolvedValue([
      { id: oldId, ...oldDoc },
    ]);
    mockRunLeagueClaimUniquenessGate.mockResolvedValue({
      ok: false,
      errorType: 'CLAIM_UNIQUENESS_VIOLATION',
      message: 'Entitlement Move: Claim uniqueness violation',
      conflicts: [],
    });

    const result = await moveWorldEntitlement(fakeDb, {
      worldId: 'world1',
      fromId: oldId,
      toId: newId,
      document: {
        ...oldDoc,
        seasonYear: 2027,
        underlyingPickId: 'BOS_2027_1st',
      },
      userId: 'user1',
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('Claim uniqueness');
    expect(mockRunTransaction).not.toHaveBeenCalled();
  });

  it('Test 3c: transaction failure is fail-loud', async () => {
    const oldDoc = makePickOwnershipDoc('LAL', 2026, 'LAL_2026_1st');
    const newDoc = makePickOwnershipDoc('LAL', 2027, 'LAL_2027_1st');
    const oldId = getEntitlementDeterministicId(oldDoc);
    const newId = getEntitlementDeterministicId(newDoc);
    const fakeDb = makeMockFirestore();

    mockRunTransaction.mockRejectedValueOnce(new Error('permission denied'));

    const result = await moveWorldEntitlement(fakeDb, {
      worldId: 'world1',
      fromId: oldId,
      toId: newId,
      document: newDoc,
      userId: 'user1',
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('permission denied');
  });

  it('Test 3d: unresolved source holderTeam blocks move', async () => {
    const oldDoc = makePickOwnershipDoc('LAL', 2026, 'LAL_2026_1st');
    const newDoc = makePickOwnershipDoc('LAL', 2027, 'LAL_2027_1st');
    const oldId = getEntitlementDeterministicId(oldDoc);
    const newId = getEntitlementDeterministicId(newDoc);
    const fakeDb = makeMockFirestore();

    mockResolveEntitlement.mockResolvedValueOnce(null);

    const result = await moveWorldEntitlement(fakeDb, {
      worldId: 'world1',
      fromId: oldId,
      toId: newId,
      document: newDoc,
      userId: 'user1',
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('unable to resolve source holderTeam');
    expect(mockRunTransaction).not.toHaveBeenCalled();
  });

  it('Test 3e: deterministic ID collision blocks move before transaction', async () => {
    const oldDoc = makePickOwnershipDoc('LAL', 2026, 'LAL_2026_1st');
    const newDoc = makePickOwnershipDoc('LAL', 2027, 'LAL_2027_1st');
    const oldId = getEntitlementDeterministicId(oldDoc);
    const newId = getEntitlementDeterministicId(newDoc);
    const fakeDb = makeMockFirestore();

    mockGetDoc.mockResolvedValueOnce({
      exists: () => true,
      id: newId,
      data: () => ({
        id: newId,
        identityKey: 'own|LAL|2027|1|different_pick',
      }),
    });
    mockAssertNoEntitlementIdCollision.mockImplementationOnce(() => {
      throw new MockEntitlementIdCollisionError(
        'Entitlement Move: ENTITLEMENT_ID_COLLISION'
      );
    });

    const result = await moveWorldEntitlement(fakeDb, {
      worldId: 'world1',
      fromId: oldId,
      toId: newId,
      document: newDoc,
      userId: 'user1',
    });

    expect(result.success).toBe(false);
    expect(result.errorType).toBe('ENTITLEMENT_ID_COLLISION');
    expect(result.error).toContain('ENTITLEMENT_ID_COLLISION');
    expect(mockRunTransaction).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// VACUUM TESTS — rekey + collision
// ═══════════════════════════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════════════════════════
// INTEGRATION: dedupeVacuumByIdentity safety net
// ═══════════════════════════════════════════════════════════════════════════════

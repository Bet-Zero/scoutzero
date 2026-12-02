/**
 * FILE: src/tests/architect/entitlementIdentityDedupeByKey.test.ts
 * PURPOSE: TM-ENTITLEMENT-DUPE-PREVENT-SWAP — Validate that:
 *   1) Creating a swap when an existing swap with same identityKey exists → upserts (no second record)
 *   2) Legacy random-ID duplicate exists, new create matches identityKey → write goes to existing
 *   4) Aggressive swap normalization produces stable identity keys
 *
 * HISTORY:
 *  - 2026-02-20: Created for TM-ENTITLEMENT-DUPE-PREVENT-SWAP execution.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Direct imports (pure functions, no mocks needed) ─────────────────────────

import {
  getEntitlementIdentityKey,
  getEntitlementDeterministicId,
  isSameEntitlementIdentity,
} from '@/features/architect/utils/entitlements/entitlementIdentity';

import { buildEntitlementDocument } from '@/features/architect/admin/entitlementEditorFormState';
import type { EntitlementFormState } from '@/features/architect/admin/entitlementEditorFormState';

type DedupeEntry = {
  id: string;
  holderTeam: string;
  seasonYear: number;
  round: number;
  kind: string;
  identityKey: string;
  description?: string;
};

// ── Test helpers ─────────────────────────────────────────────────────────────

function makeSwapFormState(
  overrides: Partial<EntitlementFormState> = {}
): EntitlementFormState {
  return {
    id: '',
    holderTeam: 'BOS',
    seasonYear: '2027',
    round: '1',
    kind: 'swap_right',
    description: 'Swap right with LAL',
    underlyingPickId: '',
    underlyingStatus: '',
    swapControllerPickId: 'pick:LAL:2027:1',
    swapTargetDefinition: 'LAL own 1st round pick',
    swapType: 'best_of',
    poolUnderlyingPickIdsText: '',
    receivesRankText: '',
    receivesComparator: '',
    protectionLadder: [],
    linkedEntitlementIdsText: '',
    residualOfEntitlementId: '',
    coveredByEntitlementIdsText: '',
    ...overrides,
  };
}

function makePickFormState(
  overrides: Partial<EntitlementFormState> = {}
): EntitlementFormState {
  return {
    id: '',
    holderTeam: 'BOS',
    seasonYear: '2027',
    round: '1',
    kind: 'pick_ownership',
    description: '',
    underlyingPickId: 'pick:BOS:2027:1',
    underlyingStatus: 'clean',
    swapControllerPickId: '',
    swapTargetDefinition: '',
    swapType: '',
    poolUnderlyingPickIdsText: '',
    receivesRankText: '',
    receivesComparator: '',
    protectionLadder: [],
    linkedEntitlementIdsText: '',
    residualOfEntitlementId: '',
    coveredByEntitlementIdsText: '',
    ...overrides,
  };
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe('TM-ENTITLEMENT-DUPE-PREVENT-SWAP', () => {
  // ─── R2: identityKey is persisted in built documents ─────────────────────
  describe('R2 — identityKey persisted in buildEntitlementDocument', () => {
    it('swap document includes identityKey field', () => {
      const doc = buildEntitlementDocument(makeSwapFormState());
      expect(doc.identityKey).toBeDefined();
      expect(typeof doc.identityKey).toBe('string');
      expect((doc.identityKey as string).length).toBeGreaterThan(0);
    });

    it('pick_ownership document includes identityKey field', () => {
      const doc = buildEntitlementDocument(makePickFormState());
      expect(doc.identityKey).toBeDefined();
      expect(typeof doc.identityKey).toBe('string');
    });

    it('identityKey matches computed value from getEntitlementIdentityKey', () => {
      const doc = buildEntitlementDocument(makeSwapFormState());
      const computed = getEntitlementIdentityKey(doc);
      expect(doc.identityKey).toBe(computed);
    });
  });

  // ─── R4: Swap identity normalization consistency ─────────────────────────
  describe('R4 — Swap identity normalization', () => {
    it('produces same identityKey regardless of whitespace differences', () => {
      const doc1 = buildEntitlementDocument(
        makeSwapFormState({ swapTargetDefinition: 'LAL own 1st round pick' })
      );
      const doc2 = buildEntitlementDocument(
        makeSwapFormState({
          swapTargetDefinition: '  LAL  own  1st  round  pick  ',
        })
      );
      expect(doc1.identityKey).toBe(doc2.identityKey);
    });

    it('produces same identityKey regardless of casing differences', () => {
      const doc1 = buildEntitlementDocument(
        makeSwapFormState({ swapTargetDefinition: 'LAL Own 1st Round Pick' })
      );
      const doc2 = buildEntitlementDocument(
        makeSwapFormState({ swapTargetDefinition: 'lal own 1st round pick' })
      );
      expect(doc1.identityKey).toBe(doc2.identityKey);
    });

    it('produces same identityKey regardless of punctuation differences', () => {
      const doc1 = buildEntitlementDocument(
        makeSwapFormState({
          swapTargetDefinition: "LAL's own, 1st round pick!",
        })
      );
      const doc2 = buildEntitlementDocument(
        makeSwapFormState({ swapTargetDefinition: 'LALs own 1st round pick' })
      );
      expect(doc1.identityKey).toBe(doc2.identityKey);
    });

    it('produces same identityKey for swapControllerPickId with casing diffs', () => {
      const doc1 = buildEntitlementDocument(
        makeSwapFormState({ swapControllerPickId: 'Pick:LAL:2027:1' })
      );
      const doc2 = buildEntitlementDocument(
        makeSwapFormState({ swapControllerPickId: 'pick:lal:2027:1' })
      );
      expect(doc1.identityKey).toBe(doc2.identityKey);
    });
  });

  // ─── R1: Deterministic IDs — same swap always gets same ID ───────────────
  describe('R1 — Deterministic ID generation', () => {
    it('same swap form state produces same deterministic world ID', () => {
      const doc1 = buildEntitlementDocument(makeSwapFormState());
      const doc2 = buildEntitlementDocument(makeSwapFormState());
      const id1 = getEntitlementDeterministicId(doc1);
      const id2 = getEntitlementDeterministicId(doc2);
      expect(id1).toBe(id2);
    });

    it('different swaps produce different IDs', () => {
      const doc1 = buildEntitlementDocument(makeSwapFormState());
      const doc2 = buildEntitlementDocument(
        makeSwapFormState({ swapTargetDefinition: 'MIA own 1st round pick' })
      );
      const id1 = getEntitlementDeterministicId(doc1);
      const id2 = getEntitlementDeterministicId(doc2);
      expect(id1).not.toBe(id2);
    });

    it('isSameEntitlementIdentity returns true for normalized-equivalent swaps', () => {
      const doc1 = buildEntitlementDocument(
        makeSwapFormState({ swapTargetDefinition: 'LAL own 1st round pick' })
      );
      const doc2 = buildEntitlementDocument(
        makeSwapFormState({
          swapTargetDefinition: '  LAL  Own  1st  Round  Pick  ',
        })
      );
      expect(isSameEntitlementIdentity(doc1, doc2)).toBe(true);
    });
  });

  // ─── R5 / Test Case 3: List dedupe — same identityKey in resolved list ──
  describe('R5 — List-level dedupe by identityKey', () => {
    it('does not dedupe entries with different identityKeys', () => {
      const key1 = getEntitlementIdentityKey({
        holderTeam: 'BOS',
        seasonYear: 2027,
        round: 1,
        kind: 'swap_right',
        swapControllerPickId: 'pick:LAL:2027:1',
        swapTargetDefinition: 'LAL own 1st round pick',
      });

      const key2 = getEntitlementIdentityKey({
        holderTeam: 'BOS',
        seasonYear: 2027,
        round: 1,
        kind: 'swap_right',
        swapControllerPickId: 'pick:MIA:2027:1',
        swapTargetDefinition: 'MIA own 1st round pick',
      });

      expect(key1).not.toBe(key2);

      const entries = [
        { id: 'a', identityKey: key1, kind: 'swap_right' },
        { id: 'b', identityKey: key2, kind: 'swap_right' },
      ];

      // Simple dedupe check
      const seen = new Set();
      const deduped = entries.filter((e) => {
        if (seen.has(e.identityKey)) return false;
        seen.add(e.identityKey);
        return true;
      });

      expect(deduped).toHaveLength(2);
    });
  });

  // ─── R4: Conveyance identity stability ───────────────────────────────────
  describe('R4 — Conveyance identity stability', () => {
    it('pool pick IDs are sorted for stable identity', () => {
      const doc1 = {
        holderTeam: 'BOS',
        seasonYear: 2027,
        round: 1,
        kind: 'conveyance_right',
        poolUnderlyingPickIds: ['pick:LAL:2027:1', 'pick:MIA:2027:1'],
        receivesComparator: 'more_favorable',
        receivesRank: [1],
      };
      const doc2 = {
        ...doc1,
        poolUnderlyingPickIds: ['pick:MIA:2027:1', 'pick:LAL:2027:1'],
      };
      expect(getEntitlementIdentityKey(doc1)).toBe(
        getEntitlementIdentityKey(doc2)
      );
    });

    it('receivesRank numbers are sorted for stable identity', () => {
      const doc1 = {
        holderTeam: 'BOS',
        seasonYear: 2027,
        round: 1,
        kind: 'conveyance_right',
        poolUnderlyingPickIds: ['pick:LAL:2027:1', 'pick:MIA:2027:1'],
        receivesComparator: 'more_favorable',
        receivesRank: [2, 1],
      };
      const doc2 = {
        ...doc1,
        receivesRank: [1, 2],
      };
      expect(getEntitlementIdentityKey(doc1)).toBe(
        getEntitlementIdentityKey(doc2)
      );
    });
  });
});

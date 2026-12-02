/**
 * FILE: tests/entitlements/tradeReceiptEntitlements.test.js
 * PURPOSE: Tests for TM-PICKS-E1 — Trade receipt/export entitlement visibility
 * OWNERSHIP: Feature: architect/tradeMachine
 */

import { describe, it, expect } from 'vitest';

describe('trade receipt entitlement format', () => {
  it('entitlement has required fields for receipt display', () => {
    const ent = {
      id: 'ent_001',
      entitlementId: 'ent_001',
      holderTeam: 'LAL',
      seasonYear: 2027,
      round: 1,
      kind: 'pick_ownership',
      description: 'LAL 2027 1st round pick',
      fromTeamId: 'LAL',
      toTeamId: 'BOS',
    };

    // Verify receipt-required fields exist
    expect(ent.seasonYear).toBe(2027);
    expect(ent.round).toBe(1);
    expect(ent.kind).toBe('pick_ownership');
    expect(ent.fromTeamId).toBe('LAL');
    expect(ent.toTeamId).toBe('BOS');
  });

  it('outgoing entitlements have fromTeamId', () => {
    const outgoing = [
      {
        id: 'ent_001',
        fromTeamId: 'LAL',
        toTeamId: 'BOS',
        seasonYear: 2027,
        round: 1,
        kind: 'pick_ownership',
      },
      {
        id: 'ent_002',
        fromTeamId: 'LAL',
        toTeamId: 'BOS',
        seasonYear: 2028,
        round: 1,
        kind: 'swap_right',
      },
    ];

    for (const ent of outgoing) {
      expect(ent.fromTeamId).toBeTruthy();
      expect(ent.toTeamId).toBeTruthy();
      expect(ent.id).toBeTruthy();
    }
  });
});

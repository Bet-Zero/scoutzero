import { describe, expect, it } from 'vitest';
import { deriveExceptionDelta } from '@/features/architect/comparison/exceptionDelta';

describe('saved trade exceptions in Compare', () => {
  const saved = {
    worldId: 'saved-world',
    teamCode: 'CHI',
    seasonId: '2026-27',
    tpeId: 'traded-player',
  };
  const created = { ...saved, type: 'TPE_CREATED', mutationId: 'trade-1', historyKey: 'new', amountCreated: 8_000_000 };
  const used = { ...saved, type: 'TPE_CONSUMED', mutationId: 'trade-2', historyKey: 'use', amountConsumed: 2_500_000, remainingAmountAfter: 5_500_000 };
  const input = {
    worldId: saved.worldId,
    teamCode: saved.teamCode,
    season: saved.seasonId,
    moves: [
      { operationId: 'trade-1', occurredAt: '2026-11-14T12:00:00.000Z' },
      { operationId: 'trade-2', occurredAt: '2026-11-15T12:00:00.000Z' },
    ],
    history: [created, used, used, { ...used, historyKey: 'discard', mutationId: 'unsaved' }],
    balances: [{ id: saved.tpeId, remainingAmount: 5_500_000, createdFrom: 'Prior trade' }],
  };

  it('shows each recorded move once and agrees with the saved exception balance', () => {
    expect(deriveExceptionDelta(input)).toMatchObject({
      status: 'available',
      entries: [{ kind: 'created', amount: 8_000_000 }, { kind: 'used', amount: 2_500_000 }],
      balances: [{ remaining: 5_500_000 }],
    });
  });

  it('requires the same world, team, season and committed operation and avoids inferred balances', () => {
    expect(deriveExceptionDelta({ ...input, worldId: 'copy' }).status).toBe('deferred');
    expect(deriveExceptionDelta({ ...input, teamCode: 'TOR' }).status).toBe('deferred');
    expect(deriveExceptionDelta({ ...input, season: '2027-28' }).status).toBe('deferred');
    expect(deriveExceptionDelta({ ...input, balances: [{ id: saved.tpeId, remainingAmount: 3_000_000 }] })).toMatchObject({
      status: 'available',
      balances: [{ remaining: null }],
    });
  });

  it('reconciles a same-trade draw, then follows later saved draws without counting the first one twice', () => {
    // A02.2 / A02.12: below the apron $8M sent gives $8.25M capacity;
    // the $8M acquired in that trade leaves $250k.
    const opening = {
      ...created, amountCreated: 8_250_000, createdFrom: 'Outgoing',
      createdSeason: 2026, expiresOn: '2027-11-12',
    };
    const balance = {
      id: saved.tpeId,
      createdFrom: 'Outgoing', createdSeason: 2026,
      createdOn: '2026-11-12T00:00:00.000Z', expiresOn: '2027-11-12T00:00:00.000Z',
      totalAmount: 8_250_000,
      usedAmount: 8_000_000,
      remainingAmount: 250_000,
      salaryMatchingPath: {
        path: 'STANDARD_TPE' as const, componentId: 'standard:out',
        preTradeSalary: 8_000_000, allowance: 250_000, acquiredSalary: 8_000_000,
        canonLeafIds: ['CBA2-A02.1', 'CBA2-A02.2', 'CBA2-A02.12'],
      },
    };
    const after = { ...input, history: [opening], balances: [balance] };
    expect(deriveExceptionDelta(after)).toMatchObject({
      entries: [{ kind: 'created', amount: 8_250_000, usedAtCreation: 8_000_000, occurredAt: '2026-11-12' }],
      balances: [{ remaining: 250_000 }],
    });
    const later = { ...balance, usedAmount: 8_200_000, remainingAmount: 50_000 };
    const consumed = { ...used, amountConsumed: 200_000, remainingAmountAfter: 50_000 };
    expect(deriveExceptionDelta({ ...after, balances: [later], history: [opening, consumed] })).toMatchObject({
      entries: [{ usedAtCreation: 8_000_000 }, { kind: 'used', amount: 200_000 }],
      balances: [{ remaining: 50_000 }],
    });
    for (const inconsistent of [
      { ...later, createdFrom: 'Other trade' },
      { ...later, createdSeason: 2025 },
      { ...later, expiresOn: '2027-11-14' },
      { ...later, salaryMatchingPath: { ...balance.salaryMatchingPath, acquiredSalary: 7_900_000 } },
      { ...later, salaryMatchingPath: { ...balance.salaryMatchingPath, preTradeSalary: 8_100_000, allowance: 150_000 } },
    ]) {
      expect(deriveExceptionDelta({
        ...after, history: [opening, consumed], balances: [inconsistent],
      })).toMatchObject({ balances: [{ remaining: null }] });
    }
    // A02.12 permits a zero allowance.
    expect(deriveExceptionDelta({
      ...after, history: [created],
      balances: [{
        ...balance, totalAmount: 8_000_000, remainingAmount: 0,
        salaryMatchingPath: { ...balance.salaryMatchingPath, allowance: 0 },
      }],
    })).toMatchObject({ entries: [{ usedAtCreation: 8_000_000 }], balances: [{ remaining: 0 }] });
    for (const balances of [
      [later], [balance, balance], [{ ...balance, usedAmount: 7_990_000 }],
      [{ ...balance, salaryMatchingPath: { ...balance.salaryMatchingPath, allowance: 0 } }],
      [{ ...balance, salaryMatchingPath: { ...balance.salaryMatchingPath, acquiredSalary: 9_000_000 } }],
      [{ ...balance, salaryMatchingPath: undefined }],
    ]) {
      expect(deriveExceptionDelta({ ...after, balances })).toMatchObject({ balances: [{ remaining: null }] });
    }
  });
});

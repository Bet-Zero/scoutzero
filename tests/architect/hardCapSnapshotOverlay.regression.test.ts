/**
 * Hard-cap overlay regression — a team is hard-capped ONLY after a triggering
 * transaction, never merely because its salary sits in an apron band.
 *
 * Reproduces the real 2025-26 Lakers shape that falsely reported
 * "hard-capped at the first apron": hardCapLevel 'firstApron' (a band label
 * from SalarySwish) with NO trigger and both apron-triggered flags false.
 *
 * @file tests/architect/hardCapSnapshotOverlay.regression.test.ts
 */

import { describe, it, expect } from 'vitest';
import { resolveHardCapSnapshotOverlay } from '@/features/architect/utils/capTotals/hardCapSnapshotOverlay';

const lakersTotals = {
  totalCapAllocations: 211399497,
  firstApron: 195945000,
  secondApron: 207824000,
};

describe('resolveHardCapSnapshotOverlay — band label is not a hard cap', () => {
  it('does NOT hard-cap the Lakers from a "firstApron" band descriptor alone', () => {
    const teamCapSheet = {
      hardCapLevel: 'firstApron', // SalarySwish band label
      totals: {
        hardCapLevel: 'firstApron',
        hardCapDetail: '1st Apron',
        firstApronTriggered: false,
        secondApronTriggered: false,
        // no isHardCapped, no hardCapped, no hardCapTriggeredBy
      },
    };

    const result = resolveHardCapSnapshotOverlay(teamCapSheet, lakersTotals);

    expect(result.isHardCapped).toBe(false);
    expect(result.hardCapLevel).toBeNull();
  });

  it('DOES hard-cap once a triggering transaction is recorded (NT-MLE)', () => {
    const teamCapSheet = {
      hardCapLevel: 'firstApron',
      hardCapped: 1,
      hardCapTriggeredBy: 'Non-Taxpayer MLE',
      totals: { hardCapLevel: 'firstApron' },
    };

    const result = resolveHardCapSnapshotOverlay(teamCapSheet, lakersTotals);

    expect(result.isHardCapped).toBe(true);
    expect(result.hardCapLevel).toBe('firstApron');
  });

  it('keeps a triggered second-apron ceiling across repeated salary recomputations', () => {
    const books = { firstApron: 209_015_000, secondApron: 221_686_000, apronTeamSalary: 217_225_506 };
    const team = { hardCapped: true, hardCapLevel: 'secondApron' };
    const prior = { hardCapLevel: 'firstApron', hardCapDetail: '1st Apron' };
    const first = resolveHardCapSnapshotOverlay({ ...team, totals: prior }, books);
    expect(first).toMatchObject({
      isHardCapped: true, hardCapLevel: 'secondApron', hardCapRoom: 4_460_494,
    });
    expect(first.hardCapDetail).not.toBe('1st Apron');
    expect(resolveHardCapSnapshotOverlay({ ...team, totals: { ...first } }, books)).toEqual(first);
  });

  it('keeps the first-apron limit for an explicit trigger or an ambiguous flag', () => {
    const books = { ...lakersTotals, apronTeamSalary: 200_000_000 };
    for (const team of [
      { hardCapped: 1, hardCapLevel: 'secondApron' },
      { hardCapped: true },
      { hardCapped: true, totals: { hardCapLevel: 'secondApron' } },
    ]) {
      expect(resolveHardCapSnapshotOverlay(team, books)).toMatchObject({
        isHardCapped: true, hardCapLevel: 'firstApron', hardCapRoom: -4_055_000,
      });
    }
  });

  it('respects an explicit canonical isHardCapped flag', () => {
    const teamCapSheet = {
      totals: { isHardCapped: true, hardCapLevel: 'secondApron' },
    };

    const result = resolveHardCapSnapshotOverlay(teamCapSheet, lakersTotals);

    expect(result.isHardCapped).toBe(true);
    expect(result.hardCapLevel).toBe('secondApron');
  });
});

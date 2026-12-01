/**
 * A World or Sandbox moved forward within its season keeps trading from the
 * same immutable draft baseline: custody may be recorded on any date from the
 * baseline's own date through the end of its Salary Cap Year, in order.
 */
import { describe, expect, it } from 'vitest';
import fixture from '../../functions/src/architect/fixtures/governedDraftWorld.json';
import {
  governedDraftHolders,
  isDraftBaselineScenarioDate,
  validateGovernedDraftBaseline,
} from '@/features/architect/utils/governedDraftWorld.baseline';
import { governedDraftAsset } from '@/features/architect/utils/draftReview/connectedRights';

// The fixture baseline is dated June 5, 2026 (2025-26 Salary Cap Year).
const baseline = validateGovernedDraftBaseline(structuredClone(fixture));
const { holders } = governedDraftHolders(baseline, []);
const tradable = Object.keys(holders).filter(
  (id) => governedDraftAsset(baseline, id) && holders[id] === 'BOS'
);
const move = (operationId: string, asOfDate: string, index = 0) => ({
  operationId,
  asOfDate,
  movements: [{ entitlementId: tradable[index], fromTeam: 'BOS', toTeam: 'MIA' }],
});

describe('draft baseline scenario dates', () => {
  it('accepts the baseline date and later dates in the same Salary Cap Year', () => {
    expect(baseline.asOf.slice(0, 10)).toBe('2026-06-05');
    expect(isDraftBaselineScenarioDate(baseline, '2026-06-05')).toBe(true);
    expect(isDraftBaselineScenarioDate(baseline, '2026-06-30')).toBe(true);
    expect(isDraftBaselineScenarioDate(baseline, '2026-06-04')).toBe(false);
    expect(isDraftBaselineScenarioDate(baseline, '2026-07-01')).toBe(false);
    expect(isDraftBaselineScenarioDate(baseline, null)).toBe(false);
  });

  it('replays custody recorded on later dates, in order', () => {
    expect(tradable.length).toBeGreaterThan(1);
    const replay = governedDraftHolders(baseline, [
      move('first', '2026-06-05', 0),
      move('second', '2026-06-20', 1),
    ]);
    expect(replay.holders[tradable[0]]).toBe('MIA');
    expect(replay.holders[tradable[1]]).toBe('MIA');
  });

  it('refuses custody dated backward, before the baseline or in another season', () => {
    const unsupported = /unsupported date/;
    expect(() =>
      governedDraftHolders(baseline, [
        move('first', '2026-06-20', 0),
        move('second', '2026-06-10', 1),
      ])
    ).toThrow(unsupported);
    expect(() =>
      governedDraftHolders(baseline, [move('early', '2026-06-04')])
    ).toThrow(unsupported);
    expect(() =>
      governedDraftHolders(baseline, [move('next', '2026-07-01')])
    ).toThrow(unsupported);
  });
});

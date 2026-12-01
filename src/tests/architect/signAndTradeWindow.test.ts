import { describe, expect, it } from 'vitest';
import {
  formatCalendarDate,
  resolveSignAndTradeWindow,
} from '@/features/architect/utils/tradeMachine/signAndTrade/signAndTradeWindow';

// Canon 12.8: a sign-and-trade must be completed before the regular season.
// Governed calendar: 2025-26 opened Oct 21, 2025; 2026-27 opened Oct 20, 2026.
describe('resolveSignAndTradeWindow', () => {
  const at = (actionDate: string | null) =>
    resolveSignAndTradeWindow({ actionDate, teamCode: 'MIA' });

  it('is open in the offseason and the day before the opening', () => {
    expect(at('2026-07-15')).toEqual({ state: 'open' });
    expect(at('2026-10-19')).toEqual({ state: 'open' });
  });

  it('is closed from the opening day on, with the dates in the reason', () => {
    expect(at('2026-10-20')).toMatchObject({
      state: 'closed',
      regularSeasonOpening: '2026-10-20',
    });
    expect(at('2026-11-14')).toEqual({
      state: 'closed',
      regularSeasonOpening: '2026-10-20',
      reason:
        'Sign-and-trades are closed on Nov 14, 2026. A sign-and-trade must be ' +
        'completed before the regular season opens, and the 2026-27 regular ' +
        'season opened Oct 20, 2026.',
    });
  });

  it('reads the Salary Cap Year that holds the date', () => {
    // March 2026 is still the 2025-26 Salary Cap Year.
    expect(at('2026-03-01')).toMatchObject({
      state: 'closed',
      regularSeasonOpening: '2025-10-21',
    });
  });

  it('accepts a full timestamp and uses its calendar day', () => {
    expect(at('2026-11-14T09:28:06.158Z')).toMatchObject({ state: 'closed' });
  });

  it('is unknown without a date, a team, or a governed calendar', () => {
    expect(at(null)).toEqual({ state: 'unknown' });
    expect(at('not a date')).toEqual({ state: 'unknown' });
    expect(
      resolveSignAndTradeWindow({ actionDate: '2026-11-14', teamCode: '' })
    ).toEqual({ state: 'unknown' });
    // No 2027-28 calendar is registered.
    expect(at('2027-11-14')).toEqual({ state: 'unknown' });
  });

  it('formats calendar dates without a time-zone shift', () => {
    expect(formatCalendarDate('2026-10-20')).toBe('Oct 20, 2026');
    expect(formatCalendarDate('2027-01-01')).toBe('Jan 1, 2027');
  });
});

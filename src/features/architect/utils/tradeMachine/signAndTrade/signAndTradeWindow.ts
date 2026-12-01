/**
 * Whether a sign-and-trade can happen on a scenario's action date.
 *
 * A sign-and-trade must be completed before the Regular Season opens (Canon
 * 12.8). The opening date comes from the governed season calendar, the same
 * record the governed sign-and-trade route checks before it commits. Sandbox
 * and saved Worlds share this answer, so a closed window is explained the
 * same way in both instead of looking like a missing feature.
 */
import { resolveGovernedSeasonEnvelope } from '@/features/architect/utils/governedSeason/governedSeasonEnvelope';

export type SignAndTradeWindow =
  | { readonly state: 'open' }
  | {
      readonly state: 'closed';
      readonly regularSeasonOpening: string;
      readonly reason: string;
    }
  /** No action date, or no governed calendar for it: the route decides. */
  | { readonly state: 'unknown' };

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** "2026-10-20" → "Oct 20, 2026". */
export function formatCalendarDate(date: string): string {
  const match = DATE_ONLY.exec(date);
  if (!match) return date;
  const month = MONTHS[Number(match[2]) - 1];
  return month ? `${month} ${Number(match[3])}, ${match[1]}` : date;
}

/** End year of the Salary Cap Year (July 1 – June 30) holding a date. */
function salaryCapYearOf(date: string): number {
  const year = Number(date.slice(0, 4));
  return Number(date.slice(5, 7)) >= 7 ? year + 1 : year;
}

export function resolveSignAndTradeWindow({
  actionDate,
  teamCode,
}: {
  actionDate: string | null | undefined;
  teamCode: string | null | undefined;
}): SignAndTradeWindow {
  const date = typeof actionDate === 'string' ? actionDate.slice(0, 10) : '';
  const team = typeof teamCode === 'string' ? teamCode.trim() : '';
  if (!DATE_ONLY.test(date) || !team) return { state: 'unknown' };

  const salaryCapYear = salaryCapYearOf(date);
  const envelope = resolveGovernedSeasonEnvelope({
    // Midday Eastern keeps the calendar day unchanged in the governing zone.
    asOfDate: `${date}T12:00:00-05:00`,
    salaryCapYear,
    requiredAuthority: 'official',
    team: { teamId: team, teamCode: team },
  });
  const opening = envelope.calendar.regularSeasonOpening?.value;
  if (!opening || !DATE_ONLY.test(opening)) return { state: 'unknown' };
  if (date < opening) return { state: 'open' };

  const season = `${salaryCapYear - 1}-${String(salaryCapYear % 100).padStart(2, '0')}`;
  return {
    state: 'closed',
    regularSeasonOpening: opening,
    reason:
      `Sign-and-trades are closed on ${formatCalendarDate(date)}. ` +
      `A sign-and-trade must be completed before the regular season opens, ` +
      `and the ${season} regular season opened ${formatCalendarDate(opening)}.`,
  };
}

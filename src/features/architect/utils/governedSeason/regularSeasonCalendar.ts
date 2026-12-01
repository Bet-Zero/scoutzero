/**
 * The governed Regular Season opening and closing dates for the Salary Cap
 * Year that holds a calendar date, from the official season calendar.
 */
import { resolveGovernedSeasonEnvelope } from './governedSeasonEnvelope';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** End year of the Salary Cap Year (July 1 – June 30) holding a date. */
export function salaryCapYearOfDate(date: string): number {
  const year = Number(date.slice(0, 4));
  return Number(date.slice(5, 7)) >= 7 ? year + 1 : year;
}

export type RegularSeasonCalendar = {
  salaryCapYear: number;
  opening: string;
  closing: string;
};

/** Null when the date is not a calendar date or no official calendar exists. */
export function resolveRegularSeasonCalendar(
  actionDate: string | null | undefined,
  teamCode: string | null | undefined
): RegularSeasonCalendar | null {
  const date = typeof actionDate === 'string' ? actionDate.slice(0, 10) : '';
  const team = typeof teamCode === 'string' ? teamCode.trim() : '';
  if (!DATE_ONLY.test(date) || !team) return null;
  const salaryCapYear = salaryCapYearOfDate(date);
  const envelope = resolveGovernedSeasonEnvelope({
    // Midday Eastern keeps the calendar day unchanged in the governing zone.
    asOfDate: `${date}T12:00:00-05:00`,
    salaryCapYear,
    requiredAuthority: 'official',
    team: { teamId: team, teamCode: team },
  });
  const opening = envelope.calendar.regularSeasonOpening?.value;
  const closing = envelope.calendar.regularSeasonClosing?.value;
  if (!opening || !closing || !DATE_ONLY.test(opening) || !DATE_ONLY.test(closing))
    return null;
  return { salaryCapYear, opening, closing };
}

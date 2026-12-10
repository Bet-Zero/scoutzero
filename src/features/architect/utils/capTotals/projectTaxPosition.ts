import type { SalaryBooksSnapshot } from '@/schemas/salaryBooks';
import { resolveGovernedSeasonEnvelope } from '@/features/architect/utils/governedSeason/governedSeasonEnvelope';

/**
 * The day Tax Salary is measured (the last Regular Season game, CBA2-C08.1),
 * while that day is still ahead and the book is not yet complete. Null once
 * it has passed, when the book is complete, or when the date is not recorded.
 */
export function taxSalaryMeasuredOn(books: SalaryBooksSnapshot): string | null {
  if (!books.context || books.ledgers.taxSalary.status === 'complete') return null;
  const { asOfDate, salaryCapYear, teamId } = books.context;
  const { calendar } = resolveGovernedSeasonEnvelope({
    asOfDate,
    salaryCapYear,
    team: { teamId },
    requiredAuthority: 'official',
  });
  const close = calendar.regularSeasonClosing?.value;
  return close && asOfDate.slice(0, 10) < close ? close : null;
}

/**
 * The same rule for screens: null instead of an error when the books or the
 * season calendar can't be read, so a display never breaks on it.
 */
export function taxSalaryMeasuredOnForDisplay(
  books: SalaryBooksSnapshot | null | undefined
): string | null {
  if (!books) return null;
  try {
    return taxSalaryMeasuredOn(books);
  } catch {
    return null;
  }
}

/** "Apr 11, 2027" for a YYYY-MM-DD date. */
export function taxSalaryMeasuredDateLabel(date: string): string {
  const day = new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
  return day;
}

/**
 * CBA2-C08.1 starts the final book at the last regular-season game's tipoff.
 * Before that date, compare today's complete Team Salary to the official Tax
 * Level under a fixed-payroll assumption, before any Tax Salary adjustments.
 */
export function projectTaxPosition(books: SalaryBooksSnapshot) {
  if (
    !books.context ||
    books.ledgers.teamSalary.status !== 'complete' ||
    books.ledgers.taxSalary.status === 'complete'
  ) return null;

  const { asOfDate, salaryCapYear, teamId } = books.context;
  const date = asOfDate.slice(0, 10);
  const { calendar, systemLevels } = resolveGovernedSeasonEnvelope({
    asOfDate,
    salaryCapYear,
    team: { teamId },
    requiredAuthority: 'official',
  });
  const regularSeasonClose = calendar.regularSeasonClosing?.value;
  const taxLevel = systemLevels['tax-level'].amount;
  if (!regularSeasonClose || date >= regularSeasonClose || taxLevel === null) {
    return null;
  }

  return {
    date,
    teamSalary: books.ledgers.teamSalary.total,
    distanceFromTaxLevel: books.ledgers.teamSalary.total - taxLevel,
  };
}

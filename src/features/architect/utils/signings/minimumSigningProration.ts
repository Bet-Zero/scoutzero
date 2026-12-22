import { readArchitectRecord } from '../architectFirestoreBoundary';
import { minimumAnnualSalaryScale } from '../governedSeason/minimumAnnualSalaryScale';
import {
  CANON_GOVERNED_SEASON_REGISTRY,
  governingCalendarDate,
  isDateOnlyWithinSalaryCapYear,
} from '@/features/architect/utils/governedSeason';

const DAY_MS = 86_400_000;

/** Inclusive date-only day counts under CBA2-C13.23. */
export function minimumSigningSeasonDays(
  worldDate: unknown,
  salaryCapYear: number
) {
  const date = governingCalendarDate(worldDate);
  if (!date || !isDateOnlyWithinSalaryCapYear(date, salaryCapYear)) return null;
  const calendar = CANON_GOVERNED_SEASON_REGISTRY.calendars.find(
    (entry) =>
      entry.salaryCapYear === salaryCapYear && entry.authority === 'official'
  );
  const opening = calendar?.regularSeasonOpening.value;
  const closing = calendar?.regularSeasonClosing.value;
  if (!opening || !closing || date > closing) return null;
  const total = (Date.parse(closing) - Date.parse(opening)) / DAY_MS + 1;
  const remaining =
    (Date.parse(closing) - Date.parse(date < opening ? opening : date)) /
      DAY_MS +
    1;
  return { date, total, remaining, inRegularSeason: date >= opening };
}

/** Express CBA2-C13.23 in the existing whole-dollar Contract representation. */
export function prorateSigningMinimum(
  annualMinimum: number,
  days: ReturnType<typeof minimumSigningSeasonDays>
): number {
  return days
    ? Math.round((annualMinimum * days.remaining) / days.total)
    : annualMinimum;
}

/** Keep an explicit league count (including zero or unresolved) ahead of older bio data. */
export function signingServiceYears(player: unknown): number | null {
  const row = readArchitectRecord(player);
  const bio = readArchitectRecord(row?.bio);
  const value =
    bio?.yearsOfService !== undefined
      ? bio.yearsOfService
      : row?.yearsOfService !== undefined
        ? row.yearsOfService
        : (bio?.experience ??
          bio?.yearsExperience ??
          row?.yearsPro ??
          row?.years_of_service ??
          row?.experience ??
          bio?.['Years Pro'] ??
          row?.['Years Pro']);
  const years =
    typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return typeof years === 'number' && Number.isSafeInteger(years) && years >= 0
    ? years
    : null;
}

export const SERVICE_NEEDED =
  'Verified years of service are needed to determine the minimum salary.';

/** C19.20, S01.5/.7. Only year one is partial. Use the start-year table's
 * later columns with one more service year for each full season. */
export function futureSigningMinimums(
  days: ReturnType<typeof minimumSigningSeasonDays>,
  salaryCapYear: number,
  annualMinimum: number
): number[] | undefined {
  if (!days || days.remaining === days.total) return undefined;
  const scale = minimumAnnualSalaryScale(salaryCapYear);
  // The rights history supplies the annual minimum even on a hold-only row.
  const service = scale?.findIndex((row) => row[0] === annualMinimum);
  if (!scale || service === undefined || service < 0) return [];
  return [1, 2, 3, 4].map((year) => scale[Math.min(10, service + year)][year]);
}

export function futureSigningMinimumIssue(
  salaries: readonly unknown[],
  minimums: readonly number[] | undefined
): string | null {
  if (!minimums) return null;
  for (let index = 1; index < salaries.length; index++) {
    const minimum = minimums[index - 1];
    if (!minimum)
      return 'The full-season minimum for later contract years needs verified service and salary tables.';
    const salary = salaries[index];
    if (typeof salary !== 'number' || salary < minimum) {
      return (
        'Year ' +
        (index + 1) +
        ' salary must be at least $' +
        minimum.toLocaleString('en-US') +
        '.'
      );
    }
  }
  return null;
}

/** The dated floor applies only to ordinary standard contracts (C19.13–.15). */
export function isOrdinaryStandardContract(contract: unknown): boolean {
  const row = readArchitectRecord(contract);
  const kind = String(row?.contractType ?? '')
    .trim()
    .toLowerCase();
  return (
    (!kind || kind === 'standard') &&
    !row?.rfaOfferSheet &&
    !row?.signAndTrade &&
    !row?.isRookieScale
  );
}

/** C05.1–.2 depend on the one-season terms, even if a different
 * exception was used. A plain non-minimum offer has no reimbursement. */
export function datedMinimumContract(
  contract: unknown,
  service: number | null,
  days: ReturnType<typeof minimumSigningSeasonDays>,
  salaryCapYear: number
): { salary: number; charge: number } | null {
  if (
    !days?.inRegularSeason ||
    service === null ||
    !Number.isSafeInteger(service) ||
    service < 0 ||
    !isOrdinaryStandardContract(contract)
  )
    return null;
  const record = readArchitectRecord(contract);
  const rows = record?.salariesByYear;
  if (!Array.isArray(rows) || rows.length !== 1) return null;
  const row = readArchitectRecord(rows[0]);
  const incentives = readArchitectRecord(row?.incentives);
  if (
    incentives?.likely ||
    incentives?.unlikely ||
    record?.signingBonus ||
    record?.tradeKicker
  )
    return null;
  const scale = minimumAnnualSalaryScale(salaryCapYear);
  if (!scale) return null;
  const salary = prorateSigningMinimum(scale[Math.min(service, 10)][0], days);
  if (row?.salary !== salary) return null;
  return {
    salary,
    charge: prorateSigningMinimum(scale[Math.min(service, 2)][0], days),
  };
}

export function datedSigningIssue(
  contract: unknown,
  service: number | null,
  days: ReturnType<typeof minimumSigningSeasonDays>,
  salaryCapYear: number
): string | null {
  if (!days?.inRegularSeason || !isOrdinaryStandardContract(contract))
    return null;
  if (service === null) return SERVICE_NEEDED;
  const rows = readArchitectRecord(contract)?.salariesByYear;
  if (!Array.isArray(rows) || !rows.length) return null;
  const scale = minimumAnnualSalaryScale(salaryCapYear);
  const annual = scale?.[Math.min(service, 10)]?.[0];
  if (!annual)
    return 'The salary table for this signing season is unavailable.';
  const salaries = rows.map((row) => readArchitectRecord(row)?.salary);
  const minimum = prorateSigningMinimum(annual, days);
  if (typeof salaries[0] === 'number' && salaries[0] < minimum) {
    return (
      'First-year salary is below the applicable minimum of $' +
      minimum.toLocaleString('en-US') +
      '.'
    );
  }
  const futureIssue = futureSigningMinimumIssue(
    salaries,
    futureSigningMinimums(days, salaryCapYear, annual)
  );
  if (futureIssue) return futureIssue;
  const reimbursed = datedMinimumContract(
    contract,
    service,
    days,
    salaryCapYear
  );
  for (const [index, raw] of rows.entries()) {
    const row = readArchitectRecord(raw);
    if (typeof row?.salary !== 'number' || typeof row.capHit !== 'number')
      continue;
    const charge = reimbursed?.charge ?? row.salary;
    // A plain salary row has no unexplained premium or discount (C01.1).
    // Preserve the separate treatment of documented likely performance bonuses.
    const likely = readArchitectRecord(row.incentives)?.likely;
    const withBonus = !reimbursed && typeof likely === 'number' && likely > 0 &&
      Number.isSafeInteger(likely) && row.capHit === charge + likely;
    if (row.capHit !== charge && !withBonus) {
      return (
        'Year ' +
        (index + 1) +
        ' cap hit does not match the required salary charge of $' +
        charge.toLocaleString('en-US') +
        '.'
      );
    }
  }
  return null;
}

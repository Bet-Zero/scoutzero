/**
 * Minimum Annual Salary Scale (CBA2-S01.7). Owner said in chat (2026-12-12):
 * add the official 2026-27 minimum-salary table as an approved record.
 *
 * CBA I §1(jj) (SRC2-001, printed p. 9): the 2023-24 scale is the Baseline
 * Minimum Annual Salary Scale (Exhibit C, printed p. C-1) grown by the Salary
 * Cap increase from 2022-23 to 2023-24; each later scale is the prior one grown
 * by that year's Salary Cap increase.
 *
 * Inputs, all official:
 * - Exhibit C baseline: SRC2-001, printed p. C-1.
 * - 2022-23 Salary Cap $123.655 million: SRC2-001 VII §2(a), printed p. 172.
 *   The figure appears inside the CBA's worked apron example, so it is used
 *   only as the 2022-23 starting point of this chain.
 * - 2023-24 and later Salary Caps: the governed season registry.
 *
 * Rounding: the CBA does not state it. Each year's scale is rounded to the
 * whole dollar before the next increase (labeled SIMULATION assumption
 * minimum-scale-yearly-rounding). That reproduces the 2023-24 zero-YOS amount
 * ($1,119,563) and the 2026-27 two-YOS amount ($2,449,421) recorded in the
 * retained contract data; rounding only at the end does not.
 */
import { CANON_GOVERNED_SEASON_REGISTRY } from './canonGovernedSeasonRegistry';

export const MINIMUM_SCALE_ROUNDING_ASSUMPTION_ID =
  'minimum-scale-yearly-rounding';

/** Exhibit C, printed p. C-1: rows are Years of Service 0-9 and 10+. */
export const BASELINE_MINIMUM_ANNUAL_SALARY_SCALE: readonly (readonly number[])[] =
  Object.freeze([
    [1_017_781],
    [1_637_966, 1_719_864],
    [1_836_090, 1_927_896, 2_019_699],
    [1_902_133, 1_997_238, 2_092_344, 2_187_451],
    [1_968_175, 2_066_585, 2_164_993, 2_263_403, 2_361_812],
    [2_133_278, 2_239_943, 2_346_606, 2_453_270, 2_559_934],
    [2_298_385, 2_413_304, 2_528_221, 2_643_140, 2_758_060],
    [2_463_490, 2_586_665, 2_709_839, 2_833_013, 2_956_189],
    [2_628_597, 2_760_026, 2_891_458, 3_022_889, 3_154_319],
    [2_641_682, 2_773_765, 2_905_850, 3_037_934, 3_170_018],
    [2_905_851, 3_051_144, 3_196_438, 3_341_730, 3_487_023],
  ]);

/** SRC2-001 VII §2(a), printed p. 172: "the 2022-23 Salary Cap of $123.655 million". */
export const SALARY_CAP_2022_23 = 123_655_000;
const FIRST_SCALE_YEAR = 2024;

function governedSalaryCap(salaryCapYear: number): number | null {
  if (salaryCapYear === FIRST_SCALE_YEAR - 1) return SALARY_CAP_2022_23;
  const records = CANON_GOVERNED_SEASON_REGISTRY.systemLevels.filter(
    (record) =>
      record.levelId === 'salary-cap' &&
      record.salaryCapYear === salaryCapYear &&
      record.authority === 'official' &&
      record.recordStatus === 'current'
  );
  return records.length === 1 ? records[0].amount : null;
}

/** Grows an amount by one year's Salary Cap ratio, rounded to the dollar. */
function grow(amount: number, from: number, to: number): number {
  // Exact integer arithmetic: amounts and caps are whole dollars.
  const numerator = BigInt(amount) * BigInt(to);
  const denominator = BigInt(from);
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  return Number(remainder * 2n >= denominator ? quotient + 1n : quotient);
}

/**
 * The Minimum Annual Salary Scale for a Salary Cap Year (2024 = 2023-24), or
 * null when a Salary Cap in the chain is not governed.
 */
export function minimumAnnualSalaryScale(
  salaryCapYear: number
): readonly (readonly number[])[] | null {
  if (!Number.isInteger(salaryCapYear) || salaryCapYear < FIRST_SCALE_YEAR) {
    return null;
  }
  let scale = BASELINE_MINIMUM_ANNUAL_SALARY_SCALE.map((row) => [...row]);
  for (let year = FIRST_SCALE_YEAR; year <= salaryCapYear; year += 1) {
    const from = governedSalaryCap(year - 1);
    const to = governedSalaryCap(year);
    if (from === null || to === null) return null;
    scale = scale.map((row) => row.map((amount) => grow(amount, from, to)));
  }
  return Object.freeze(scale.map((row) => Object.freeze(row)));
}

/** The applicable Year-1 minimum for a player's Years of Service. */
export function firstYearMinimum(
  scale: readonly (readonly number[])[],
  yearsOfService: number
): number {
  return scale[Math.min(10, Math.max(0, yearsOfService))][0];
}

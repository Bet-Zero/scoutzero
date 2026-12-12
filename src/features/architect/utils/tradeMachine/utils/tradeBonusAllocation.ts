/**
 * Trade bonus (UPC Exhibit 4 "trade kicker") for an ordinary first trade.
 *
 * Canon (CBA2-A04):
 * - A04.13 / A04.1: the bonus is a stated percentage, at most 15%, of the
 *   A04.16 basis: Base Compensation remaining to be earned at the trade,
 *   excluding Base Compensation in an Option Year not yet exercised.
 * - A04.2 / A04.18: payable only on the first trade of the Contract, once.
 * - A04.3 / A04.22 / A04.23: allocated over the then-current and remaining
 *   Salary Cap Years in proportion to the protected percentage of each year's
 *   Base Compensation; with no protection, all of it goes to the trade year.
 * - A04.9 / A04.38: if trade-year Salary plus Unlikely Bonuses would exceed the
 *   maximum, the trade-year allocation is reduced to fit, and the bonus paid is
 *   the sum of the resulting allocations.
 * - A04.8 / A04.15: the trade-year allocation raises the player's Salary for
 *   the receiving team.
 *
 * Named SIMULATION assumptions:
 * - regular-season-daily-earning: current-season Base Compensation is earned
 *   evenly over Regular Season days (the league's day-proration pattern,
 *   e.g. CBA2-C19.16); the Canon has no leaf for earnings to date.
 * - trade-bonus-not-waived: the player takes the full bonus unless the trade
 *   enters a waiver (CBA2-A04.5, tradeBonusWaiver.ts).
 * - trade-bonus-prior-trade: a Contract signed by a different team than the
 *   one holding it was traded before, so its bonus was already payable.
 *
 * - extension-trade-bonus-original-term: a signed Extension still to start
 *   that records no trade bonus leaves the original bonus off its years, so
 *   only the original term counts (A04.11, A04.24). Owner said in chat
 *   (2026-12-12): this assumption is approved.
 *
 * A signed Extension still to start that carries a trade bonus, when the
 * bonus is payable on this trade (it adds a bonus to a Contract without one,
 * payable on the first trade after the Extension, A04.19; or it keeps the
 * Contract's own bonus, A04.25): the basis and allocation take in the
 * Extension's Base Compensation as stated (A04.25), a recorded Salary-Cap
 * percentage at 4.5% yearly Cap growth (A04.26), and a first extended Season
 * over the maximum stays needs-input (A04.27). A Rookie Scale trade year is
 * limited to 120% of its Rookie Scale Amount (A04.4).
 *
 * Cases outside these paths stay needs-input: Early Termination Options
 * (A04.21), sign-and-trade Contracts (A04.17), a Rookie Scale Contract
 * without a collected Rookie Scale Amount, and the maximum test for a
 * contracted Salary-Cap percentage (Higher Max, Designated or Rookie Scale
 * Extension) under ten Years of Service when it cannot be read.
 */
import type {
  ContractSalaryTerm,
  GovernedContractState,
} from '@/schemas/governedContractState';
import {
  toEndYear,
  toSeasonCode,
} from '@/features/architect/utils/seasonFormat';

/** Original-term branch for a signed Extension still to start. */
export const EXTENSION_ORIGINAL_TERM_LEAVES = Object.freeze([
  'CBA2-A04.11',
  'CBA2-A04.24',
]);

/** Extension-spanning branch: the bonus also covers the Extension's years. */
export const EXTENSION_SPANNING_LEAVES = Object.freeze([
  'CBA2-A04.25',
  'CBA2-A04.26',
  'CBA2-A04.27',
]);

/** CBA2-A04.26: assumed yearly Salary Cap growth through the first extended year. */
const EXTENSION_CAP_GROWTH = 1.045;

export const TRADE_BONUS_LEAVES = Object.freeze([
  'CBA2-A04.1',
  'CBA2-A04.2',
  'CBA2-A04.3',
  'CBA2-A04.8',
  'CBA2-A04.9',
  'CBA2-A04.13',
  'CBA2-A04.15',
  'CBA2-A04.16',
  'CBA2-A04.18',
  'CBA2-A04.22',
  'CBA2-A04.23',
]);

export type TradeBonusAllocation =
  | { status: 'none'; assumptionIds: string[] }
  | { status: 'needs-input'; reasons: string[] }
  | {
      status: 'ready';
      percent: number;
      calculationBasis: number;
      statedBonus: number;
      allocations: Array<{ season: string; amount: number }>;
      tradeYearAllocation: number;
      maximumReduction: number;
      /** A04.22 protected-share weight of each remaining Season. */
      allocationWeights: Array<{ season: string; weight: number }>;
      /**
       * Most the trade-year allocation may be under the A04.9 maximum, or
       * null when the test did not apply.
       */
      tradeYearRoom: number | null;
      assumptionIds: string[];
      /** Leaves beyond TRADE_BONUS_LEAVES this result relied on. */
      canonLeafIds: string[];
      /**
       * The signed Extension still to start whose Seasons the bonus also
       * covers (CBA2-A04.25), when it does.
       */
      spanningExtension?: Terms;
    };

/**
 * CBA2-A04.3 / A04.22 / A04.23 allocation of a bonus in whole dollars, then
 * the CBA2-A04.9 trade-year limit. The trade year takes any rounding
 * remainder; with no protection, all of it goes to the trade year.
 */
export function allocateTradeBonus(
  bonus: number,
  weights: ReadonlyArray<{ season: string; weight: number }>,
  tradeSeason: string,
  tradeYearRoom: number | null
): {
  allocations: Array<{ season: string; amount: number }>;
  tradeYearAllocation: number;
  maximumReduction: number;
} {
  const weightTotal = weights.reduce((sum, row) => sum + row.weight, 0);
  const allocations = weights.map((row) => ({
    season: row.season,
    amount:
      row.season === tradeSeason || weightTotal === 0
        ? 0
        : Math.floor((bonus * row.weight) / weightTotal),
  }));
  const current = allocations.find((entry) => entry.season === tradeSeason)!;
  current.amount =
    bonus -
    allocations.reduce(
      (sum, entry) => (entry === current ? sum : sum + entry.amount),
      0
    );
  const allowed =
    tradeYearRoom === null
      ? current.amount
      : Math.min(current.amount, tradeYearRoom);
  const maximumReduction = current.amount - allowed;
  current.amount = allowed;
  return { allocations, tradeYearAllocation: allowed, maximumReduction };
}

type Terms = GovernedContractState['terms'];

const DAY = 86_400_000;
const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY;

/** Regular Season days before the trade date, and the Season's total. */
export function regularSeasonDaysEarned(
  asOfDate: string,
  opening: string,
  closing: string
): { earned: number; total: number } | null {
  const total = dayNumber(closing) - dayNumber(opening) + 1;
  const before = dayNumber(asOfDate) - dayNumber(opening);
  if (!Number.isInteger(total) || total <= 0 || !Number.isInteger(before)) {
    return null;
  }
  return { earned: Math.min(total, Math.max(0, before)), total };
}

function money(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

/** Share of a season's Base Compensation protected for lack of skill. */
function protectedShare(
  row: ContractSalaryTerm,
  protectedAmountAt?: (row: ContractSalaryTerm) => number | null
): number | null {
  const salary = money(row.salary);
  if (salary === null) return null;
  if (salary === 0) return 0;
  if (row.guaranteeSchedule.length > 0) {
    // Protection that grows on later dates counts as it stands on the trade
    // date: the share is protected "at allocation" (CBA2-A04.22).
    const amount = protectedAmountAt?.(row) ?? null;
    return amount === null ? null : Math.min(1, amount / salary);
  }
  if (row.guaranteed === true && (row.guaranteedAmount ?? salary) >= salary) {
    return 1;
  }
  const guaranteed = money(row.guaranteedAmount);
  return guaranteed === null ? null : Math.min(1, guaranteed / salary);
}

const isUnexercisedOption = (row: ContractSalaryTerm) =>
  (row.option === 'PO' || row.option === 'TO') && row.optionUsed !== true;

const BAND_PERCENT = (yearsOfService: number) =>
  yearsOfService >= 10 ? 0.35 : yearsOfService >= 7 ? 0.3 : 0.25;

/** No contracted Salary-Cap percentage exceeds 35% (CBA2-A04.9). */
const MAXIMUM_CONTRACTED_PERCENT = 0.35;

const CONTRACTED_PERCENT_TYPE =
  /designated|higher max|supermax|rookie scale extension/i;

/**
 * The first Season's recorded Salary-Cap percentage (`capPercent`), when the
 * contract records one.
 */
function recordedCapPercent(terms: Terms): boolean {
  const first = terms.salaries.filter(
    (row) => row.voidedByExtension !== true && row.season === terms.startSeason
  );
  return first.length === 1 && first[0].capPercent !== undefined;
}

/**
 * The Salary-Cap percentage a Contract was written at: the first Season's
 * recorded percentage (`capPercent`), or else read from its first
 * Season: Salary (with the Likely Bonus) exactly a whole-hundredth percentage
 * of that Season's Salary Cap between 25% and 35% (Higher Max elections run
 * 25-30%, Designated Veteran 30-35%). `null` when the first Season is below
 * 25% of its Salary Cap, so no maximum percentage was elected; `'unknown'`
 * when it cannot be told.
 */
export function contractedCapPercent(
  terms: Terms,
  salaryCapFor: ((salaryCapYear: number) => number | null) | undefined,
  amendedInWorld: boolean
): number | null | 'unknown' {
  // An extension saved in this world appends Seasons whose terms the
  // original first Season says nothing about.
  if (!salaryCapFor || amendedInWorld) return 'unknown';
  const rows = terms.salaries.filter((row) => row.voidedByExtension !== true);
  // Only the declared first Season elects a percentage; without its row it
  // cannot be told.
  const firstRows = terms.startSeason
    ? rows.filter((row) => row.season === terms.startSeason)
    : [];
  if (firstRows.length !== 1) return 'unknown';
  const first = firstRows[0];
  // An owner-recorded percentage is the Contract's own term; no maximum
  // percentage exceeds 35% (CBA2-A04.9).
  if (first.capPercent !== undefined)
    return first.capPercent <= 35 ? first.capPercent / 100 : 'unknown';
  const endYear = toEndYear(first.season);
  // Salary includes the Likely Bonus (CBA2-C06.1); an unknown one leaves it unknown.
  const base = money(first.salary);
  const likely = money(first.incentives.likely ?? 0);
  const salary = base === null || likely === null ? null : base + likely;
  const cap = endYear === null ? null : salaryCapFor(endYear);
  if (salary === null || cap === null || cap <= 0) return 'unknown';
  if (salary < cap * 0.25) return null;
  const percent = Math.round((salary / cap) * 10_000) / 10_000;
  return percent <= 0.35 && Math.abs(salary - cap * percent) <= 1
    ? percent
    : 'unknown';
}

/**
 * The player's Salary for the Season before `salaryCapYear` (Base
 * Compensation plus Likely Bonuses) from other Contracts on record, checked
 * in order: the first group with a row decides. Null when no group has one,
 * a row is malformed, or the rows disagree.
 */
export function priorSeasonSalaryFrom(
  groups: readonly (readonly Pick<Terms, 'salaries'>[])[],
  salaryCapYear: number
): number | null {
  const season = toSeasonCode(salaryCapYear - 1);
  for (const contracts of groups) {
    const rows = contracts.flatMap((contract) =>
      contract.salaries.filter(
        (row) => row.season === season && !row.voidedByExtension
      )
    );
    if (!rows.length) continue;
    const values = new Set<number | null>(
      rows.map((row) => {
        const base = money(row.salary);
        const likely = money(row.incentives.likely);
        return base === null || likely === null ? null : base + likely;
      })
    );
    const [only] = values;
    return values.size === 1 ? only : null;
  }
  return null;
}

export function computeTradeBonusAllocation(input: {
  terms: Terms;
  teamId: string;
  salaryCapYear: number;
  asOfDate: string;
  regularSeasonOpening: string;
  regularSeasonClosing: string;
  salaryCap: number | null;
  /** bio.experience; may lag the trade year by one season. */
  yearsOfService: number | null;
  /** Trade-year Salary before the bonus (Base Compensation plus Likely Bonuses). */
  tradeYearSalary: number;
  tradeYearUnlikelyBonus: number;
  /** Other Contracts on record for this player (for a pending Extension). */
  relatedContracts?: readonly Terms[];
  /**
   * Dates this team acquired the player by trade in this world, or null when
   * the team's acquisition history cannot be read.
   */
  tradeAcquisitionDates?: readonly string[] | null;
  /** Official Salary Cap of another Salary Cap Year, or null when not recorded. */
  salaryCapFor?: (salaryCapYear: number) => number | null;
  /** The Contract carries an extension saved in this world. */
  amendedInWorld?: boolean;
  /**
   * Prior-Season Salary from the player's other Contracts or the public
   * contract history, used when this Contract has no prior-Season row.
   */
  priorSeasonSalaryElsewhere?: number | null;
  /**
   * 120% of the trade year's Rookie Scale Amount for a Rookie Scale Contract
   * (CBA2-A04.4), or null when it is not collected.
   */
  rookieScaleMaximum?: number | null;
  /**
   * Base Compensation of a season protected for lack of skill on the trade
   * date, read through its protection schedule, or null when not exact. The
   * allocation uses protection "at allocation" (CBA2-A04.22).
   */
  protectedAmountAt?: (row: ContractSalaryTerm) => number | null;
}): TradeBonusAllocation {
  const { terms } = input;
  const contractEnd = toEndYear(terms.endSeason);
  const signedDay = (other: Terms) =>
    other.signingDate?.value?.slice(0, 10) ?? null;
  const hasBonus = (percent: number | null | undefined) =>
    percent !== null && percent !== undefined && percent !== 0;
  // Signed Extensions still to start that run past this Contract.
  const pendingExtensions = (input.relatedContracts ?? []).filter(
    (other) =>
      other !== terms &&
      other.isExtension === true &&
      (toEndYear(other.startSeason) ?? 0) > input.salaryCapYear &&
      (contractEnd === null || (toEndYear(other.endSeason) ?? 0) > contractEnd)
  );
  const raw = terms.bonuses.tradeKickerPercent;
  let percent: number;
  // The Extension whose years the bonus also covers (CBA2-A04.25).
  let spanning: Terms | null = null;
  const spanningLeaves: string[] = [];
  const reasons: string[] = [];
  if (raw === null || raw === 0) {
    // A signed Extension that has not started can add a trade bonus to a
    // Contract without one; it is payable on the first trade after the
    // Extension, including one before the extended term (CBA2-A04.19).
    const adding = pendingExtensions.filter((other) => {
      const signed = signedDay(other);
      return (
        (signed === null || signed <= input.asOfDate) &&
        hasBonus(other.bonuses.tradeKickerPercent)
      );
    });
    if (!adding.length) return { status: 'none', assumptionIds: [] };
    const fail = (reason: string): TradeBonusAllocation => ({
      status: 'needs-input',
      reasons: [reason],
    });
    if (adding.length > 1)
      return fail(
        'More than one signed Extension adds a trade bonus to this Contract (CBA2-A04.19); that case needs input.'
      );
    const extension = adding[0];
    const signed = signedDay(extension);
    if (signed === null || !/^\d{4}-\d{2}-\d{2}$/.test(signed))
      return fail(
        'The Extension that adds a trade bonus has no exact signing date, so whether this is the first trade after it needs input (CBA2-A04.19).'
      );
    const signingTeam = extension.signingTeam?.trim().toUpperCase() ?? '';
    if (!/^[A-Z]{2,3}$/.test(signingTeam))
      return fail(
        'The Extension that adds a trade bonus has no signing team code, so whether this is the first trade after it needs input (CBA2-A04.19).'
      );
    // Extended by another team: the Contract was traded after the Extension,
    // and the added bonus was payable only on that trade (CBA2-A04.19).
    if (signingTeam !== input.teamId.toUpperCase())
      return { status: 'none', assumptionIds: ['trade-bonus-prior-trade'] };
    if (input.tradeAcquisitionDates === null)
      return fail(
        "This team's trade acquisition history cannot be read, so whether this is the first trade after the Extension needs input (CBA2-A04.19)."
      );
    if (
      (input.tradeAcquisitionDates ?? []).some(
        (date) => date.slice(0, 10) >= signed
      )
    )
      return { status: 'none', assumptionIds: [] };
    percent = extension.bonuses.tradeKickerPercent!;
    spanning = extension;
    spanningLeaves.push('CBA2-A04.19');
  } else {
    percent = raw;
  }
  if (!Number.isFinite(percent) || percent < 1 || percent > 15) {
    return {
      status: 'needs-input',
      reasons: [
        `This Contract's trade bonus (${percent}) is not a percentage between 1% and 15% (CBA2-A04.1); its form needs input.`,
      ],
    };
  }
  const signingTeam = terms.signingTeam ?? '';
  if (!spanning && !signingTeam) {
    return {
      status: 'needs-input',
      reasons: [
        'This Contract has a trade bonus but no signing team, so whether this is its first trade needs input (CBA2-A04.2).',
      ],
    };
  }
  const signAndTrade = /sign\s*(?:-|\s|&|and)+\s*trade/i.test(
    `${terms.signedUsing ?? ''} ${terms.contractType ?? ''}`
  );
  if (spanning) {
    // The added bonus's payability is settled above (CBA2-A04.19).
  } else if (signAndTrade) {
    reasons.push(
      'A sign-and-trade Contract pays its trade bonus only on its second trade (CBA2-A04.17); that history needs input.'
    );
  } else if (!/^[A-Z]{2,3}$/i.test(signingTeam.trim())) {
    reasons.push(
      `This Contract's signing team (${signingTeam}) is not a team code, so whether this is its first trade needs input (CBA2-A04.2).`
    );
  } else if (signingTeam.trim().toUpperCase() !== input.teamId.toUpperCase()) {
    // Signed elsewhere: the Contract was traded before, and the bonus could be
    // payable only on that first trade (CBA2-A04.2, CBA2-A04.18).
    return { status: 'none', assumptionIds: ['trade-bonus-prior-trade'] };
  } else if (input.tradeAcquisitionDates === null) {
    reasons.push(
      "This team's trade acquisition history cannot be read, so whether this is the Contract's first trade needs input (CBA2-A04.2)."
    );
  } else if ((input.tradeAcquisitionDates ?? []).length > 0) {
    // Back with his signing team by trade: if that trade came after signing,
    // this Contract was already traded (CBA2-A04.2, CBA2-A04.18).
    const signed = terms.signingDate?.value?.slice(0, 10) ?? null;
    if (signed === null) {
      reasons.push(
        'This player was acquired by trade and the Contract has no signing date, so whether this is its first trade needs input (CBA2-A04.2).'
      );
    } else if (
      (input.tradeAcquisitionDates ?? []).some(
        (date) => date.slice(0, 10) >= signed
      )
    ) {
      return { status: 'none', assumptionIds: [] };
    }
  }
  const rookieScaleTradeYear =
    terms.isRookieScale === true && terms.isExtension !== true;
  if (rookieScaleTradeYear && typeof input.rookieScaleMaximum !== 'number') {
    reasons.push(
      'A trade bonus on a Rookie Scale Contract is limited to 120% of the Rookie Scale Amount (CBA2-A04.4); that amount is not recorded for this player, so it needs input.'
    );
  }
  const currentSeason = toSeasonCode(input.salaryCapYear);
  let remaining = terms.salaries.filter((row) => {
    const end = toEndYear(row.season);
    return (
      row.voidedByExtension !== true &&
      end !== null &&
      end >= input.salaryCapYear
    );
  });
  const currentRow = remaining.find((row) => row.season === currentSeason);
  if (!currentRow) {
    reasons.push('The trade year is missing from this Contract.');
  }
  if (remaining.some((row) => row.option === 'ETO')) {
    reasons.push(
      'This Contract has an Early Termination Option, which limits the trade-bonus allocation years (CBA2-A04.21); that case needs input.'
    );
  }
  // A signed Extension still to start. When it records a trade bonus, the
  // bonus covers both terms (VII §3(b)(3)(iv), CBA2-A04.25 to A04.27) and the
  // Extension's years join the basis and allocation below. When it records
  // none, the original bonus is treated as not applying to the extended term
  // (labeled SIMULATION assumption extension-trade-bonus-original-term): the
  // first trade during the original term uses only original-term Base
  // Compensation (CBA2-A04.11) and the original-term horizon (CBA2-A04.24).
  // Any recorded value other than none or 0% is treated as a carried bonus.
  const covering = pendingExtensions.filter((other) =>
    hasBonus(other.bonuses.tradeKickerPercent)
  );
  if (!spanning && covering.length > 0) {
    const extension = covering[0];
    const signed = signedDay(extension);
    if (covering.length > 1) {
      reasons.push(
        'More than one signed Extension still to start carries a trade bonus (CBA2-A04.25); that case needs input.'
      );
    } else if (signed === null || signed > input.asOfDate) {
      reasons.push(
        'A signed Extension that has not started yet carries a trade bonus, but its signing date is not before this trade (CBA2-A04.25); that case needs input.'
      );
    } else if (extension.bonuses.tradeKickerPercent !== percent) {
      reasons.push(
        "A signed Extension that has not started yet carries a different trade bonus from this Contract's (CBA2-A04.25); that case needs input."
      );
    } else {
      spanning = extension;
    }
  }
  const extensionOriginalTermOnly =
    pendingExtensions.length > 0 && covering.length === 0;

  // Base Compensation of each remaining Season, as stated in the Contract.
  // A Season the Extension sets as a percentage of the Salary Cap uses the
  // Cap at the trade grown 4.5% a year through the first extended year
  // (CBA2-A04.26).
  const percentSalary = new Map<ContractSalaryTerm, number>();
  if (spanning) {
    const extension = spanning;
    spanningLeaves.push(...EXTENSION_SPANNING_LEAVES);
    const firstYear = toEndYear(extension.startSeason);
    const extensionRows = extension.salaries
      .filter((row) => row.voidedByExtension !== true)
      .sort((a, b) => String(a.season).localeCompare(String(b.season)));
    // An original Season the Extension also covers must be an Option Year
    // not exercised: it adds nothing to the basis (CBA2-A04.16) and the
    // Extension's Season replaces it.
    const overlapping = remaining.filter(
      (row) => firstYear !== null && (toEndYear(row.season) ?? 0) >= firstYear
    );
    if (
      firstYear === null ||
      extensionRows.length === 0 ||
      toEndYear(extensionRows[0].season) !== firstYear ||
      overlapping.some((row) => !isUnexercisedOption(row))
    ) {
      reasons.push(
        "The Extension's Seasons do not follow this Contract's cleanly, so the trade bonus over both terms needs input (CBA2-A04.25)."
      );
    } else {
      if (extensionRows.some((row) => row.option === 'ETO')) {
        reasons.push(
          'This Contract has an Early Termination Option, which limits the trade-bonus allocation years (CBA2-A04.21); that case needs input.'
        );
      }
      remaining = [
        ...remaining.filter((row) => !overlapping.includes(row)),
        ...extensionRows,
      ];
      const first = extensionRows[0];
      const cap = input.salaryCap;
      const assumedCap =
        cap === null
          ? null
          : cap * EXTENSION_CAP_GROWTH ** (firstYear - input.salaryCapYear);
      if (first.capPercent === undefined) {
        if (extensionRows.some((row) => row.capPercent !== undefined)) {
          reasons.push(
            'The Extension records a Salary-Cap percentage for a later Season but not its first; the trade bonus needs input (CBA2-A04.26).'
          );
        } else if (
          cap === null ||
          money(first.salary) === null ||
          money(first.salary)! >= cap * 0.25
        ) {
          reasons.push(
            'The Extension may be a percentage of a future Salary Cap; the trade bonus over its years needs its contracted percentage (CBA2-A04.26).'
          );
        }
      } else if (assumedCap === null) {
        reasons.push(
          'The trade bonus over the Extension needs the Salary Cap at the trade (CBA2-A04.26).'
        );
      }
      if (assumedCap !== null) {
        for (const row of extensionRows) {
          if (row.capPercent !== undefined) {
            percentSalary.set(
              row,
              Math.floor((assumedCap * row.capPercent) / 100)
            );
          }
        }
      }
      // CBA2-A04.27: a first extended Season over the Maximum Annual Salary
      // (one Year of Service credited for each remaining original Season,
      // 4.5% Cap growth) is deemed amended; that amendment is not modeled.
      const originalSeasonsLeft = remaining.filter(
        (row) => (toEndYear(row.season) ?? 0) < firstYear
      ).length;
      const lastOriginal = money(
        remaining
          .filter((row) => (toEndYear(row.season) ?? 0) < firstYear)
          .at(-1)?.salary ?? null
      );
      const firstSalary = percentSalary.get(first) ?? money(first.salary);
      const firstUnlikely = money(first.incentives.unlikely ?? 0);
      if (
        assumedCap !== null &&
        firstSalary !== null &&
        firstUnlikely !== null &&
        input.yearsOfService !== null
      ) {
        const credited = input.yearsOfService + originalSeasonsLeft;
        const over = [credited, credited + 1].some(
          (years) =>
            firstSalary + firstUnlikely >
            Math.max(
              Math.floor(assumedCap * BAND_PERCENT(years)),
              lastOriginal === null ? 0 : Math.floor(lastOriginal * 1.05)
            )
        );
        if (over) {
          reasons.push(
            "The Extension's first Season may exceed the Maximum Annual Salary under the trade-bonus assumptions (CBA2-A04.27); that case needs input."
          );
        }
      } else if (input.yearsOfService === null) {
        reasons.push(
          'The trade bonus over the Extension needs Years of Service for its maximum test (CBA2-A04.27).'
        );
      }
    }
  }
  const baseOf = (row: ContractSalaryTerm) =>
    percentSalary.get(row) ?? money(row.salary);
  const shares = remaining.map((row) =>
    isUnexercisedOption(row) ? 0 : protectedShare(row, input.protectedAmountAt)
  );
  if (shares.some((share) => share === null)) {
    reasons.push(
      'A remaining season of this Contract has no exact protection, so the trade-bonus allocation needs input (CBA2-A04.22).'
    );
  }
  const days = regularSeasonDaysEarned(
    input.asOfDate,
    input.regularSeasonOpening,
    input.regularSeasonClosing
  );
  if (!days) reasons.push('The Regular Season calendar is not exact.');
  // A contracted Salary-Cap percentage may sit below the 25% band, so a
  // labeled Higher Max, Designated or Rookie Scale Extension Contract under
  // ten Years of Service always takes the full test.
  const labeledContracted =
    (CONTRACTED_PERCENT_TYPE.test(terms.contractType ?? '') ||
      terms.extensionHigherMax != null) &&
    (input.yearsOfService === null || input.yearsOfService + 1 < 10);
  // For such a Contract the CBA2-A04.9 test below needs the Salary Cap, Years
  // of Service and the contracted percentage whatever the bonus amount, so a
  // missing one is reported here with the other problems, not after them.
  if (reasons.length > 0 && labeledContracted) {
    if (input.salaryCap === null || input.yearsOfService === null) {
      reasons.push(
        'The trade bonus may exceed the maximum salary (CBA2-A04.9), which needs the Salary Cap and Years of Service.'
      );
    } else if (
      contractedCapPercent(
        terms,
        input.salaryCapFor,
        input.amendedInWorld === true
      ) === 'unknown'
    ) {
      reasons.push(
        'This Contract may use a contracted Salary-Cap percentage for its maximum (CBA2-A04.9); that percentage needs input.'
      );
    }
  }
  if (reasons.length > 0 || !currentRow || !days) {
    return { status: 'needs-input', reasons };
  }

  // A04.16 basis: unearned current-season Base Compensation plus later
  // seasons, without unexercised Option Years.
  let calculationBasis = 0;
  for (const row of remaining) {
    const salary = baseOf(row)!;
    if (isUnexercisedOption(row)) continue;
    calculationBasis +=
      row === currentRow
        ? Math.floor((salary * (days.total - days.earned)) / days.total)
        : salary;
  }
  const statedBonus = Math.floor((calculationBasis * percent) / 100);

  // A04.22 / A04.23 allocation before the A04.9 limit.
  const allocationWeights = remaining.map((row, index) => ({
    season: row.season!,
    weight: shares[index] as number,
  }));
  const unlimited = allocateTradeBonus(
    statedBonus,
    allocationWeights,
    currentSeason,
    null
  );
  const allocations = unlimited.allocations;
  const current = allocations.find((entry) => entry.season === currentSeason)!;

  // A04.9 maximum test for the trade year.
  const preBonus = input.tradeYearSalary + input.tradeYearUnlikelyBonus;
  let maximumReduction = 0;
  let tradeYearRoom: number | null = null;
  let usedContractedPercent = false;
  const cap = input.salaryCap;
  const lowestMaximum = cap === null ? null : Math.floor(cap * 0.25);
  if (rookieScaleTradeYear) {
    // A04.4: a Rookie Scale trade year's Salary plus Unlikely Bonuses may not
    // pass 120% of its Rookie Scale Amount; the bonus is deemed amended down.
    // The general maximum (A04.9) is never lower for a Rookie Scale
    // Contract, which A04.4 already caps far below 25% of the Salary Cap.
    const room = Math.max(0, input.rookieScaleMaximum! - preBonus);
    tradeYearRoom = room;
    maximumReduction = Math.max(0, current.amount - room);
    current.amount -= maximumReduction;
    spanningLeaves.push('CBA2-A04.4');
  } else if (
    labeledContracted ||
    lowestMaximum === null ||
    preBonus + current.amount > lowestMaximum
  ) {
    if (cap === null || input.yearsOfService === null) {
      return {
        status: 'needs-input',
        reasons: [
          'The trade bonus may exceed the maximum salary (CBA2-A04.9), which needs the Salary Cap and Years of Service.',
        ],
      };
    }
    const priorRow = terms.salaries.find(
      (row) => row.season === toSeasonCode(input.salaryCapYear - 1)
    );
    // Prior-Season Salary includes that season's Likely Bonuses (CBA2-C06.1);
    // an unknown bonus leaves it unknown.
    const priorLikely = priorRow ? money(priorRow.incentives.likely) : null;
    const priorBase = money(priorRow?.salary ?? null);
    // CBA2-A04.9 uses the player's prior-Season Salary under any Contract.
    const prior = priorRow
      ? priorBase === null || priorLikely === null
        ? null
        : priorBase + priorLikely
      : (input.priorSeasonSalaryElsewhere ?? null);
    // CBA2-A04.9: the band percentage, or a qualifying Contract's contracted
    // Salary-Cap percentage in its place. A Contract whose first Season is
    // not a whole cap percentage has none (SIMULATION assumption
    // contracted-cap-percent-from-salary).
    const contracted = contractedCapPercent(
      terms,
      input.salaryCapFor,
      input.amendedInWorld === true
    );
    const type = terms.contractType ?? '';
    // The lowest and highest maximum percentage the Contract may carry, or
    // null when even the range is unknown. When only whether a contracted
    // percentage applies is unknown, both ends are kept; the test is settled
    // only if both give the same bonus.
    const maximumPercentsFor = (
      yearsOfService: number
    ): [number, number] | null => {
      const band = BAND_PERCENT(yearsOfService);
      if (yearsOfService >= 10) return [band, band];
      if (contracted === 'unknown') {
        if (labeledContracted) return null;
        return preBonus >= Math.floor(cap * band)
          ? [band, MAXIMUM_CONTRACTED_PERCENT]
          : [band, band];
      }
      if (contracted === null || contracted <= band) return [band, band];
      const qualifies =
        yearsOfService < 7
          ? /rookie scale extension|higher max/i.test(type) ||
            terms.extensionHigherMax != null
          : /designated/i.test(type) && !/rookie/i.test(type);
      return qualifies ? [contracted, contracted] : [band, contracted];
    };
    const maximumAt = (percent: number) =>
      Math.max(
        Math.floor(cap * percent),
        prior === null ? 0 : Math.floor(prior * 1.05)
      );
    const reduced = (maximum: number) =>
      Math.min(current.amount, Math.max(0, maximum - preBonus));
    // bio.experience may be one season behind the trade year.
    const lowPercents = maximumPercentsFor(input.yearsOfService);
    const highPercents = maximumPercentsFor(input.yearsOfService + 1);
    if (
      lowPercents === null ||
      highPercents === null ||
      reduced(maximumAt(lowPercents[1])) !==
        reduced(maximumAt(lowPercents[0])) ||
      reduced(maximumAt(highPercents[1])) !==
        reduced(maximumAt(highPercents[0]))
    ) {
      return {
        status: 'needs-input',
        reasons: [
          'This Contract may use a contracted Salary-Cap percentage for its maximum (CBA2-A04.9); that percentage needs input.',
        ],
      };
    }
    const low = maximumAt(lowPercents[0]);
    if (reduced(low) !== reduced(maximumAt(highPercents[0]))) {
      return {
        status: 'needs-input',
        reasons: [
          'Years of Service at the trade date is on a maximum-salary boundary, so the trade-bonus maximum (CBA2-A04.9) needs input.',
        ],
      };
    }
    if (
      contracted !== 'unknown' &&
      input.yearsOfService < 10 &&
      (labeledContracted ||
        (contracted !== null &&
          contracted > BAND_PERCENT(input.yearsOfService)))
    ) {
      usedContractedPercent = !recordedCapPercent(terms);
    }
    if (prior === null && reduced(low) !== current.amount) {
      return {
        status: 'needs-input',
        reasons: [
          'The maximum-salary test (CBA2-A04.9) needs the prior season Salary, which is missing.',
        ],
      };
    }
    const allowed = reduced(low);
    tradeYearRoom = Math.max(0, low - preBonus);
    maximumReduction = current.amount - allowed;
    current.amount = allowed;
  }

  return {
    status: 'ready',
    percent,
    calculationBasis,
    statedBonus,
    allocations,
    tradeYearAllocation: current.amount,
    maximumReduction,
    allocationWeights,
    tradeYearRoom,
    assumptionIds: [
      'regular-season-daily-earning',
      'trade-bonus-not-waived',
      ...(usedContractedPercent ? ['contracted-cap-percent-from-salary'] : []),
      ...(extensionOriginalTermOnly
        ? ['extension-trade-bonus-original-term']
        : []),
    ],
    canonLeafIds: [
      ...(extensionOriginalTermOnly ? EXTENSION_ORIGINAL_TERM_LEAVES : []),
      ...spanningLeaves,
    ],
    ...(spanning ? { spanningExtension: spanning } : {}),
  };
}

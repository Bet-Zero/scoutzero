import { TradeAcquisitionHistoryZ } from '@/schemas/tradeAggregation';
import { contractAggregationFacts } from './tradeAggregation';
import {
  signingTradeRestrictions,
  amendmentTradeRestrictions,
  projectAmendmentTimingTerms,
  type TradeTimingContext,
} from './tradeSigningTiming';
import {
  teamSoftwareSeason,
  softwareSeasonRegistry,
} from '../../governedSeason/softwareSeasonContext';
import {
  ContractEventLedgerPayloadZ,
  type ContractEventLedgerPayload,
} from '@/schemas/contractEventLedger';
import type {
  ContractSalaryTerm,
  GovernedContractState,
} from '@/schemas/governedContractState';
import {
  GovernedTradeSalaryBasisEvidenceZ,
  GovernedTradeSalaryBasisZ,
  type GovernedTradeSalaryBasis,
} from '@/schemas/governedTradeSalaryBasis';
import {
  createContractEventLedger,
  projectContractStateAsOf,
  type LifecycleProjectionManifest,
} from '@/features/architect/utils/contractHistory';
import { listWorldContractBaselines } from '@/features/architect/utils/contractSource/worldContractBaseline';
import { resolveContractBaselineWorldCompatibility } from '@/features/architect/utils/contractSource/contractSourceRelease';
import { loadPublicContractHistory } from '@/features/architect/utils/contractSource/publicContractHistory';
import { resolveGovernedOptionLedgerAuthority } from '@/features/architect/utils/optionDecisions';
import {
  CANON_GOVERNED_SEASON_REGISTRY,
  isDateOnly,
  isZonedDateTime,
  resolveGovernedSeasonEnvelope,
  type GovernedCalendarResolution,
} from '@/features/architect/utils/governedSeason';

import {
  toSeasonCode,
  toEndYear,
} from '@/features/architect/utils/seasonFormat';
import { getWorldMetadata } from '@/features/architect/utils/worldManager.core';
import { getLeague } from '@/features/architect/utils/teamLoader';
import { isTwoWayTradePlayer } from './twoWayTradeSalary';
import {
  computeTradeBonusAllocation,
  priorSeasonSalaryFrom,
  regularSeasonDaysEarned,
  TRADE_BONUS_LEAVES,
} from './tradeBonusAllocation';
import { governingCalendarDate } from '../../governedSeason/governedTime';
import {
  firstYearMinimum,
  MINIMUM_SCALE_ROUNDING_ASSUMPTION_ID,
  minimumAnnualSalaryScale,
  SALARY_CAP_2022_23,
} from '../../governedSeason/minimumAnnualSalaryScale';
import { simulationTradeDeadline } from '@/features/architect/utils/governedSeason/simulationTradeDeadline';
import { rookieScaleMaximumFor } from '@/features/architect/data/rookieScale';

const SALARY_BASIS_LEAVES = Object.freeze([
  'CBA2-A03.1',
  'CBA2-A03.2',
  'CBA2-A03.3',
  'CBA2-A03.5',
  'CBA2-A03.6',
  'CBA2-A03.10',
  'CBA2-A03.12',
  'CBA2-A03.14',
  'CBA2-A02.14',
  'CBA2-L03.13',
  'CBA2-L03.14',
  'CBA2-L03.16',
  'CBA2-L03.17',
  'CBA2-L03.18',
  'CBA2-A10.7',
  'CBA2-A10.4',
  'CBA2-A10.5',
  'CBA2-A10.10',
  'CBA2-C20.12',
  'CBA2-C20.11',
]);

/** CBA2-A03.14: ordinary Rookie Scale Extension percentage ceiling. */
const ORDINARY_ROOKIE_SCALE_MAX_PERCENTAGE = 0.25;
/** CBA2-A03.6: assumed Salary Cap multiplier for poison-pill calculations. */
const POISON_PILL_ASSUMED_CAP_MULTIPLIER = 1.045;

/** An official Salary Cap the governed registry records, or null. */
export function officialSalaryCap(salaryCapYear: number): number | null {
  const records = CANON_GOVERNED_SEASON_REGISTRY.systemLevels.filter(
    (record) =>
      record.levelId === 'salary-cap' &&
      record.salaryCapYear === salaryCapYear &&
      record.authority === 'official' &&
      record.recordStatus === 'current'
  );
  return records.length === 1 ? records[0].amount : null;
}

/**
 * A Contract's first-Season Salary Cap for reading its contracted percentage:
 * the governed record, or for 2022-23 the CBA's own figure (SRC2-001 VII §2(a),
 * printed p. 172), which the registry does not hold.
 */
function contractSalaryCap(salaryCapYear: number): number | null {
  return (
    officialSalaryCap(salaryCapYear) ??
    (salaryCapYear === 2023 ? SALARY_CAP_2022_23 : null)
  );
}

type SalaryBasisStatus = GovernedTradeSalaryBasis['status'];

/** A related Contract's identity and history version. */
type RelatedContractProof = {
  contractId: string;
  ledgerId: string;
  ledgerVersion: number;
  contractVersion: number;
  stateDigest: string;
};

/** A Draft year or pick from a roster bio, or null. */
function bioInteger(value: unknown): number | null {
  const number = Number(String(value ?? '').slice(0, 4));
  return Number.isInteger(number) && number > 0 ? number : null;
}

type ProjectedContract = {
  state: GovernedContractState;
  manifest: LifecycleProjectionManifest;
  extensionEffectiveAt: string | null;
  /** The latest extension extended a Rookie Scale Contract proper (CBA VII §7(b)). */
  rookieScaleExtension: boolean;
  /** The current Contract history the state was projected from. */
  ledger?: ContractEventLedgerPayload;
};

export function collectUniqueWorldContractEventLedgers(
  worldTeams: readonly unknown[]
): ReadonlyMap<string, ContractEventLedgerPayload> {
  const overlays = new Map<string, ContractEventLedgerPayload>();
  for (const team of worldTeams) {
    if (!team || typeof team !== 'object' || Array.isArray(team)) continue;
    const rawLedgers = (team as Record<string, unknown>).contractEventLedgers;
    if (rawLedgers == null) continue;
    if (!Array.isArray(rawLedgers)) {
      throw new Error(
        'A Team snapshot has malformed governed Contract history.'
      );
    }
    for (const rawOverlay of rawLedgers) {
      const overlay = ContractEventLedgerPayloadZ.parse(rawOverlay);
      if (overlays.has(overlay.ledgerId)) {
        throw new Error(
          `Governed Contract history ${overlay.ledgerId} is owned by more than one Team snapshot.`
        );
      }
      overlays.set(overlay.ledgerId, overlay);
    }
  }
  return overlays;
}

function unavailable({
  status,
  worldId,
  teamId,
  playerId,
  contractId = null,
  asOfDate,
  salaryCapYear,
  reasons,
  assumptionIds,
}: {
  status: Exclude<SalaryBasisStatus, 'ready'>;
  worldId: string;
  teamId: string;
  playerId: string;
  contractId?: string | null;
  asOfDate: string;
  salaryCapYear: number;
  reasons: readonly string[];
  assumptionIds?: readonly string[];
}): GovernedTradeSalaryBasis {
  return GovernedTradeSalaryBasisZ.parse({
    ...(assumptionIds?.length ? { assumptionIds: [...assumptionIds] } : {}),
    authorityVersion: 1,
    status,
    worldId,
    teamId,
    playerId,
    contractId,
    asOfDate,
    salaryCapYear,
    method: null,
    currentSalary: null,
    outgoingSalary: null,
    incomingSalary: null,
    poisonPillIncomingSalary: null,
    canonLeafIds: [],
    reasons: [...new Set(reasons)],
    proof: null,
  });
}

function exactMoney(value: number | null, label: string, reasons: string[]) {
  if (value === null || !Number.isFinite(value) || value < 0) {
    reasons.push(
      `${label} is missing or invalid in governed Contract history.`
    );
    return null;
  }
  return value;
}

/**
 * Reads a protection step dated "first regular season game YYYY-YY" against
 * the governed calendar. Before the League's opening day the step has not
 * happened. From a week after it, every team has played, under the labeled
 * SIMULATION assumption first-game-within-first-week; opening week stays open.
 */
export type FirstGameGuarantee = {
  seasonKey: string;
  opening: string;
  assumptionAllowed: boolean;
  assumed: boolean;
};

const FIRST_GAME_PATTERN = /^first regular season game (\d{4}-\d{2})$/i;
const FIRST_GAME_WEEK_DAYS = 7;

function firstGameStepReached(
  rawValue: string | null | undefined,
  asOfDate: string,
  firstGame: FirstGameGuarantee | undefined
): boolean | 'open' | null {
  const season = rawValue?.trim().match(FIRST_GAME_PATTERN)?.[1];
  if (!season || !firstGame) return null;
  // A later Season's first game is after any date in this Season.
  if (season > firstGame.seasonKey) return false;
  if (season !== firstGame.seasonKey) return null;
  if (asOfDate < firstGame.opening) return false;
  const weekLater = new Date(
    Date.parse(`${firstGame.opening}T00:00:00Z`) +
      FIRST_GAME_WEEK_DAYS * 86_400_000
  )
    .toISOString()
    .slice(0, 10);
  if (asOfDate < weekLater || !firstGame.assumptionAllowed) return 'open';
  firstGame.assumed = true;
  return true;
}

/**
 * Tracks a row whose record lists no protection step. Its Season's Base
 * Compensation becomes fully protected on January 10 (CBA2-R02.2); before
 * then the recorded amount holds, under the labeled SIMULATION assumption
 * unlisted-protection-steps-none.
 */
export type UnlistedProtection = { assumed: boolean; january10: boolean };

function protectedAmountAsOf(
  row: ContractSalaryTerm,
  asOfDate: string,
  label: string,
  reasons: string[],
  firstGame?: FirstGameGuarantee,
  unlisted?: UnlistedProtection
): number | null {
  const salary = exactMoney(row.salary, `${label} Base Compensation`, reasons);
  const guaranteed = exactMoney(
    row.guaranteedAmount,
    `${label} protected Base Compensation`,
    reasons
  );
  if (salary === null || guaranteed === null) return null;
  if (row.guaranteed === true && guaranteed >= salary) return salary;
  if (guaranteed < salary && row.guaranteeSchedule.length === 0) {
    const endYear = toEndYear(row.season);
    if (!unlisted || endYear == null) {
      reasons.push(
        `${label} is not fully protected and has no authenticated protection schedule.`
      );
      return null;
    }
    unlisted.january10 = true;
    if (asOfDate >= `${endYear}-01-10`) return salary;
    unlisted.assumed = true;
    return guaranteed;
  }

  let protectedAmount = guaranteed;
  for (const step of row.guaranteeSchedule) {
    const date = step.effectiveDate.value;
    const firstGameReached =
      step.effectiveDate.precision === 'unknown'
        ? firstGameStepReached(step.effectiveDate.rawValue, asOfDate, firstGame)
        : null;
    if (firstGameReached === false) continue;
    if (firstGameReached === true) {
      const amount = exactMoney(
        step.guaranteedAmount,
        `${label} protection step`,
        reasons
      );
      if (amount === null) return null;
      protectedAmount = Math.max(protectedAmount, amount);
      continue;
    }
    if (firstGameReached === 'open') {
      reasons.push(
        `${label} gains protection at the Team's first Regular Season game, whose date is not exact yet.`
      );
      return null;
    }
    if (
      (step.effectiveDate.precision !== 'date' &&
        step.effectiveDate.precision !== 'instant') ||
      !date ||
      (step.effectiveDate.precision === 'date'
        ? !isDateOnly(date)
        : !isZonedDateTime(date))
    ) {
      reasons.push(
        `${label} has a protection step without an exact governed date.`
      );
      return null;
    }
    const stepDate =
      step.effectiveDate.precision === 'instant'
        ? new Date(Date.parse(date)).toISOString().slice(0, 10)
        : date;
    if (stepDate <= asOfDate) {
      const amount = exactMoney(
        step.guaranteedAmount,
        `${label} protection step`,
        reasons
      );
      if (amount === null) return null;
      protectedAmount = Math.max(protectedAmount, amount);
    }
  }
  return Math.min(salary, protectedAmount);
}

/**
 * The first Regular Season day a Contract pays for: its signing day when it
 * was signed after the Regular Season began this Season (a Rest-of-Season
 * Contract, CBA2-C19.13), else the opening day. Null when a Contract that
 * starts this Season has no exact signing date.
 */
function regularSeasonPayStart(
  terms: GovernedContractState['terms'],
  salaryCapYear: number,
  opening: string,
  closing: string
): string | null {
  if (toEndYear(terms.startSeason) !== salaryCapYear) return opening;
  const signed = ['date', 'instant'].includes(terms.signingDate.precision)
    ? governingCalendarDate(terms.signingDate.value)
    : null;
  if (!signed) return null;
  return signed > opening && signed <= closing ? signed : opening;
}

/** Whole dollars, half up (the minimum scale's own rounding). */
function prorated(amount: number, days: number, total: number): number {
  return Math.floor((amount * days * 2 + total) / (total * 2));
}

/**
 * League reimbursement on a one-year Minimum Contract (CBA IV §6(h), VII
 * §6(j)(6)(ii)), from the retained terms: a player with three or more Years of
 * Service, Salary equal to his applicable Minimum Annual Salary Scale amount,
 * no bonuses, and a cap hit equal to the two-YOS amount (VII §3(f)). The
 * League repays Salary above that amount; the unearned part of the repayment
 * is taken by Regular Season day, like earned Base Compensation. A
 * Rest-of-Season Contract (signed after the Regular Season began) qualifies
 * too (CBA2-C05.1); its minimums are prorated by the Regular Season days left
 * from signing (CBA2-C19.16), rounded half up (SIMULATION assumption
 * rest-of-season-minimum-rounding).
 */
function derivedOneYearMinimumReimbursement(input: {
  terms: GovernedContractState['terms'];
  row: ContractSalaryTerm;
  salary: number;
  yearsOfService: unknown;
  salaryCapYear: number;
  asOfDate: string;
  opening: string;
  closing: string;
}): { amount: number; restOfSeason: boolean } | { reason: string } {
  const yos = input.yearsOfService;
  if (typeof yos !== 'number' || !Number.isInteger(yos) || yos < 0) {
    return {
      reason:
        "One-year Minimum Contract reimbursement needs the player's Years of Service.",
    };
  }
  if (yos < 3) {
    return {
      reason:
        'A player with fewer than three Years of Service gets no League reimbursement (CBA2-C05.3); his one-year Minimum Contract needs input.',
    };
  }
  if (
    toEndYear(input.terms.startSeason) !== input.salaryCapYear ||
    hasNonzeroBonus(input.row)
  ) {
    return {
      reason:
        'This Contract is not a one-Season Minimum Contract without bonuses, so League reimbursement does not apply.',
    };
  }
  const scale = minimumAnnualSalaryScale(input.salaryCapYear);
  if (!scale) {
    return {
      reason:
        'The Minimum Annual Salary Scale for this Season is unavailable (CBA2-S01.7).',
    };
  }
  const payStart = regularSeasonPayStart(
    input.terms,
    input.salaryCapYear,
    input.opening,
    input.closing
  );
  const season = regularSeasonDaysEarned(
    payStart ?? input.opening,
    input.opening,
    input.closing
  );
  if (!payStart || !season) {
    return {
      reason:
        'This one-year Minimum Contract needs an exact signing date and Regular Season calendar.',
    };
  }
  const restOfSeason = payStart > input.opening;
  const left = season.total - season.earned;
  const applicable = prorated(firstYearMinimum(scale, yos), left, season.total);
  const twoYos = prorated(firstYearMinimum(scale, 2), left, season.total);
  if (input.salary !== applicable || input.row.capHit !== twoYos) {
    return {
      reason: `One-year Minimum Contract Salary $${input.salary} or cap hit $${input.row.capHit ?? 'missing'} does not match the ${yos}-YOS minimum $${applicable} and two-YOS minimum $${twoYos}${restOfSeason ? ` prorated for ${left} of ${season.total} Regular Season days` : ''}.`,
    };
  }
  const days = regularSeasonDaysEarned(input.asOfDate, payStart, input.closing);
  if (!days) {
    return { reason: 'The Regular Season calendar is not exact.' };
  }
  const reimbursed = input.salary - twoYos;
  return {
    amount: Math.floor((reimbursed * (days.total - days.earned)) / days.total),
    restOfSeason,
  };
}

/**
 * A Contract signed with the Minimum Exception: at most two Seasons and no
 * bonus in any Season. A team may acquire it by trade with the Minimum
 * Exception, counting $0 incoming trade salary (CBA2-C13.4, CBA2-C13.6).
 */
function isMinimumExceptionContract(
  terms: GovernedContractState['terms'],
  relatedContracts: readonly GovernedContractState['terms'][],
  asOfDate: string
) {
  const length = Number(terms.contractLength ?? terms.salaries.length);
  return (
    /minimum/i.test(terms.signedUsing ?? '') &&
    Number.isInteger(length) &&
    length >= 1 &&
    length <= 2 &&
    terms.salaries.length <= 2 &&
    !terms.salaries.some(hasNonzeroBonus) &&
    !relatedContracts.some((related) => {
      if (!related.isExtension || related === terms) return false;
      // A separately retained signed extension is part of the acquired Contract.
      // Do not qualify only the original short minimum term (C13.21/.22).
      const signed = governingCalendarDate(related.signingDate.value);
      return (
        (!signed || signed <= asOfDate) &&
        Number(toEndYear(related.endSeason)) >
          Number(toEndYear(terms.endSeason))
      );
    })
  );
}

/**
 * Seasons left on the player's contract, including a signed Extension the
 * starting data keeps as its own record: the acquiring Team takes on its
 * years too (exception term limits, tradeSalaryMatchingPaths.ts).
 */
function contractSeasonsRemaining(
  terms: GovernedContractState['terms'],
  salaryCapYear: number,
  relatedContracts: readonly GovernedContractState['terms'][] = [],
  asOfDate?: string
): { contractSeasonsRemaining?: number } {
  const signedExtensions = relatedContracts.filter((related) => {
    if (related === terms || related.isExtension !== true) return false;
    const signed = ['date', 'instant'].includes(related.signingDate.precision)
      ? related.signingDate.value?.slice(0, 10)
      : null;
    return Boolean(signed) && (!asOfDate || signed! <= asOfDate);
  });
  const seasons = new Set(
    [terms, ...signedExtensions].flatMap((contract) =>
      contract.salaries
        .filter((row) => {
          const endYear = toEndYear(row.season);
          return (
            !row.voidedByExtension &&
            endYear != null &&
            endYear >= salaryCapYear
          );
        })
        .map((row) => row.season)
    )
  );
  return seasons.size > 0 ? { contractSeasonsRemaining: seasons.size } : {};
}

function hasNonzeroTradeBonus(row: ContractSalaryTerm): boolean {
  return Number(row.tradeBonus ?? 0) !== 0;
}

function hasNonzeroBonus(row: ContractSalaryTerm): boolean {
  return (
    hasNonzeroTradeBonus(row) ||
    Number(row.incentives.likely ?? 0) !== 0 ||
    Number(row.incentives.unlikely ?? 0) !== 0
  );
}

function computePoisonPillSalary({
  projected,
  currentRow,
  evidence: rawEvidence,
  asOfInstant,
  currentSeason,
  salaryCapAtTrade,
  reasons,
  leaves,
}: {
  projected: ProjectedContract;
  currentRow: ContractSalaryTerm;
  evidence: unknown;
  asOfInstant: string;
  currentSeason: string;
  salaryCapAtTrade: number | null;
  reasons: string[];
  leaves: string[];
}): number | null {
  if (!projected.extensionEffectiveAt || !projected.rookieScaleExtension) {
    return null;
  }
  const parsed = GovernedTradeSalaryBasisEvidenceZ.safeParse(rawEvidence);
  const poison = parsed.success ? parsed.data.poisonPill : null;
  if (!poison) {
    reasons.push(
      'This Rookie Scale Extension lacks authenticated poison-pill calculation inputs.'
    );
    return null;
  }
  if (
    poison.rookieScaleExtendedUnderVii7b !== true ||
    !isZonedDateTime(poison.extensionSignedAt) ||
    !isZonedDateTime(poison.firstFollowingSalaryCapYearStartsAt)
  ) {
    reasons.push(
      'The retained poison-pill Extension identity or timing is invalid.'
    );
    return null;
  }
  if (
    poison.extensionSignedAt !== projected.extensionEffectiveAt ||
    Date.parse(asOfInstant) < Date.parse(poison.extensionSignedAt) ||
    Date.parse(asOfInstant) >=
      Date.parse(poison.firstFollowingSalaryCapYearStartsAt)
  ) {
    return null;
  }
  if (poison.originalLastSeason !== currentSeason) {
    reasons.push(
      `Poison-pill evidence identifies ${poison.originalLastSeason}, not current Season ${currentSeason}, as the last original year.`
    );
    return null;
  }

  const currentSalary = exactMoney(
    currentRow.salary,
    'Poison-pill original-term Salary',
    reasons
  );
  if (currentSalary === null) return null;
  let total = currentSalary;
  let usedPercentageBasis = false;
  for (const term of poison.extendedTerms) {
    const stateRow = projected.state.terms.salaries.find(
      (row) => row.season === term.season
    );
    if (!stateRow) {
      reasons.push(
        `Governed Contract history has no extended-term row for ${term.season}.`
      );
      return null;
    }
    let salary: number;
    if (term.salaryBasis === 'fixed') {
      if (
        term.fixedSalary === null ||
        term.salaryPercentage !== null ||
        stateRow.salary !== term.fixedSalary
      ) {
        reasons.push(
          `Fixed poison-pill Salary evidence for ${term.season} is inconsistent.`
        );
        return null;
      }
      salary = term.fixedSalary;
    } else {
      usedPercentageBasis = true;
      if (
        salaryCapAtTrade === null ||
        term.salaryPercentage === null ||
        term.fixedSalary !== null ||
        term.salaryPercentage > ORDINARY_ROOKIE_SCALE_MAX_PERCENTAGE
      ) {
        reasons.push(
          `Percentage-based poison-pill Salary for ${term.season} lacks the governed Cap or ordinary (non-Higher-Max) percentage.`
        );
        return null;
      }
      const assumedCap = salaryCapAtTrade * POISON_PILL_ASSUMED_CAP_MULTIPLIER;
      salary = assumedCap * term.salaryPercentage;
      salary = Math.min(
        salary,
        Math.max(0, term.applicableMaximumAnnualSalary - term.unlikelyBonuses)
      );
    }
    total += salary;
  }
  leaves.push('CBA2-A03.5');
  if (usedPercentageBasis) {
    leaves.push('CBA2-A03.6', 'CBA2-A03.10', 'CBA2-A03.14');
  }
  return Math.floor(total / (1 + poison.extendedTerms.length));
}

/**
 * A Rookie Scale Extension signed before the world date but starting next
 * Season, kept as its own Contract record beside the original (the starting
 * data). Until the following Salary Cap Year begins, the acquiring Team
 * counts the original's last-Season Salary as the average of that Season's
 * Salary and each extended Season's (CBA2-A03.5); the sending Team's amount
 * is unchanged. A first extended Salary below 25% of the Salary Cap at the
 * trade is read as a fixed dollar amount (SIMULATION assumption
 * rookie-extension-fixed-salary); a larger one may be a percentage of a
 * future Salary Cap (CBA2-A03.6) and needs input, unless the contract records
 * its Salary-Cap percentage (`capPercent`, owner-recorded). A recorded
 * Season's Salary is that percentage of 104.5% of the Salary Cap at the trade
 * (CBA2-A03.6); its other Seasons are fixed dollars. Returns null when no
 * such extension exists.
 */
function pendingRookieExtensionPoisonPill({
  state,
  currentRow,
  relatedContracts,
  asOfDate,
  salaryCapYear,
  salaryCap,
  reasons,
  leaves,
}: {
  state: GovernedContractState;
  currentRow: ContractSalaryTerm;
  relatedContracts: readonly GovernedContractState['terms'][];
  asOfDate: string;
  salaryCapYear: number;
  salaryCap: number | null;
  reasons: string[];
  leaves: string[];
}): {
  salary: number;
  assumed: boolean;
  total: number;
  seasons: string[];
} | null {
  const signedDay = (terms: GovernedContractState['terms']) =>
    ['date', 'instant'].includes(terms.signingDate.precision)
      ? (terms.signingDate.value?.slice(0, 10) ?? null)
      : null;
  const pending = relatedContracts.filter(
    (terms) =>
      terms !== state.terms &&
      terms.isExtension === true &&
      terms.isRookieScale === true &&
      !/renegotiat/i.test(terms.contractType ?? '') &&
      (toEndYear(terms.startSeason) ?? 0) > salaryCapYear
  );
  if (!pending.length) return null;
  const fail = (reason: string) => {
    reasons.push(reason);
    return null;
  };
  if (pending.length > 1)
    return fail(
      'More than one signed Rookie Scale Extension follows this Contract; the poison-pill Salary needs input (CBA2-A03.5).'
    );
  const extension = pending[0];
  const signed = signedDay(extension);
  if (!signed || !isDateOnly(signed))
    return fail(
      'The Rookie Scale Extension needs its signing date for the poison-pill Salary (CBA2-A03.5).'
    );
  if (signed > asOfDate) return null; // Not signed at this world date.
  const firstYear = toEndYear(extension.startSeason);
  if (
    state.terms.isRookieScale !== true ||
    state.terms.isExtension === true ||
    state.terms.endSeason !== toSeasonCode(salaryCapYear) ||
    firstYear !== salaryCapYear + 1
  )
    return fail(
      'The Rookie Scale Extension does not directly follow a Rookie Scale Contract ending this Season; the poison-pill Salary needs input (CBA2-A03.5).'
    );
  const lastYear = toEndYear(extension.endSeason);
  const rows = extension.salaries
    .filter(
      (row) =>
        !row.voidedByExtension && Number(toEndYear(row.season)) >= firstYear
    )
    .sort((a, b) => String(a.season).localeCompare(String(b.season)));
  const exact = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
  if (
    lastYear == null ||
    rows.length !== lastYear - firstYear + 1 ||
    rows.some(
      (row, index) =>
        toEndYear(row.season) !== firstYear + index || !exact(row.salary)
    ) ||
    !exact(currentRow.salary)
  )
    return fail(
      'The Rookie Scale Extension needs complete exact Salaries for every extended Season to set the poison-pill Salary (CBA2-A03.5).'
    );
  if (rows.some((row) => Number(row.incentives.likely ?? 0) !== 0))
    return fail(
      'The Rookie Scale Extension has a Likely Bonus; its poison-pill Salary needs input (CBA2-A03.5).'
    );
  // A recorded Salary-Cap percentage (owner-recorded on the contract) sets
  // that Season's Salary from the assumed first extended-term Salary Cap
  // (CBA2-A03.6); the other Seasons are fixed dollars.
  const recorded = rows[0].capPercent !== undefined;
  if (!recorded && rows.some((row) => row.capPercent !== undefined))
    return fail(
      'The Rookie Scale Extension records a Salary-Cap percentage for a later Season but not its first; the poison-pill Salary needs input (CBA2-A03.6).'
    );
  if (recorded) {
    if (salaryCap === null)
      return fail(
        'The poison-pill Salary needs the Salary Cap at the trade (CBA2-A03.6).'
      );
    // CBA2-A03.14: no Higher Max credit, so a first-Season percentage above
    // the ordinary 25% maximum is not an ordinary case.
    if (rows[0].capPercent! > ORDINARY_ROOKIE_SCALE_MAX_PERCENTAGE * 100)
      return fail(
        'The Rookie Scale Extension is recorded above 25% of the Salary Cap; its poison-pill Salary needs input (CBA2-A03.10, CBA2-A03.14).'
      );
    if (
      rows.some(
        (row) =>
          row.capPercent !== undefined &&
          Number(row.incentives.unlikely ?? 0) !== 0
      )
    )
      return fail(
        'The Rookie Scale Extension has an Unlikely Bonus in a percentage Season; the poison-pill maximum test needs input (CBA2-A03.10).'
      );
  } else if (salaryCap === null || rows[0].salary! >= salaryCap * 0.25) {
    return fail(
      'This Rookie Scale Extension may be a percentage of a future Salary Cap; the poison-pill Salary needs its contracted percentage (CBA2-A03.5, CBA2-A03.6).'
    );
  }
  // A trade bonus an earlier saved trade recorded on a Season is Salary in
  // that Season (CBA2-A04.15), so it stays in the average.
  const earned = [currentRow, ...rows].map((row) =>
    hasNonzeroTradeBonus(row) ? recordedTradeBonus(row) : 0
  );
  if (earned.some((amount) => amount === null))
    return fail(
      'A Season in the poison-pill average has a trade bonus that does not match its cap hit; the poison-pill Salary needs input (CBA2-A03.5).'
    );
  const assumedCap = recorded
    ? salaryCap! * POISON_PILL_ASSUMED_CAP_MULTIPLIER
    : null;
  const total =
    rows.reduce(
      (sum, row) =>
        sum +
        (row.capPercent !== undefined
          ? (assumedCap! * row.capPercent) / 100
          : row.salary!),
      currentRow.salary
    ) + earned.reduce<number>((sum, amount) => sum + amount!, 0);
  leaves.push('CBA2-A03.5');
  if (recorded) leaves.push('CBA2-A03.6', 'CBA2-A03.14');
  return {
    salary: Math.floor(total / (1 + rows.length)),
    assumed: !recorded,
    total,
    seasons: [currentRow.season!, ...rows.map((row) => row.season!)],
  };
}

/**
 * First-round Rookie Scale Contracts often record the full Salary (Base
 * Compensation plus a Likely Bonus for Summer League and conditioning) in
 * `salary`, with the Likely Bonus also listed and only the Base Compensation
 * protected. Owner said in chat (2026-12-11): teams routinely sign first-round
 * picks at 120% of scale and make part of that first-year total a Likely
 * Bonus. When a row shows that exact shape (cap hit = salary, protection =
 * salary minus the Likely Bonus), its Base Compensation is salary minus the
 * Likely Bonus (SIMULATION assumption rookie-likely-bonus-in-salary).
 */
function splitRookieLikelyBonus(state: GovernedContractState): {
  state: GovernedContractState;
  applied: boolean;
} {
  if (state.terms.isRookieScale !== true || state.terms.isExtension === true) {
    return { state, applied: false };
  }
  let applied = false;
  const salaries = state.terms.salaries.map((row) => {
    const likely = row.incentives.likely;
    if (
      typeof likely !== 'number' ||
      !Number.isSafeInteger(likely) ||
      likely <= 0 ||
      typeof row.salary !== 'number' ||
      !Number.isSafeInteger(row.salary) ||
      row.capHit !== row.salary ||
      row.guaranteedAmount !== row.salary - likely ||
      row.guaranteeSchedule.length > 0
    ) {
      return row;
    }
    applied = true;
    return {
      ...row,
      salary: row.salary - likely,
      guaranteed: true,
      guaranteedAmount: row.salary - likely,
    };
  });
  return applied
    ? { state: { ...state, terms: { ...state.terms, salaries } }, applied }
    : { state, applied };
}

/**
 * A traded Contract's cap hit can include the trade bonus paid on that earlier
 * trade (CBA2-A04.15) without a separate field for it. When the Contract has a
 * trade bonus, the player is no longer with his signing team, and the cap hit
 * exceeds Base Compensation plus the Likely Bonus by no more than 15% of Base
 * Compensation, the difference is read as that earlier bonus (SIMULATION
 * assumption earlier-trade-bonus-in-cap-hit). Returns null otherwise.
 */
function earlierTradeBonusInCapHit(
  terms: GovernedContractState['terms'],
  teamId: string,
  row: ContractSalaryTerm
): { amount: number; assumed: boolean } | null {
  // A bonus a saved trade recorded on the Contract (tradeBonusAmendment.ts).
  const recorded = recordedTradeBonus(row);
  if (recorded !== null) return { amount: recorded, assumed: false };
  if (Number(row.tradeBonus ?? 0) !== 0) return null;
  const kicker = terms.bonuses.tradeKickerPercent;
  const signingTeam = terms.signingTeam?.trim().toUpperCase() ?? null;
  const likely = row.incentives.likely ?? 0;
  if (
    kicker === null ||
    !(kicker > 0) ||
    signingTeam === null ||
    !/^[A-Z]{2,3}$/.test(signingTeam) ||
    signingTeam === teamId.toUpperCase() ||
    typeof row.capHit !== 'number' ||
    !Number.isSafeInteger(row.capHit) ||
    typeof row.salary !== 'number' ||
    !Number.isSafeInteger(row.salary) ||
    !Number.isSafeInteger(likely)
  ) {
    return null;
  }
  const extra = row.capHit - row.salary - likely;
  return extra > 0 && extra <= Math.floor(row.salary * 0.15)
    ? { amount: extra, assumed: true }
    : null;
}

/**
 * The trade bonus an earlier saved trade recorded on this Season, when the
 * cap hit agrees: Base Compensation plus the Likely Bonus plus that bonus.
 */
function recordedTradeBonus(row: ContractSalaryTerm): number | null {
  const bonus = row.tradeBonus;
  const likely = row.incentives.likely ?? 0;
  return typeof bonus === 'number' &&
    Number.isSafeInteger(bonus) &&
    bonus > 0 &&
    typeof row.salary === 'number' &&
    Number.isSafeInteger(row.salary) &&
    Number.isSafeInteger(likely) &&
    row.capHit === row.salary + likely + bonus
    ? bonus
    : null;
}

function computeReadyBasis({
  projected,
  calendar,
  worldId,
  teamId,
  playerId,
  asOfDate,
  salaryCapYear,
  salaryCapAtTrade,
  acquisitionHistory,
  draftYear,
  draftPick,
  relatedContracts = [],
  relatedProofs,
  amendmentContracts,
  historicalContracts = [],
  yearsOfService,
}: {
  historicalContracts?: TradeTimingContext['historicalContracts'];
  /** bio.draftPick, for the Rookie Scale trade-bonus limit (CBA2-A04.4). */
  draftPick?: unknown;
  /** Each related Contract's history version, for recording a trade bonus on it. */
  relatedProofs?: ReadonlyMap<
    GovernedContractState['terms'],
    RelatedContractProof
  >;
  /** bio.experience for the CBA2-A04.9 trade-bonus maximum. */
  yearsOfService?: unknown;
  relatedContracts?: readonly GovernedContractState['terms'][];
  amendmentContracts?: readonly GovernedContractState['terms'][];
  draftYear?: unknown;
  acquisitionHistory?: unknown;
  projected: ProjectedContract;
  calendar: GovernedCalendarResolution;
  worldId: string;
  teamId: string;
  playerId: string;
  asOfDate: string;
  salaryCapYear: number;
  salaryCapAtTrade: number | null;
}): GovernedTradeSalaryBasis {
  const reasons: string[] = [];
  const leaves: string[] = [];
  const season = toSeasonCode(salaryCapYear);
  const rookieBonus = splitRookieLikelyBonus(projected.state);
  const state = rookieBonus.state;
  if (
    /^two[- ]?way$/i.test(state.terms.signedUsing ?? '') &&
    !isTwoWayTradePlayer(state.terms)
  ) {
    reasons.push(
      'The retained signing method says Two-Way but the Contract type does not; clarify the Contract type before salary matching.'
    );
  }
  const currentRow = state.terms.salaries.find((row) => row.season === season);
  const opening = calendar.regularSeasonOpening?.value ?? null;
  const closing = calendar.regularSeasonClosing?.value ?? null;
  const calendarRecord = calendar.record;
  if (!season || !currentRow || !opening || !closing || !calendarRecord) {
    return unavailable({
      status: 'needs-input',
      worldId,
      teamId,
      playerId,
      contractId: state.contractId,
      asOfDate,
      salaryCapYear,
      reasons: [
        'Current Contract Salary or governed Regular Season calendar is unavailable.',
      ],
    });
  }
  const currentSalary = exactMoney(
    currentRow.salary,
    `${season} Base Compensation`,
    reasons
  );
  if (
    currentRow.guaranteedAmount != null &&
    currentSalary != null &&
    currentRow.guaranteedAmount > currentSalary
  ) {
    reasons.push(
      `${season} protection exceeds Base Compensation in the retained source; the conflicting guarantee needs input.`
    );
  }
  if (
    hasNonzeroTradeBonus(currentRow) &&
    recordedTradeBonus(currentRow) === null
  ) {
    reasons.push(
      `${season} has a recorded trade bonus that does not match its cap hit; this needs input.`
    );
  }
  // CBA2-C06.1 / CBA2-C06.2: a Likely Bonus is part of Salary; an Unlikely
  // Bonus is not (it moves Apron Team Salary through the team's books; see
  // tradePerformanceBonus.ts). The Contract's likely/unlikely label is used as
  // recorded: the CBA2-A03.7 re-test against each team's preceding season
  // needs bonus criteria the source does not carry (SIMULATION assumption
  // bonus-classification-as-labeled).
  const likelyBonus = exactMoney(
    currentRow.incentives.likely ?? 0,
    `${season} Likely Bonus`,
    reasons
  );
  const unlikelyBonus = exactMoney(
    currentRow.incentives.unlikely ?? 0,
    `${season} Unlikely Bonus`,
    reasons
  );
  const hasPerformanceBonus =
    (likelyBonus ?? 0) > 0 || (unlikelyBonus ?? 0) > 0;
  // A zero/one-YOS Minimum uplift (CBA2-C07.3) changes Apron Team Salary,
  // not the Salary used for matching. The team's books carry it, and the
  // trade moves that row with the player (tradeMinimumUplift.ts).
  const evidence = GovernedTradeSalaryBasisEvidenceZ.safeParse(
    state.terms.tradeSalaryBasisEvidence
  );
  if (calendarRecord.authority === 'official') {
    const timingContext = {
      relatedContracts: [state.terms, ...relatedContracts],
      historicalContracts,
    };
    reasons.push(
      ...signingTradeRestrictions(
        state.terms,
        asOfDate,
        draftYear,
        timingContext
      )
    );
    for (const terms of amendmentContracts ?? [
      state.terms,
      ...relatedContracts,
    ])
      reasons.push(
        ...amendmentTradeRestrictions(
          terms,
          asOfDate,
          salaryCapYear,
          timingContext
        )
      );
    leaves.push('CBA2-L03.16', 'CBA2-L03.17', 'CBA2-L03.18');
    if (
      (amendmentContracts ?? [state.terms, ...relatedContracts]).some(
        (terms) =>
          (terms.isExtension && !terms.isRookieScale) ||
          /renegotiat/i.test(terms.contractType ?? '')
      )
    )
      leaves.push('CBA2-A10.4', 'CBA2-A10.5', 'CBA2-A10.7', 'CBA2-A10.10');
  }
  // The trade deadline is a named SIMULATION assumption for the official
  // calendar seasons only; software-test calendars keep it unavailable.
  const deadline =
    calendarRecord.authority === 'official'
      ? simulationTradeDeadline(salaryCapYear)
      : null;
  const afterDeadline = deadline !== null && asOfDate > deadline.date;
  const deadlineLabel = deadline
    ? `${deadline.date}, 3 p.m. ET, a SIMULATION assumption; a trade dated that day counts as before it`
    : '';
  if (afterDeadline && asOfDate <= closing) {
    // CBA2-L03.15: trades stop at the deadline and resume the day after the
    // last Regular Season game.
    reasons.push(
      `No trades are allowed from the trade deadline (${deadlineLabel}) through the last Regular Season game (${closing}) (CBA2-L03.15).`
    );
  }
  // Frozen V1 date: NBA Communications' 2026 Finals game notes identify
  // NYK/SAS as the remaining teams. Standard players are conservatively
  // treated as postseason roster members; Two-Way players cannot be members
  // (By-Laws 6.05(c)). No pick-only or receiving-team prohibition is added.
  if (
    calendarRecord.authority === 'official' &&
    asOfDate === '2026-06-05' &&
    ['NYK', 'SAS'].includes(teamId) &&
    !isTwoWayTradePlayer(state.terms)
  ) {
    reasons.push(
      'This team is still in the postseason on June 5. Its Standard Contract players are treated as postseason roster members and cannot be traded (CBA2-L03.15; SIMULATION postseason-roster assumption).'
    );
    leaves.push('CBA2-L03.15');
  }
  // CBA2-L03.14: after the deadline, a player may not be traded during the
  // last or possible last Season of the Contract. Next Season continues only
  // when its row exists and any option on it is resolved in the continuing
  // direction: an exercised Player or Team Option, or a declined ETO
  // (exercising an ETO ends the Contract; governedOptionDecision.ts).
  const nextSeasonRow = state.terms.salaries.find(
    (row) =>
      row.season === toSeasonCode(salaryCapYear + 1) && !row.voidedByExtension
  );
  const nextOptionUsed = nextSeasonRow?.optionUsed ?? null;
  const nextSeasonContinues =
    !!nextSeasonRow &&
    (nextSeasonRow.option == null ||
      (nextSeasonRow.option === 'ETO'
        ? nextOptionUsed === false
        : nextOptionUsed === true));
  if (afterDeadline && !nextSeasonContinues) {
    reasons.push(
      nextSeasonRow && nextOptionUsed === null
        ? `After the trade deadline (${deadlineLabel}) a player cannot be traded while next Season's ${nextSeasonRow.option} is undecided, because this may be the Contract's last Season (CBA2-L03.14).`
        : `After the trade deadline (${deadlineLabel}) a player cannot be traded in the last Season of the Contract (CBA2-L03.14).`
    );
  }
  const deadlineLeaves = afterDeadline ? ['CBA2-L03.14', 'CBA2-L03.15'] : [];
  let method: GovernedTradeSalaryBasis['method'] = 'ordinary-protection';
  let dailyEarningAssumed = false;
  let minimumScaleAssumed = false;
  let restOfSeasonMinimumAssumed = false;
  const firstGame: FirstGameGuarantee = {
    seasonKey: season,
    opening,
    assumptionAllowed: deadline !== null,
    assumed: false,
  };
  const unlisted: UnlistedProtection = { assumed: false, january10: false };
  let outgoingSalary: number | null = null;
  const twoWay = isTwoWayTradePlayer(state.terms);
  if (twoWay) {
    // A zero matching amount is a rule result, never a fabricated cash salary.
    // Authenticate the current Contract before admitting this new mixed path.
    method = 'two-way-exclusion';
    outgoingSalary = 0;
    leaves.push(
      'CBA2-A02.14',
      'CBA2-L03.13',
      'CBA2-L03.14',
      'CBA2-C20.11',
      'CBA2-C20.12'
    );
    const signed = state.terms.signingDate;
    const signingDay = signed.value?.slice(0, 10);
    if (
      !['date', 'instant'].includes(signed.precision) ||
      !signingDay ||
      !isDateOnly(signingDay)
    ) {
      reasons.push(
        'Two-Way assignment requires a governed signing date for the thirty-day restriction.'
      );
    } else if (
      Date.parse(`${asOfDate}T00:00:00Z`) <=
      Date.parse(`${signingDay}T00:00:00Z`) + 30 * 86_400_000
    ) {
      reasons.push(
        'Two-Way assignment is within thirty days of signing, or the date-only anniversary still needs exact timing.'
      );
    }
    const nextRow = state.terms.salaries.find(
      (row) =>
        row.season === toSeasonCode(salaryCapYear + 1) && !row.voidedByExtension
    );
    const endSeason = state.terms.endSeason;
    const endYear = toEndYear(endSeason);
    const startYear = toEndYear(state.terms.startSeason);
    if (
      startYear == null ||
      endYear == null ||
      startYear > salaryCapYear ||
      endYear < startYear ||
      endYear - startYear > 1
    ) {
      reasons.push(
        'A governed Two-Way Contract must cover one or two Seasons (CBA2-C20.11).'
      );
    }
    if (
      !endSeason ||
      endSeason !== toSeasonCode(endYear) ||
      endYear == null ||
      endYear < salaryCapYear ||
      endYear > salaryCapYear + 1
    ) {
      reasons.push(
        'Two-Way assignment needs the governed current Contract term ending in this or the following Salary Cap Year.'
      );
    }
    const endsThisSeason = endSeason === season;
    // With a named deadline the general CBA2-L03.14 check above already
    // refuses an expiring Contract after it; before it, assignment is open.
    if (
      asOfDate >= opening &&
      (endsThisSeason || !nextRow) &&
      !(deadline !== null && endsThisSeason)
    ) {
      reasons.push(
        endsThisSeason && asOfDate > closing
          ? 'An expiring Two-Way Contract cannot be assigned after the trade deadline (CBA2-L03.14).'
          : endsThisSeason
            ? 'An expiring Two-Way Contract needs the exact governed trade deadline before assignment can be admitted.'
            : 'Two-Way assignment needs governed continuing Contract terms; missing next-season terms do not establish expiry.'
      );
    }
    if (state.terms.salaries.some((row) => row.option != null)) {
      reasons.push('A Two-Way Contract cannot carry an Option Year.');
    }
  } else if (currentSalary !== null) {
    if (asOfDate >= `${salaryCapYear}-01-08` && asOfDate <= closing) {
      method = 'january-8-deemed-full';
      outgoingSalary = currentSalary;
      leaves.push('CBA2-A03.2');
    } else if (asOfDate > closing) {
      method = 'postseason-lesser-of';
      const nextSeason = toSeasonCode(salaryCapYear + 1);
      const nextRow = state.terms.salaries.find(
        (row) => row.season === nextSeason
      );
      if (!nextSeason || !nextRow) {
        reasons.push(
          `Post-season salary basis requires governed ${nextSeason ?? 'next-Season'} terms.`
        );
      } else {
        const nextSalary = exactMoney(
          nextRow.salary,
          `${nextSeason} Base Compensation`,
          reasons
        );
        const nextProtected = protectedAmountAsOf(
          nextRow,
          asOfDate,
          nextSeason,
          reasons,
          firstGame,
          unlisted
        );
        if (nextSalary !== null && nextProtected !== null) {
          outgoingSalary = Math.min(currentSalary, nextProtected);
          leaves.push('CBA2-A03.1', 'CBA2-A03.3');
        }
      }
    } else {
      const protectedAmount = protectedAmountAsOf(
        currentRow,
        asOfDate,
        season,
        reasons,
        firstGame,
        unlisted
      );
      if (protectedAmount !== null) {
        let earnedAmount = asOfDate < opening ? 0 : null;
        if (protectedAmount >= currentSalary) earnedAmount = currentSalary;
        if (earnedAmount === null && evidence.success) {
          earnedAmount =
            evidence.data.earnedBaseCompensation.find(
              (entry) => entry.season === season && entry.asOfDate === asOfDate
            )?.amount ?? null;
        }
        if (earnedAmount === null) {
          // Labeled SIMULATION assumption: earned evenly by Regular Season day,
          // the day count the trade-bonus basis already uses (CBA2-A04.16).
          // A Contract signed after the Regular Season began earns from its
          // signing day (CBA2-C19.13).
          const payStart = regularSeasonPayStart(
            state.terms,
            salaryCapYear,
            opening,
            closing
          );
          const days =
            deadline && payStart
              ? regularSeasonDaysEarned(asOfDate, payStart, closing)
              : null;
          if (days) {
            earnedAmount =
              currentSalary -
              Math.floor(
                (currentSalary * (days.total - days.earned)) / days.total
              );
            dailyEarningAssumed = true;
          }
        }
        if (earnedAmount === null) {
          reasons.push(
            `${season} is partially protected and exact earned Base Compensation is unavailable for ${asOfDate}.`
          );
        } else {
          let reimbursement = 0;
          const isOneYearMinimum =
            state.terms.contractLength === 1 &&
            /minimum/i.test(state.terms.signedUsing ?? '');
          if (isOneYearMinimum && protectedAmount < currentSalary) {
            const minimum = evidence.success
              ? evidence.data.oneYearMinimum
              : null;
            const derived =
              minimum?.qualifies || !deadline
                ? null
                : derivedOneYearMinimumReimbursement({
                    terms: state.terms,
                    row: currentRow,
                    salary: currentSalary,
                    yearsOfService,
                    salaryCapYear,
                    asOfDate,
                    opening,
                    closing,
                  });
            if (minimum?.qualifies) {
              reimbursement = minimum.leagueReimbursedUnearnedPortion;
              leaves.push('CBA2-A03.12');
            } else if (derived && 'amount' in derived) {
              reimbursement = derived.amount;
              leaves.push('CBA2-A03.12', 'CBA2-C05.1', 'CBA2-C05.3');
              if (derived.restOfSeason) {
                leaves.push('CBA2-C19.13', 'CBA2-C19.16');
                restOfSeasonMinimumAssumed = true;
              }
              dailyEarningAssumed = true;
              minimumScaleAssumed = true;
            } else {
              reasons.push(
                derived?.reason ??
                  'One-year Minimum Contract reimbursement authority is unavailable.'
              );
            }
          }
          outgoingSalary = Math.min(
            currentSalary,
            Math.max(protectedAmount, earnedAmount + reimbursement)
          );
          leaves.push('CBA2-A03.1');
        }
      }
    }
  }

  const asOfInstant = `${asOfDate}T23:59:59Z`;
  let poisonPillIncomingSalary = computePoisonPillSalary({
    projected: { ...projected, state },
    currentRow,
    evidence: state.terms.tradeSalaryBasisEvidence,
    asOfInstant,
    currentSeason: season,
    salaryCapAtTrade,
    reasons,
    leaves,
  });
  // Starting data keeps a signed future Rookie Scale Extension as its own
  // record; an in-world extension is handled above from its evidence.
  const pendingPoisonPill =
    poisonPillIncomingSalary === null && !twoWay
      ? pendingRookieExtensionPoisonPill({
          state,
          currentRow,
          relatedContracts,
          asOfDate,
          salaryCapYear,
          salaryCap: salaryCapAtTrade ?? officialSalaryCap(salaryCapYear),
          reasons,
          leaves,
        })
      : null;
  if (pendingPoisonPill) poisonPillIncomingSalary = pendingPoisonPill.salary;
  let salaryWithLikelyBonus = currentSalary;
  let earlierTradeBonusAssumed = false;
  if (hasPerformanceBonus && currentSalary !== null) {
    if (twoWay) {
      reasons.push(
        `${season} has Performance Bonuses on a Two-Way Contract; their trade treatment needs input.`
      );
    } else if (
      (method !== 'ordinary-protection' &&
        method !== 'january-8-deemed-full') ||
      (outgoingSalary !== null && outgoingSalary !== currentSalary)
    ) {
      reasons.push(
        `${season} has Performance Bonuses on a Contract that is not fully protected at this date; their trade Salary needs input.`
      );
    } else if (poisonPillIncomingSalary !== null) {
      reasons.push(
        `${season} has Performance Bonuses on a Contract with a poison-pill incoming Salary; their trade Salary needs input.`
      );
    } else if (
      (likelyBonus ?? 0) > 0 &&
      (currentRow.capHit == null || !Number.isFinite(currentRow.capHit))
    ) {
      // Team books fall back to the bare Salary without a recorded cap hit,
      // so the Likely Bonus would be counted here but not in the books.
      reasons.push(
        `${season} has a Likely Bonus but no recorded cap hit, so the team books cannot include it; this needs input.`
      );
    } else if (
      currentRow.capHit != null &&
      currentRow.capHit !== currentSalary + (likelyBonus ?? 0) &&
      earlierTradeBonusInCapHit(state.terms, teamId, currentRow) === null
    ) {
      reasons.push(
        `${season} recorded cap hit does not equal Base Compensation plus the Likely Bonus; the conflict needs input.`
      );
    } else if (likelyBonus !== null && outgoingSalary !== null) {
      // CBA2-A04.15: an earlier trade's bonus already sits in the cap hit.
      const earlierTradeBonus = earlierTradeBonusInCapHit(
        state.terms,
        teamId,
        currentRow
      );
      salaryWithLikelyBonus =
        currentSalary + likelyBonus + (earlierTradeBonus?.amount ?? 0);
      outgoingSalary = salaryWithLikelyBonus;
      leaves.push('CBA2-C06.1', 'CBA2-C06.2');
      if (earlierTradeBonus) {
        leaves.push('CBA2-A04.15');
        earlierTradeBonusAssumed = earlierTradeBonus.assumed;
      }
    }
  }
  if (
    !hasPerformanceBonus &&
    currentSalary !== null &&
    outgoingSalary !== null &&
    (method === 'ordinary-protection' || method === 'january-8-deemed-full') &&
    outgoingSalary === currentSalary &&
    !twoWay &&
    // A pending Extension's poison-pill average already counts a recorded
    // bonus (pendingRookieExtensionPoisonPill), so the outgoing Salary may
    // count it too; an inferred one stays out.
    (poisonPillIncomingSalary === null ||
      (pendingPoisonPill !== null && recordedTradeBonus(currentRow) !== null))
  ) {
    const earlierTradeBonus = earlierTradeBonusInCapHit(
      state.terms,
      teamId,
      currentRow
    );
    if (earlierTradeBonus !== null) {
      salaryWithLikelyBonus = currentSalary + earlierTradeBonus.amount;
      outgoingSalary = salaryWithLikelyBonus;
      leaves.push('CBA2-A04.15');
      earlierTradeBonusAssumed = earlierTradeBonus.assumed;
    }
  }
  if (
    recordedTradeBonus(currentRow) !== null &&
    !leaves.includes('CBA2-A04.15')
  ) {
    reasons.push(
      `${season} has a recorded trade bonus on a Contract whose trade Salary is not settled at this date; this needs input.`
    );
  }
  const tradeBonus =
    salaryWithLikelyBonus === null
      ? null
      : computeTradeBonusAllocation({
          terms: state.terms,
          teamId,
          salaryCapYear,
          asOfDate,
          regularSeasonOpening: opening,
          regularSeasonClosing: closing,
          salaryCap: salaryCapAtTrade,
          yearsOfService:
            typeof yearsOfService === 'number' &&
            Number.isInteger(yearsOfService) &&
            yearsOfService >= 0
              ? yearsOfService
              : null,
          tradeYearSalary: salaryWithLikelyBonus,
          tradeYearUnlikelyBonus: unlikelyBonus ?? 0,
          relatedContracts,
          salaryCapFor: contractSalaryCap,
          amendedInWorld: projected.extensionEffectiveAt !== null,
          priorSeasonSalaryElsewhere: priorSeasonSalaryFrom(
            [relatedContracts, historicalContracts.map((entry) => entry.terms)],
            salaryCapYear
          ),
          tradeAcquisitionDates: tradeAcquisitionDatesFor(
            acquisitionHistory,
            playerId,
            teamId
          ),
          rookieScaleMaximum: (() => {
            const year = bioInteger(draftYear);
            const pick = bioInteger(draftPick);
            return year === null || pick === null
              ? null
              : rookieScaleMaximumFor({ draftYear: year, pick, season });
          })(),
          protectedAmountAt: (row) =>
            protectedAmountAsOf(
              row,
              asOfDate,
              row.season ?? 'season',
              [],
              firstGame
            ),
        });
  if (tradeBonus?.status === 'needs-input') reasons.push(...tradeBonus.reasons);
  let poisonPillWithTradeBonus = false;
  let extensionProof: RelatedContractProof | null = null;
  if (tradeBonus?.status === 'ready') {
    const paid = tradeBonus.allocations.filter((entry) => entry.amount > 0);
    if (
      !twoWay &&
      poisonPillIncomingSalary !== null &&
      pendingPoisonPill &&
      tradeBonus.spanningExtension &&
      paid.every((entry) => pendingPoisonPill.seasons.includes(entry.season))
    ) {
      // The acquiring Team's poison-pill average (CBA2-A03.5) counts each
      // Season's trade-bonus allocation as Salary in that Season (CBA2-A04.15),
      // as the Contract stands once the trade pays the bonus (SIMULATION
      // assumption poison-pill-with-trade-bonus).
      poisonPillIncomingSalary = Math.floor(
        (pendingPoisonPill.total +
          paid.reduce((sum, entry) => sum + entry.amount, 0)) /
          pendingPoisonPill.seasons.length
      );
      poisonPillWithTradeBonus = true;
    }
    if (
      twoWay ||
      (poisonPillIncomingSalary !== null && !poisonPillWithTradeBonus)
    ) {
      reasons.push(
        'This Contract has both a trade bonus and a special incoming Salary (Two-Way or poison pill); that case needs input.'
      );
    } else {
      leaves.push(...TRADE_BONUS_LEAVES, ...tradeBonus.canonLeafIds);
    }
    if (tradeBonus.spanningExtension) {
      extensionProof = relatedProofs?.get(tradeBonus.spanningExtension) ?? null;
    }
  }
  const tradeBonusAssumptions =
    tradeBonus && tradeBonus.status !== 'needs-input'
      ? tradeBonus.assumptionIds
      : [];
  if (reasons.length > 0 || currentSalary === null || outgoingSalary === null) {
    return unavailable({
      status: 'needs-input',
      worldId,
      teamId,
      playerId,
      contractId: state.contractId,
      asOfDate,
      salaryCapYear,
      reasons,
      ...(deadline
        ? {
            assumptionIds: [
              deadline.assumptionId,
              ...(historicalContracts.length
                ? ['historical-contract-timing-context']
                : []),
              ...(asOfDate === '2026-06-05'
                ? ['june5-postseason-rosters']
                : []),
            ],
          }
        : {}),
    });
  }
  const aggregationFacts = contractAggregationFacts({
    state,
    teamId,
    asOfDate,
    salaryCapYear,
    regularSeasonEnd: closing,
    history: acquisitionHistory,
  });
  return GovernedTradeSalaryBasisZ.parse({
    authorityVersion: 1,
    status: 'ready',
    worldId,
    teamId,
    playerId,
    contractId: state.contractId,
    asOfDate,
    salaryCapYear,
    method,
    currentSalary: salaryWithLikelyBonus,
    outgoingSalary,
    // CBA2-A04.8 / A04.15: the trade-year allocation joins the receiver's Salary.
    incomingSalary: twoWay
      ? 0
      : salaryWithLikelyBonus! +
        (tradeBonus?.status === 'ready' ? tradeBonus.tradeYearAllocation : 0),
    ...(tradeBonus?.status === 'ready'
      ? {
          tradeBonus: {
            percent: tradeBonus.percent,
            calculationBasis: tradeBonus.calculationBasis,
            statedBonus: tradeBonus.statedBonus,
            allocations: tradeBonus.allocations,
            tradeYearAllocation: tradeBonus.tradeYearAllocation,
            maximumReduction: tradeBonus.maximumReduction,
            allocationWeights: tradeBonus.allocationWeights,
            tradeYearRoom: tradeBonus.tradeYearRoom,
            ...(tradeBonus.spanningExtension?.startSeason && extensionProof
              ? {
                  extension: {
                    firstSeason: tradeBonus.spanningExtension.startSeason,
                    ...extensionProof,
                  },
                }
              : {}),
            ...(poisonPillWithTradeBonus && pendingPoisonPill
              ? {
                  poisonPillBase: {
                    total: pendingPoisonPill.total,
                    seasons: pendingPoisonPill.seasons.length,
                  },
                }
              : {}),
          },
        }
      : {}),
    poisonPillIncomingSalary,
    ...(twoWay
      ? { twoWayContractEndYear: toEndYear(state.terms.endSeason) }
      : {}),
    ...(!twoWay &&
    isMinimumExceptionContract(state.terms, relatedContracts, asOfDate)
      ? { minimumExceptionAcquisition: true }
      : {}),
    ...contractSeasonsRemaining(
      state.terms,
      salaryCapYear,
      relatedContracts,
      asOfDate
    ),
    aggregationFacts,
    ...(deadline
      ? {
          assumptionIds: [
            deadline.assumptionId,
            ...(historicalContracts.length
              ? ['historical-contract-timing-context']
              : []),
            ...(asOfDate === '2026-06-05' ? ['june5-postseason-rosters'] : []),
            ...(aggregationFacts.acquisition.status === 'baseline-assumption'
              ? ['starting-roster-acquisitions']
              : []),
            ...(aggregationFacts.minimumTradedPlayer === true
              ? ['minimum-stacking-classification']
              : []),
            ...(hasPerformanceBonus ? ['bonus-classification-as-labeled'] : []),
            ...tradeBonusAssumptions.filter(
              (id) =>
                !dailyEarningAssumed || id !== 'regular-season-daily-earning'
            ),
            ...(dailyEarningAssumed ? ['regular-season-daily-earning'] : []),
            ...(firstGame.assumed ? ['first-game-within-first-week'] : []),
            ...(unlisted.assumed ? ['unlisted-protection-steps-none'] : []),
            ...(pendingPoisonPill?.assumed
              ? ['rookie-extension-fixed-salary']
              : []),
            ...(poisonPillWithTradeBonus
              ? ['poison-pill-with-trade-bonus']
              : []),
            ...(minimumScaleAssumed
              ? [MINIMUM_SCALE_ROUNDING_ASSUMPTION_ID]
              : []),
            ...(restOfSeasonMinimumAssumed
              ? ['rest-of-season-minimum-rounding']
              : []),
            ...(rookieBonus.applied ? ['rookie-likely-bonus-in-salary'] : []),
            ...(earlierTradeBonusAssumed
              ? ['earlier-trade-bonus-in-cap-hit']
              : []),
          ],
        }
      : {}),
    canonLeafIds: [
      ...new Set([
        ...leaves,
        ...deadlineLeaves,
        ...(unlisted.january10 ? ['CBA2-R02.2'] : []),
      ]),
    ],
    reasons: [],
    proof: {
      ledgerId: projected.manifest.ledger.ledgerId,
      ledgerVersion: projected.manifest.ledger.ledgerVersion,
      contractVersion: projected.manifest.resultingContractVersion,
      stateDigest: projected.manifest.resultingStateDigest,
      calendarRecordId: calendarRecord.recordId,
      calendarRecordVersion: calendarRecord.recordVersion,
      calendarSourceRecordId: calendarRecord.sourceRecordId,
      calendarSourceRecordVersion: calendarRecord.sourceRecordVersion,
    },
  });
}

export function resolveGovernedTradeSalaryBasis(input: {
  relatedContracts?: readonly GovernedContractState['terms'][];
  amendmentContracts?: readonly GovernedContractState['terms'][];
  draftYear?: unknown;
  draftPick?: unknown;
  relatedProofs?: ReadonlyMap<
    GovernedContractState['terms'],
    RelatedContractProof
  >;
  contractState: GovernedContractState;
  contractManifest: LifecycleProjectionManifest;
  extensionEffectiveAt?: string | null;
  calendar: GovernedCalendarResolution;
  worldId: string;
  teamId: string;
  playerId: string;
  asOfDate: string;
  salaryCapYear: number;
  salaryCapAtTrade?: number | null;
  acquisitionHistory?: unknown;
  /** The extension extended a Rookie Scale Contract proper (CBA VII §7(b)). */
  rookieScaleExtension?: boolean;
  /** bio.experience for the CBA2-A04.9 trade-bonus maximum. */
  yearsOfService?: unknown;
  /** Public contract history rows for this player. */
  historicalContracts?: TradeTimingContext['historicalContracts'];
}): GovernedTradeSalaryBasis {
  if (!isDateOnly(input.asOfDate)) {
    throw new Error(
      'Governed Trade Machine salary basis requires a YYYY-MM-DD world date.'
    );
  }
  return computeReadyBasis({
    projected: {
      state: input.contractState,
      manifest: input.contractManifest,
      extensionEffectiveAt: input.extensionEffectiveAt ?? null,
      // Without the contract history, the state's own label stands in.
      rookieScaleExtension:
        input.rookieScaleExtension ??
        input.contractState.terms.isRookieScale === true,
    },
    calendar: input.calendar,
    worldId: input.worldId,
    teamId: input.teamId,
    playerId: input.playerId,
    asOfDate: input.asOfDate,
    salaryCapYear: input.salaryCapYear,
    salaryCapAtTrade: input.salaryCapAtTrade ?? null,
    acquisitionHistory: input.acquisitionHistory,
    draftYear: input.draftYear,
    draftPick: input.draftPick,
    relatedProofs: input.relatedProofs,
    yearsOfService: input.yearsOfService,
    relatedContracts: input.relatedContracts,
    amendmentContracts: input.amendmentContracts,
    historicalContracts: input.historicalContracts,
  });
}

export async function loadWorldGovernedTradeSalaryBasisEntries({
  worldId,
  teamId,
  rosterPlayerIds,
  worldTeams,
  worldAsOfDate,
  salaryCapYear,
  tradeBonusLedgers,
  tradeBonusExtensionLedgers,
}: {
  worldId: string;
  teamId: string;
  rosterPlayerIds: readonly string[];
  worldTeams?: readonly unknown[];
  worldAsOfDate: string;
  salaryCapYear: number;
  /** Receives the current Contract history of each player with a payable trade bonus. */
  tradeBonusLedgers?: Map<string, ContractEventLedgerPayload>;
  /**
   * Receives the history of the signed Extension still to start that a
   * payable trade bonus also covers (CBA2-A04.25), by player.
   */
  tradeBonusExtensionLedgers?: Map<string, ContractEventLedgerPayload>;
}): Promise<ReadonlyMap<string, GovernedTradeSalaryBasis>> {
  if (!isDateOnly(worldAsOfDate)) {
    throw new Error(
      'Governed Trade Machine salary basis requires a YYYY-MM-DD world date.'
    );
  }
  if (!teamId.trim()) {
    throw new Error(
      'Governed Trade Machine salary basis requires a Team identity.'
    );
  }
  const [documents, metadata, resolvedWorldTeams] = await Promise.all([
    listWorldContractBaselines(worldId),
    getWorldMetadata(worldId),
    worldTeams ? Promise.resolve(worldTeams) : getLeague(worldId),
  ]);
  const compatibility = resolveContractBaselineWorldCompatibility(metadata);
  if (!compatibility.compatible) throw new Error(compatibility.message);
  const software = teamSoftwareSeason(
    resolvedWorldTeams.find((value) => {
      const team = value as { teamCode?: string; id?: string };
      return (team.teamCode ?? team.id) === teamId;
    }),
    salaryCapYear
  );
  const seasonEnvelope = resolveGovernedSeasonEnvelope({
    asOfDate: `${worldAsOfDate}T23:59:59Z`,
    salaryCapYear,
    requiredAuthority: software ? 'software-test' : 'official',
    ...(software ? { registry: softwareSeasonRegistry([software]) } : {}),
    team: { teamId, teamCode: teamId, worldId },
  });
  if (seasonEnvelope.calendar.state !== 'available') {
    throw new Error(
      seasonEnvelope.calendar.unavailableReason ||
        'Governed Regular Season calendar is unavailable.'
    );
  }
  const salaryCapResolution = seasonEnvelope.systemLevels['salary-cap'];
  const salaryCapAtTrade =
    salaryCapResolution.state === 'available'
      ? salaryCapResolution.amount
      : null;
  const overlayByLedgerId =
    collectUniqueWorldContractEventLedgers(resolvedWorldTeams);
  // The hash-pinned public contract history (the accepted June 5 release's
  // salary rows, without source identity) is prior compensation context only. It cannot replace current books, source roots or Contract terms.
  // Failure leaves affected predicates unavailable instead of blocking unrelated players.
  const historicalRelease =
    !software &&
    salaryCapYear === 2027 &&
    (
      metadata?.simulationFinancialBaseline as
        | { classification?: unknown }
        | undefined
    )?.classification === 'SIMULATION'
      ? await loadPublicContractHistory().catch(() => null)
      : null;
  const projectedByPlayer = new Map<string, ProjectedContract[]>();
  const amendmentContractsByPlayer = new Map<
    string,
    GovernedContractState['terms'][]
  >();
  const relatedContractsByPlayer = new Map<
    string,
    GovernedContractState['terms'][]
  >();
  const relatedProofs = new Map<
    GovernedContractState['terms'],
    RelatedContractProof
  >();
  const relatedLedgers = new Map<
    GovernedContractState['terms'],
    ContractEventLedgerPayload
  >();
  const rosterPlayerIdSet = new Set(
    rosterPlayerIds.map((playerId) => playerId.trim()).filter(Boolean)
  );
  const baselineLedgers = documents.flatMap((document) => document.ledgers);
  const baselineIds = new Set(baselineLedgers.map((ledger) => ledger.ledgerId));
  const candidates: ContractEventLedgerPayload[] = [];
  for (const baseline of baselineLedgers) {
    const authority = resolveGovernedOptionLedgerAuthority({
      baselineLedger: baseline,
      overlayLedger: overlayByLedgerId.get(baseline.ledgerId),
      baselineSalaryCapYear:
        compatibility.metadata.contractBaselineSalaryCapYear,
    });
    candidates.push(authority.currentLedger);
  }
  for (const overlay of overlayByLedgerId.values()) {
    if (!baselineIds.has(overlay.ledgerId)) candidates.push(overlay);
  }

  for (const input of candidates) {
    const candidatePlayerId = input.events[0]?.playerId;
    if (!candidatePlayerId || !rosterPlayerIdSet.has(candidatePlayerId))
      continue;
    const ledger = createContractEventLedger(input);
    const contractId = ledger.events[0]?.contractId;
    if (!contractId) continue;
    const projection = projectContractStateAsOf({
      ledger,
      worldId,
      contractId,
      asOfDate: `${worldAsOfDate}T23:59:59Z`,
      salaryCapYear,
    });
    if (projection.state === 'projected' && projection.contractState) {
      const related = relatedContractsByPlayer.get(candidatePlayerId) ?? [];
      related.push(projection.contractState.terms);
      relatedContractsByPlayer.set(candidatePlayerId, related);
      relatedProofs.set(projection.contractState.terms, {
        contractId: projection.contractState.contractId,
        ledgerId: ledger.ledgerId,
        ledgerVersion: ledger.ledgerVersion,
        contractVersion: projection.contractState.contractVersion,
        stateDigest: projection.contractState.stateDigest,
      });
      relatedLedgers.set(projection.contractState.terms, input);
      const amendments =
        amendmentContractsByPlayer.get(candidatePlayerId) ?? [];
      amendments.push(
        ...projectAmendmentTimingTerms(
          projection.contractState.terms,
          projection.consumedEvents
        )
      );
      amendmentContractsByPlayer.set(candidatePlayerId, amendments);
    }
    if (
      projection.state !== 'projected' ||
      !projection.contractState ||
      !projection.manifest ||
      !projection.contractState.terms.salaries.some(
        (row) => row.season === toSeasonCode(salaryCapYear)
      )
    ) {
      continue;
    }
    const latestExtension =
      projection.consumedEvents
        .filter((event) => event.eventKind === 'extension')
        .at(-1) ?? null;
    const extensionEffectiveAt = latestExtension?.effectiveAt ?? null;
    // Taken from the contract it extended, not the extension's own label,
    // which extensions saved before 2026-12-07 copied from that contract.
    const extendedTerms = latestExtension
      ? projection.consumedEvents.find(
          (event) =>
            event.resultingContractVersion ===
            latestExtension.predecessorContractVersion
        )?.resultingState.terms
      : null;
    const list = projectedByPlayer.get(projection.contractState.playerId) ?? [];
    list.push({
      state: projection.contractState,
      manifest: projection.manifest,
      extensionEffectiveAt,
      rookieScaleExtension:
        extendedTerms?.isRookieScale === true &&
        extendedTerms.isExtension !== true,
      ledger: input,
    });
    projectedByPlayer.set(projection.contractState.playerId, list);
  }

  const result = new Map<string, GovernedTradeSalaryBasis>();
  const rosterBios = new Map(
    resolvedWorldTeams.flatMap((value) =>
      ((value as { players?: Record<string, unknown>[] }).players ?? []).map(
        (player) =>
          [
            resolveTradeSalaryBasisPlayerId(player),
            player.bio as
              | {
                  draftYear?: unknown;
                  draftPick?: unknown;
                  experience?: unknown;
                }
              | undefined,
          ] as const
      )
    )
  );
  for (const playerId of rosterPlayerIds) {
    const projected = projectedByPlayer.get(playerId) ?? [];
    if (projected.length !== 1) {
      result.set(
        playerId,
        unavailable({
          status: 'incompatible',
          worldId,
          teamId,
          playerId,
          asOfDate: worldAsOfDate,
          salaryCapYear,
          reasons: [
            projected.length === 0
              ? 'No governed current Contract was found for this roster player.'
              : 'More than one governed current Contract claims this roster player and Salary Cap Year.',
          ],
        })
      );
      continue;
    }
    const basis = computeReadyBasis({
      projected: projected[0],
      calendar: seasonEnvelope.calendar,
      worldId,
      teamId,
      playerId,
      asOfDate: worldAsOfDate,
      salaryCapYear,
      salaryCapAtTrade,
      draftYear: rosterBios.get(playerId)?.draftYear,
      draftPick: rosterBios.get(playerId)?.draftPick,
      yearsOfService: rosterBios.get(playerId)?.experience,
      relatedContracts: relatedContractsByPlayer.get(playerId),
      relatedProofs,
      amendmentContracts: amendmentContractsByPlayer.get(playerId),
      historicalContracts: historicalRelease?.contracts
        .filter((record) => record.playerId === playerId)
        .map((record) => ({
          terms: record.terms,
          effectiveAt: historicalRelease.effectiveAt,
        })),
      acquisitionHistory: (
        resolvedWorldTeams.find((value) => {
          const team = value as { teamCode?: string; id?: string };
          return (team.teamCode ?? team.id) === teamId;
        }) as { tradeAcquisitionHistory?: unknown } | undefined
      )?.tradeAcquisitionHistory,
    });
    result.set(playerId, basis);
    if (
      tradeBonusLedgers &&
      projected[0].ledger &&
      basis.tradeBonus?.allocations.some((entry) => entry.amount > 0)
    ) {
      tradeBonusLedgers.set(playerId, projected[0].ledger);
      const extension = basis.tradeBonus?.extension;
      const extensionLedger = extension
        ? [...relatedLedgers.entries()].find(
            ([terms, ledger]) =>
              ledger.ledgerId === extension.ledgerId &&
              relatedContractsByPlayer.get(playerId)?.includes(terms)
          )?.[1]
        : undefined;
      if (tradeBonusExtensionLedgers && extensionLedger) {
        tradeBonusExtensionLedgers.set(playerId, extensionLedger);
      }
    }
  }
  return result;
}

/** This team's trade acquisitions of the player, or null if unreadable. */
function tradeAcquisitionDatesFor(
  history: unknown,
  playerId: string,
  teamId: string
): string[] | null {
  if (history == null) return [];
  const parsed = TradeAcquisitionHistoryZ.safeParse(history);
  if (!parsed.success) return null;
  return parsed.data.entries
    .filter(
      (entry) =>
        entry.playerId === playerId &&
        entry.teamCode.toUpperCase() === teamId.toUpperCase()
    )
    .map((entry) => entry.acquiredAt);
}

export function attachGovernedTradeSalaryBasisToRoster<
  TPlayer extends Record<string, unknown>,
>(
  players: readonly TPlayer[] | null | undefined,
  entries: ReadonlyMap<string, GovernedTradeSalaryBasis>
): TPlayer[] {
  return (players ?? []).map((player) => {
    const playerId = resolveTradeSalaryBasisPlayerId(player);
    const authority = entries.get(playerId);
    return authority
      ? { ...player, governedTradeSalaryBasis: authority }
      : player;
  });
}

/**
 * Records why a team's salary authority could not be loaded on each roster
 * player, so a blocked trade states the real cause instead of a generic
 * "missing" reason. It never supplies a salary.
 */
export function attachGovernedTradeSalaryBasisLoadErrorToRoster<
  TPlayer extends Record<string, unknown>,
>(players: readonly TPlayer[] | null | undefined, message: string): TPlayer[] {
  return (players ?? []).map((player) => ({
    ...player,
    governedTradeSalaryBasisLoadError: message,
  }));
}

export function resolveTradeSalaryBasisPlayerId(
  player: Record<string, unknown>
): string {
  return String(
    player.id ??
      player.player_id ??
      player.playerId ??
      (player.bio && typeof player.bio === 'object'
        ? (player.bio as Record<string, unknown>).playerId
        : '')
  ).trim();
}

export { SALARY_BASIS_LEAVES as GOVERNED_TRADE_SALARY_BASIS_LEAVES };

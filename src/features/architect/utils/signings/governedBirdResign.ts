/**
 * Re-signing your own free agent with his Bird rights (Veteran Free Agent
 * Exception, pinned CBA2-C14.10 to C14.22). The Bird type and the prior
 * salary come from the team's rights history, never from the request, so a
 * caller cannot pick a richer route than the player qualifies for (C14.22).
 */
import {
  futureSigningMinimumIssue,
  futureSigningMinimums,
  minimumSigningSeasonDays,
  prorateSigningMinimum,
} from './minimumSigningProration';
import { minimumAnnualSalaryScale } from '../governedSeason/minimumAnnualSalaryScale';
import { toSeasonCode } from '@/features/architect/utils/seasonFormat';
import {
  createRightsEventLedger,
  projectRightsStateAsOf,
  type BirdRightsType,
  type FreeAgentAmountKind,
  type RightsEstablishedEvent,
} from '@/features/architect/utils/rightsHistory';
import type { ArchitectMutationContract } from '@/features/architect/utils/mutationPipeline.types';

/** The one pipeline route for a Bird re-sign; the type comes from the ledger. */
export const BIRD_RIGHTS_MECHANISM = 'BIRD_RIGHTS';

// Only the re-sign form's own label. "Full Bird", "Bird" and the like are
// existing sign-and-trade and history labels and keep their old routes.
const BIRD_LABELS = new Set(['birdrights']);

export function isBirdRightsLabel(value: unknown): boolean {
  return BIRD_LABELS.has(String(value ?? '').toLowerCase().replace(/[^a-z]/g, ''));
}

/** Saved with the Contract; trade timing reads these labels (CBA2-L03.18). */
const SIGNED_USING: Record<BirdRightsType, string> = {
  'Full Bird': 'Bird',
  'Early Bird': 'Early Bird',
  'Non-Bird': 'Non-Bird',
};

const ROUTE_LEAVES: Record<BirdRightsType, readonly string[]> = {
  'Full Bird': ['CBA2-C14.10', 'CBA2-C14.11', 'CBA2-C14.12'],
  'Early Bird': ['CBA2-C14.13', 'CBA2-C14.14', 'CBA2-C14.15'],
  'Non-Bird': ['CBA2-C14.16', 'CBA2-C14.17', 'CBA2-C14.18'],
};

export type GovernedBirdResign = Readonly<{
  birdType: BirdRightsType;
  signedUsing: string;
  firstYearCeiling: number;
  priorRegularSalary: number;
  applicableMinimum: number;
  applicableMaximum: number;
  rightsLedgerId: string;
  rightsLedgerVersion: number;
  rightsEventIds: readonly string[];
  canonLeafIds: readonly string[];
}>;

export type GovernedBirdResignResult =
  | { status: 'complete'; resign: GovernedBirdResign }
  | { status: 'needs-input' | 'blocked'; reasons: readonly string[] };

const money = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;

const dollars = (value: number) => `$${value.toLocaleString('en-US')}`;

const MONTHS = [
  'jan', 'feb', 'mar', 'apr', 'may', 'jun',
  'jul', 'aug', 'sep', 'oct', 'nov', 'dec',
];

/** "1986-08-28" or "Aug 28, 1986"; anything else is unknown. */
export function parseBirthdate(value: unknown): string | null {
  const text = String(value ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const match = text.match(/^([A-Za-z]{3})[a-z]*\.? (\d{1,2}), (\d{4})$/);
  if (!match) return null;
  const month = MONTHS.indexOf(match[1].toLowerCase());
  if (month < 0) return null;
  return `${match[3]}-${String(month + 1).padStart(2, '0')}-${match[2].padStart(2, '0')}`;
}

function currentAmount(
  root: RightsEstablishedEvent,
  kind: FreeAgentAmountKind,
  salaryCapYear: number
): number | null {
  const rows = root.amountRecords.filter(
    (row) =>
      row.kind === kind &&
      row.salaryCapYear === salaryCapYear &&
      row.recordStatus === 'current'
  );
  return rows.length === 1 ? money(rows[0].amount) : null;
}

type BirdResignContext = {
  ledger: unknown;
  worldId: string;
  teamId: string;
  playerId: string;
  asOfDate: string;
  salaryCapYear: number;
};

/** Shared limits for the offer form and the independent check at signing.
 * Higher Early Bird or RFA amounts can require an additional source fact. */
export function resolveBirdResignLimits({
  ledger: ledgerInput,
  worldId,
  teamId,
  playerId,
  asOfDate,
  salaryCapYear,
}: BirdResignContext):
  | { status: 'needs-input' | 'blocked'; reasons: readonly string[] }
  | {
      status: 'complete';
      limits: Omit<GovernedBirdResign, 'canonLeafIds' | 'signedUsing'> & {
        minYears: number;
        maxYears: number;
        raisePct: number;
        aboveCeilingNeeds: string | null;
        futureMinimums?: number[];
      };
    } {
  if (ledgerInput == null) {
    return {
      status: 'needs-input',
      reasons: ['This team holds no Bird rights for this player.'],
    };
  }
  const projection = projectRightsStateAsOf({
    ledger: ledgerInput,
    worldId,
    teamId,
    playerId,
    asOfDate,
    salaryCapYear,
    allowUnknownFreeAgentAmount: true,
  });
  if (projection.status === 'renounced') {
    return {
      status: 'blocked',
      reasons: ['This team renounced his rights, so it cannot re-sign him with Bird rights.'],
    };
  }
  if (
    projection.status !== 'available' ||
    !projection.ledgerReference ||
    !projection.signingBirdType ||
    projection.signingBirdType === 'None'
  ) {
    const reason = projection.reasons[0] ?? '';
    return {
      status: 'needs-input',
      reasons: [
        !reason || reason.startsWith('No complete governed rights history')
          ? 'This team holds no Bird rights for this player.'
          : reason,
      ],
    };
  }
  const ledger = createRightsEventLedger(ledgerInput);
  const rootKey = projection.consumedEventIds[0];
  const root = ledger.events.find(
    (event) => `${event.eventId}@v${event.eventVersion}` === rootKey
  );
  if (!root || root.eventKind !== 'rights-established') {
    return {
      status: 'needs-input',
      reasons: ['The rights history has no starting record for this player.'],
    };
  }

  const birdType = projection.signingBirdType;
  const priorRegularSalary = currentAmount(root, 'prior-regular-salary', salaryCapYear);
  const annualMinimum = currentAmount(root, 'applicable-minimum-salary', salaryCapYear);
  const applicableMaximum = currentAmount(root, 'applicable-maximum-salary', salaryCapYear);
  if (priorRegularSalary === null || annualMinimum === null || applicableMaximum === null) {
    return {
      status: 'needs-input',
      reasons: ['The rights history lacks his prior salary, minimum or maximum for this season.'],
    };
  }

  // First-year ceiling.
  let ceiling: number;
  let aboveCeilingNeeds: string | null = null;
  if (birdType === 'Full Bird') {
    ceiling = applicableMaximum;
  } else if (birdType === 'Early Bird') {
    // (A) 175% of prior Regular Salary. (B) 105% of the prior season's
    // Average Player Salary is not recorded, so above (A) needs that figure.
    ceiling = Math.min(applicableMaximum, Math.floor((priorRegularSalary * 7) / 4));
    if (ceiling < applicableMaximum) {
      aboveCeilingNeeds = `Above ${dollars(ceiling)} (175% of his prior salary), an Early Bird re-sign needs last season's Average Player Salary, which is not recorded yet.`;
    }
  } else {
    // (A) 120% of prior Regular Salary, (B) 120% of the minimum, (C) the
    // Qualifying Offer. The Qualifying Offer amount is not read here.
    ceiling = Math.min(
      applicableMaximum,
      Math.max(
        Math.floor((priorRegularSalary * 6) / 5),
        Math.floor((annualMinimum * 6) / 5)
      )
    );
    if (projection.freeAgentStatus === 'RFA' && ceiling < applicableMaximum) {
      aboveCeilingNeeds = `Above ${dollars(ceiling)}, a Non-Bird re-sign of a restricted free agent needs his Qualifying Offer amount.`;
    }
  }
  const days = minimumSigningSeasonDays(asOfDate, salaryCapYear);
  return {
    status: 'complete',
    limits: {
      birdType,
      priorRegularSalary,
      // C19.14/.16 reduce the current salary floor only. C14.16 above
      // explicitly uses Minimum Annual Salary for the Non-Bird ceiling.
      applicableMinimum: prorateSigningMinimum(annualMinimum, days),
      futureMinimums: futureSigningMinimums(days, salaryCapYear, annualMinimum),
      applicableMaximum,
      firstYearCeiling: ceiling,
      aboveCeilingNeeds,
      minYears: birdType === 'Early Bird' ? 2 : 1,
      maxYears: birdType === 'Full Bird' ? 5 : 4,
      raisePct: birdType === 'Non-Bird' ? 0.05 : 0.08,
      rightsLedgerId: projection.ledgerReference.ledgerId,
      rightsLedgerVersion: projection.ledgerReference.ledgerVersion,
      rightsEventIds: projection.consumedEventIds,
    },
  };
}

/** C14.12/.15/.18 use the first salary for both raises and cuts.
 * Whole dollars, with the rate expressed as an exact fraction. */
export function birdAnnualChangeLimit(first: number, raisePct: number) {
  return raisePct === 0.05 ? Math.floor(first / 20) : Math.floor((first * 2) / 25);
}

export function resolveGovernedBirdResign({
  contract,
  birthdate,
  ...context
}: BirdResignContext & {
  contract: ArchitectMutationContract | null | undefined;
  birthdate?: unknown;
}): GovernedBirdResignResult {
  const result = resolveBirdResignLimits(context);
  if (result.status !== 'complete') return result;
  const { salaryCapYear } = context;
  const {
    birdType, minYears, maxYears, raisePct, aboveCeilingNeeds,
    firstYearCeiling: ceiling, applicableMinimum, applicableMaximum,
  } = result.limits;
  const reasons: string[] = [];
  const leaves = new Set<string>(['CBA2-C14.22', ...ROUTE_LEAVES[birdType]]);
  const rows = Array.isArray(contract?.salariesByYear) ? contract.salariesByYear : [];
  const salaries = rows.map((row) => money(row.salary));
  if (!rows.length || salaries.some((salary) => salary === null || salary === 0)) {
    return {
      status: 'needs-input',
      reasons: ['Every season of the new contract needs an exact salary.'],
    };
  }
  const exact = salaries as number[];
  const first = exact[0];

  // Bonuses use separate ceilings and raise bases (C14.12/.15/.18); not built yet.
  const hasBonus =
    Number(contract?.tradeKicker ?? 0) !== 0 ||
    rows.some(
      (row) =>
        Number(row.tradeBonus ?? 0) !== 0 ||
        Number(row.incentives?.likely ?? 0) !== 0 ||
        Number(row.incentives?.unlikely ?? 0) !== 0
    );
  if (hasBonus) {
    reasons.push('Bonuses on a Bird re-sign are not supported yet; use salary only.');
  }

  // Options: at most one, in the final season only.
  const optionIndexes = rows
    .map((row, index) => (row.option || row.optionType ? index : -1))
    .filter((index) => index >= 0);
  if (
    optionIndexes.length > 1 ||
    (optionIndexes.length === 1 && optionIndexes[0] !== rows.length - 1)
  ) {
    reasons.push('A Bird re-sign may have one option, and only in its final season.');
  }
  const nonOptionSeasons = rows.length - optionIndexes.length;

  // Length: C14.11 (5), C14.14 (2 to 4, option year not counted toward 2), C14.17 (4).
  if (rows.length > maxYears) {
    reasons.push(`A ${birdType} re-sign can cover at most ${maxYears} seasons.`);
  }
  if (birdType === 'Early Bird' && nonOptionSeasons < minYears) {
    reasons.push('An Early Bird re-sign must cover at least two seasons, not counting an option year.');
  }

  if (aboveCeilingNeeds && first > ceiling && first <= applicableMaximum) {
    return { status: 'needs-input', reasons: [aboveCeilingNeeds] };
  }
  if (first > ceiling) {
    reasons.push(
      `First-year salary ${dollars(first)} is above the ${birdType} limit of ${dollars(ceiling)}.`
    );
  }
  const days = minimumSigningSeasonDays(context.asOfDate, salaryCapYear);
  if (days?.inRegularSeason) {
    const twoYearAmount = minimumAnnualSalaryScale(salaryCapYear)?.[2]?.[0];
    const reimbursed = rows.length === 1 && first === applicableMinimum && twoYearAmount
      ? Math.min(first, prorateSigningMinimum(twoYearAmount, days))
      : null;
    if (rows.some((row) => row.capHit != null && row.capHit !== (reimbursed ?? row.salary))) {
      reasons.push('The cap hit must reflect the salary and any one-season minimum reimbursement.');
    }
  }
  const upcomingIssue = futureSigningMinimumIssue(exact, result.limits.futureMinimums);
  if (upcomingIssue) reasons.push(upcomingIssue);
  if (first < applicableMinimum) {
    reasons.push(
      `First-year salary ${dollars(first)} is below his minimum of ${dollars(applicableMinimum)}.`
    );
  }

  const step = birdAnnualChangeLimit(first, raisePct);
  exact.slice(1).forEach((salary, index) => {
    if (Math.abs(salary - exact[index]) > step) {
      reasons.push(
        `Season ${index + 2} changes salary by more than ${Math.round(raisePct * 100)}% of the first year (${dollars(step)}).`
      );
    }
  });

  // Over-38 rule (C17.1/.2): four or more seasons covering a season that
  // starts after he turns 38 change how the salary counts. Not built yet.
  if (rows.length >= 4) {
    leaves.add('CBA2-C17.1').add('CBA2-C17.2');
    const born = parseBirthdate(birthdate);
    const lastSeasonStart = salaryCapYear - 1 + rows.length - 1;
    if (!born) {
      reasons.push('A re-sign of four or more seasons needs his birthdate (Over-38 rule).');
    } else if (born <= `${lastSeasonStart - 38}-10-01`) {
      reasons.push(
        'He is 38 or older in a season this contract covers; contracts of four or more seasons for him are not supported yet (Over-38 rule).'
      );
    }
  }

  rows.forEach((row, index) => {
    if (row.season !== toSeasonCode(salaryCapYear + index)) {
      reasons.push(`Salary row ${index + 1} is assigned to the wrong season.`);
    }
  });

  if (reasons.length) {
    return { status: 'blocked', reasons: Object.freeze([...new Set(reasons)]) };
  }
  return {
    status: 'complete',
    resign: Object.freeze({
      birdType,
      signedUsing: SIGNED_USING[birdType],
      firstYearCeiling: ceiling,
      priorRegularSalary: result.limits.priorRegularSalary,
      applicableMinimum,
      applicableMaximum,
      rightsLedgerId: result.limits.rightsLedgerId,
      rightsLedgerVersion: result.limits.rightsLedgerVersion,
      rightsEventIds: result.limits.rightsEventIds,
      canonLeafIds: Object.freeze([...leaves]),
    }),
  };
}

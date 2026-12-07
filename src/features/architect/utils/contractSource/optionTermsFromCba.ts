/**
 * Undecided options in the retained contract pages carry no deadline or
 * option terms (the source records a date only once a decision is made).
 * Until each contract's own terms are collected, they come from the CBA
 * (owner decision, 2026-12-07: "Option 1 for now with a note that we need to
 * update it to the actual information in the future"):
 *
 *   - Rookie Scale Team Options: due October 31 two Salary Cap Years before
 *     the option Season, the next business day on a weekend (CBA VIII §1(a)).
 *   - Other Options: due 5:00 p.m. Eastern on June 29 before the option Season
 *     (CBA XII §4), the latest a contract may set.
 *   - Option terms: no conditions (XII §3); the option Season keeps the prior
 *     Season's terms and protection (XII §1(v), §2(a)(v)); notice by personal
 *     delivery, email, or certified or registered mail (VIII §1(a)), copied
 *     to the Players Association (XII §5).
 *   - Player Option protection: alternative A, protection before exercise
 *     (XII §2(a)(A)); of the two it never understates what a team owes.
 *
 * Decisions the source missed (deadline already passed) come from the owner's
 * option-decisions file. A second-round pick's contract is not a Rookie Scale
 * Contract (CBA I §1(jjj): a First Round Pick's initial contract).
 */
import type {
  ContractSalaryTerm,
  ContractTemporalValue,
  GovernedContractTerms,
  GovernedOptionDecisionTerms,
} from '@/schemas/governedContractState';

/** The owner's option-decisions supplement. */
export type OptionDecisionFacts = {
  decisions: readonly {
    playerId: string;
    season: string;
    option: 'TO' | 'PO';
    exercised: boolean;
    /** The deadline the decision was made by (exact day not recorded). */
    decidedBy: string;
    source: string;
  }[];
};

export const OPTION_TERMS_PLACEHOLDER_NOTE =
  'Option deadlines and terms are the CBA rules, not each contract’s own terms: replace them with the actual contract information when it is collected.';

const endYear = (season: string | null) => {
  const match = /^(\d{4})-\d{2}$/.exec(season ?? '');
  return match ? Number(match[1]) + 1 : null;
};

/** US Eastern UTC offset on a date (daylight time: second Sunday of March to first Sunday of November). */
function easternOffset(date: string): string {
  const year = Number(date.slice(0, 4));
  const nthSunday = (month: number, n: number) => {
    const first = new Date(Date.UTC(year, month, 1)).getUTCDay();
    return 1 + ((7 - first) % 7) + (n - 1) * 7;
  };
  const md = date.slice(5);
  const start = `03-${String(nthSunday(2, 2)).padStart(2, '0')}`;
  const end = `11-${String(nthSunday(10, 1)).padStart(2, '0')}`;
  return md >= start && md < end ? '-04:00' : '-05:00';
}

const eastern = (date: string, time: string): ContractTemporalValue => {
  const value = `${date}T${time}${easternOffset(date)}`;
  return { precision: 'instant', value, rawValue: 'CBA rule (placeholder)' };
};
const unknown = (): ContractTemporalValue => ({ precision: 'unknown', value: null, rawValue: null });

/** October 31 two Salary Cap Years before the option Season; Monday when it falls on a weekend. */
export function rookieScaleOptionDeadlineDate(optionSeasonEndYear: number): string {
  const october31 = new Date(Date.UTC(optionSeasonEndYear - 2, 9, 31));
  const day = october31.getUTCDay();
  if (day === 6) october31.setUTCDate(33);
  if (day === 0) october31.setUTCDate(32);
  return october31.toISOString().slice(0, 10);
}

function optionTerms(
  row: ContractSalaryTerm,
  index: number,
  rookieScale: boolean,
  seasonEnd: number
): GovernedOptionDecisionTerms {
  const playerOption = row.option === 'PO';
  return {
    termsVersion: 1,
    conditional: false,
    // Rookie options open the day after the earlier Season ends (VIII §1(a));
    // others are taken as open from the start of the preceding Salary Cap
    // Year. Both are July 1 two Salary Cap Years before the option Season.
    decisionWindowOpensAt: eastern(`${seasonEnd - 2}-07-01`, '00:00:00'),
    // A declined option ends the contract at the close of the prior Season.
    contractEndsAt: eastern(`${seasonEnd - 1}-06-30`, '23:59:59'),
    nonCompensationTermsMatchPriorSeason: true,
    compensationProtectionMatchesPriorSeason: true,
    rookieScaleOptionOrdinal: rookieScale ? (index === 2 ? 'third' : index === 3 ? 'fourth' : null) : null,
    rookieScaleFourthSeasonTermsMatchThird: rookieScale && index === 3 ? true : null,
    playerOptionProtectionAlternative: playerOption ? 'A' : null,
    preExerciseProtectionApplies: playerOption ? true : null,
    teamLastGameAt: unknown(),
    rfaDeclarationDeadline: eastern(`${seasonEnd - 1}-06-25`, '00:00:00'),
    etoOrigin: null,
    etoAddedDuringOriginalTerm: null,
    allowedNoticeMethods: ['personal-delivery', 'email', 'certified-mail', 'registered-mail'],
    noticeRecipient: row.option === 'TO' ? 'player' : 'team',
    leagueForwardingRequired: true,
  };
}

/**
 * Applies the owner's recorded decisions, the Rookie Scale draft-round rule,
 * and CBA deadlines and terms to a contract's undecided options.
 */
export function applyOptionFacts(
  terms: GovernedContractTerms,
  input: { playerId: string; draftRound: number | null; decisions: OptionDecisionFacts }
): void {
  if (input.draftRound === 2) terms.isRookieScale = false;
  const rookieScale = terms.isRookieScale === true && terms.isExtension !== true;
  terms.salaries.forEach((row, index) => {
    if (!row.option || row.option === 'ETO' || row.optionUsed !== null) return;
    const seasonEnd = endYear(row.season);
    if (seasonEnd === null) return;
    const decision = input.decisions.decisions.find(
      (entry) =>
        entry.playerId === input.playerId && entry.season === row.season && entry.option === row.option
    );
    if (decision) {
      row.optionUsed = decision.exercised;
      row.optionDecisionDate = { precision: 'date', value: decision.decidedBy, rawValue: decision.source };
      return;
    }
    const rookieOption = rookieScale && row.option === 'TO';
    row.optionDecisionDeadline = rookieOption
      ? eastern(rookieScaleOptionDeadlineDate(seasonEnd), '17:00:00')
      : eastern(`${seasonEnd - 1}-06-29`, '17:00:00');
    row.optionDecisionTerms = optionTerms(row, index, rookieOption, seasonEnd);
  });
}

/**
 * Whether declining each ordinary option would make the player a Restricted
 * Free Agent: three or fewer Years of Service as of the June 30 after the
 * contract's last Season (CBA XI §4(b)). Years of Service are the player's
 * retained count through the Season before the release's, plus each later
 * Season up to that June 30 (the player is taken to stay on a roster).
 */
export function applyRfaRelevance(
  terms: GovernedContractTerms,
  input: {
    yearsOfService: number | null;
    salaryCapYear: number;
    factsThrough: string;
    sourceIdentity: Record<string, unknown>;
  }
): void {
  terms.salaries.forEach((row) => {
    const optionTerms = row.optionDecisionTerms;
    if (!optionTerms || row.option === 'ETO' || optionTerms.rookieScaleOptionOrdinal) return;
    const seasonEnd = endYear(row.season);
    if (seasonEnd === null) return;
    const yearsAtExpiry =
      input.yearsOfService === null
        ? null
        : input.yearsOfService + Math.max(0, seasonEnd - input.salaryCapYear);
    optionTerms.rfaRelevanceEvidence = {
      evidenceVersion: 1,
      status: yearsAtExpiry === null ? 'unknown' : 'derived',
      declineFreeAgencyStatus: yearsAtExpiry === null ? null : yearsAtExpiry <= 3 ? 'RFA' : 'UFA',
      salaryCapYear: seasonEnd,
      observedAt: { precision: 'date', value: input.factsThrough, rawValue: input.factsThrough },
      sourceIdentity: input.sourceIdentity,
    };
  });
}

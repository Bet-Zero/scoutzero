/**
 * Extension evidence for one contract, built with the contract record from
 * the release's retained sources: the contract page, the NBA's records for the
 * player (transactions, honors, teams by season) and the league's season
 * figures. Pure and deterministic, so the source check reproduces it.
 *
 * Signing times are not published: dates get one standard time (noon
 * Eastern), a named assumption. Facts that cannot be established stay null
 * and the extension rules name what is missing.
 */
import type {
  ContractTemporalValue,
  GovernedContractTerms,
} from '@/schemas/governedContractState';
import type {
  GovernedExtensionCompensation,
  GovernedExtensionContractEvidence,
  GovernedExtensionLeagueEvidence,
} from '@/schemas/governedExtension';

/** The NBA's records for one player (the player-history supplement). */
export type PlayerHistoryFacts = {
  playerId: string;
  /** Regular seasons on a roster through the season before the release's. */
  yearsOfService: number | null;
  transactions: readonly {
    date: string;
    kind: string;
    team: string | null;
    fromTeam?: string | null;
  }[];
  awards: readonly { season: string; award: 'MVP' | 'DPOY' | 'ALL_NBA' }[];
  teamSeasons: Readonly<Record<string, readonly string[]>>;
};

/** The league's season figures (the league-season supplement). */
export type LeagueSeasonFacts = {
  /** Salary Cap Year of the release's season (2027 for 2026-27). */
  signingSalaryCapYear: number;
  /** Official Salary Cap by Salary Cap Year. */
  salaryCaps: Readonly<Record<string, number>>;
  /** Null when no published figure is retained. */
  estimatedAveragePlayerSalary: number | null;
  /**
   * Estimated Average Player Salary by Salary Cap Year ("2027" for 2026-27),
   * for extensions signed in earlier seasons. Recorded by hand from the
   * yearly published cap figures; absent for older releases.
   */
  estimatedAveragePlayerSalaries?: Readonly<Record<string, number>>;
  moratoriumEndsAt: string;
  regularSeasonFirstDay: string;
  /** First regular-season game day by season ("2026-27": "2026-10-20"). */
  firstGameDays: Readonly<Record<string, string>>;
  document: {
    provider: string;
    url: string;
    path: string;
    sha256: string;
    bytes: number;
    retrievedAt: string;
    publishedAt: string;
  };
};

export type ExtensionEvidenceInput = {
  terms: GovernedContractTerms;
  teamId: string;
  bio: { draftedBy: string | null; draftYear: number | null };
  sourceIdentity: GovernedExtensionContractEvidence['sourceIdentity'];
  history: PlayerHistoryFacts;
  historyObservedAt: string;
  factsThrough: string;
  league: LeagueSeasonFacts;
};

/** The NBA player-movement feed starts on this date. */
export const TRANSACTIONS_COVERAGE_START = '2015-07-01';

const endYear = (season: string | null) => {
  const match = /^(\d{4})-(\d{2})$/.exec(season ?? '');
  return match ? Number(match[1]) + 1 : null;
};
const seasonOf = (endYearValue: number) =>
  `${endYearValue - 1}-${String(endYearValue).slice(-2)}`;
/** The season a date falls in: July through June. */
const seasonEndYearOfDate = (date: string) =>
  Number(date.slice(5, 7)) >= 7 ? Number(date.slice(0, 4)) + 1 : Number(date.slice(0, 4));

/** US Eastern offset on a date: daylight time from the second Sunday of March to the first Sunday of November. */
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

/** A published date at the standard time (noon Eastern): signing times are not public. */
export function standardInstant(date: string, rawValue: string | null = date): ContractTemporalValue {
  return { precision: 'instant', value: `${date}T12:00:00${easternOffset(date)}`, rawValue };
}

const unknownTemporal = (): ContractTemporalValue => ({ precision: 'unknown', value: null, rawValue: null });

function originalCompensation(terms: GovernedContractTerms): GovernedExtensionCompensation[] | null {
  const rows: GovernedExtensionCompensation[] = [];
  for (const row of terms.salaries) {
    if (!row.season || row.salary === null) return null;
    const bonuses: GovernedExtensionCompensation['bonuses'] = [];
    if ((row.incentives.likely ?? 0) > 0)
      bonuses.push({ bonusId: 'likely-incentives', classification: 'likely', amount: row.incentives.likely! });
    if ((row.incentives.unlikely ?? 0) > 0)
      bonuses.push({ bonusId: 'unlikely-incentives', classification: 'unlikely', amount: row.incentives.unlikely! });
    rows.push({
      season: row.season,
      salaryExcludingIncentive: row.salary,
      regularSalary: row.salary,
      bonuses,
    });
  }
  return rows;
}

const SIGNINGS = new Set(['signed', 're-signed']);

/**
 * Whether the player will be a Qualifying Veteran Free Agent when the
 * contract ends. CBA I §1(yy) (CBA2-C14.2): Player Contracts covering some
 * or all of each of the three preceding Seasons, exclusively with the Prior
 * Team or changing Teams only (i) by trade, (ii) by waiver claim in the
 * first of the three Seasons, or (iii) by signing with the Prior Team in the
 * first of the three Seasons. So trades keep the clock; a claim or a signing
 * with a new team (or after clearing waivers) starts it in that Season.
 * Null when the records cannot tell.
 *
 * Only Contracts of three or more Seasons are extendable (CBA2-C16.23), and
 * such a Contract's own Seasons with its team (or a team that acquired it by
 * trade or claim) already reach three by its end, so finer points of the
 * clock (partial seasons, the one-season trade-consent rule of CBA2-C14.20)
 * cannot change an extendable Contract's result.
 */
export function projectedQualifyingVeteran(
  history: PlayerHistoryFacts,
  teamId: string,
  contractEndYear: number
): boolean | null {
  let team: string | null = null;
  let clockStartYear: number | null = null;
  let waived = false;
  for (const entry of [...history.transactions].sort((a, b) => a.date.localeCompare(b.date))) {
    if (entry.kind === 'waived') {
      waived = true;
      team = null;
    } else if (entry.kind === 'claimed') {
      // A waiver claim keeps the clock only in the first of the three
      // Seasons (CBA I §1(yy)(ii)): the claiming team's clock starts with it.
      if (entry.team !== team || clockStartYear === null)
        clockStartYear = seasonEndYearOfDate(entry.date);
      team = entry.team;
      waived = false;
    } else if (entry.kind === 'traded') {
      team = entry.team;
    } else if (SIGNINGS.has(entry.kind)) {
      if (waived || entry.team !== team || clockStartYear === null) {
        clockStartYear = seasonEndYearOfDate(entry.date);
      }
      team = entry.team;
      waived = false;
    }
  }
  if (team === teamId && clockStartYear !== null)
    return contractEndYear - clockStartYear + 1 >= 3;
  // Joined before the records begin: use consecutive seasons with the team.
  if (team === null && !history.transactions.length) {
    // No NBA season record at all: unknown, not a guess.
    if (!history.teamSeasons) return null;
    const seasons = Object.keys(history.teamSeasons).sort();
    let streak = 0;
    for (let i = seasons.length - 1; i >= 0; i -= 1) {
      if (!history.teamSeasons[seasons[i]].includes(teamId)) break;
      streak += 1;
    }
    return streak >= 3 ? true : null;
  }
  return null;
}

/**
 * The Designated Veteran service route, CBA II §7(a)(ii) and §7(c)(ii)(C):
 * the player rendered his Years of Service for the Team with which he first
 * executed a Player Contract, or changed Teams only by trade during the
 * first four Salary Cap Years in which he was under a Player Contract.
 * Null when his career began before the NBA's records do.
 */
export function designatedTeamRoute(
  history: PlayerHistoryFacts,
  teamId: string
): GovernedExtensionContractEvidence['designatedTeamRoute'] {
  const sorted = [...history.transactions].sort((a, b) => a.date.localeCompare(b.date));
  const first = sorted.find((entry) => SIGNINGS.has(entry.kind));
  if (!first || first.date < TRANSACTIONS_COVERAGE_START) return null;
  const firstCapYear = seasonEndYearOfDate(first.date);
  const earliestSeason = Object.keys(history.teamSeasons).sort()[0];
  // Played before his first recorded signing: the career predates the records.
  if (earliestSeason && endYear(earliestSeason)! < firstCapYear) return null;
  let team = first.team;
  let traded = false;
  for (const entry of sorted.slice(sorted.indexOf(first) + 1)) {
    if (entry.kind === 'traded') {
      if (seasonEndYearOfDate(entry.date) > firstCapYear + 3) return 'ineligible';
      traded = true;
      team = entry.team;
    } else if (SIGNINGS.has(entry.kind) || entry.kind === 'claimed') {
      // Any change of Team other than by trade ends the route.
      if (entry.team !== team) return 'ineligible';
    }
  }
  if (team !== teamId) return null;
  return traded ? 'permitted-trade-history' : 'original-team';
}

/**
 * The Higher Max Criteria, CBA II §7(a)(i): All-NBA (first, second or third
 * team) or Defensive Player of the Year in the immediately preceding Season
 * or in two of the three immediately preceding Seasons, or MVP in one of the
 * three immediately preceding Seasons; measured from the signing Salary Cap
 * Year. A winner met the games requirement to be eligible for the honor
 * (CBA XXIX §6(a)).
 */
export function awardEvidence(
  history: PlayerHistoryFacts,
  signingSalaryCapYear: number
): GovernedExtensionContractEvidence['awardEvidence'] {
  const window = [1, 2, 3].map((back) => seasonOf(signingSalaryCapYear - back));
  const inWindow = history.awards.filter((a) => window.includes(a.season));
  const mvp = inWindow.find((a) => a.award === 'MVP');
  const honoredWith = (season: string) =>
    inWindow.find((a) => a.season === season && (a.award === 'DPOY' || a.award === 'ALL_NBA'));
  const honoredSeasons = window.filter((season) => honoredWith(season));
  const qualifying = mvp
    ? { achievement: 'MVP' as const, season: mvp.season }
    : honoredWith(window[0]) || honoredSeasons.length >= 2
      ? {
          achievement: inWindow.some((a) => a.season === honoredSeasons[0] && a.award === 'DPOY')
            ? ('DPOY' as const)
            : ('ALL_NBA' as const),
          season: honoredSeasons[0],
        }
      : null;
  return qualifying
    ? {
        status: 'derived',
        achievement: qualifying.achievement,
        achievementSeason: qualifying.season,
        qualificationWindowSatisfied: true,
        gameThresholdStatus: 'satisfied',
        determinationId: null,
      }
    : {
        status: 'derived',
        achievement: null,
        achievementSeason: null,
        qualificationWindowSatisfied: false,
        gameThresholdStatus: 'unknown',
        determinationId: null,
      };
}

const HIGHER_MAX_PENDING: GovernedExtensionContractEvidence['awardEvidence'] = {
  status: 'unknown',
  achievement: null,
  achievementSeason: null,
  qualificationWindowSatisfied: null,
  gameThresholdStatus: 'unknown',
  determinationId: null,
};

export function buildExtensionEvidence(input: ExtensionEvidenceInput): {
  contract: GovernedExtensionContractEvidence;
  league: GovernedExtensionLeagueEvidence;
} {
  const { terms, history, league } = input;
  const contractEnd = endYear(terms.endSeason);
  const firstExtended = contractEnd === null ? null : contractEnd + 1;
  const signed =
    terms.signingDate.precision === 'date' && terms.signingDate.value
      ? standardInstant(terms.signingDate.value, terms.signingDate.rawValue)
      : unknownTemporal();
  const yos =
    history.yearsOfService === null || firstExtended === null
      ? null
      : history.yearsOfService + (firstExtended - league.signingSalaryCapYear);
  const rookieScaleContract = terms.isRookieScale === true && terms.isExtension !== true;
  const fourthSeason =
    rookieScaleContract && input.bio.draftYear ? seasonOf(input.bio.draftYear + 4) : null;
  const fourthSeasonFirstDay = fourthSeason ? league.firstGameDays[fourthSeason] : undefined;
  const compensation = originalCompensation(terms);

  const contract: GovernedExtensionContractEvidence = {
    evidenceVersion: 1,
    status: compensation ? 'derived' : 'unknown',
    observedAt: { precision: 'instant', value: input.historyObservedAt, rawValue: input.historyObservedAt },
    factsThrough: { precision: 'date', value: input.factsThrough, rawValue: input.factsThrough },
    sourceIdentity: input.sourceIdentity,
    transactionHistoryComplete:
      signed.value !== null && (terms.signingDate.value ?? '') >= TRANSACTIONS_COVERAGE_START,
    originalSignedAt: signed,
    yearsOfServiceAtFirstExtendedSeason: yos,
    projectedQvfaAtOriginalExpiry:
      contractEnd === null ? null : projectedQualifyingVeteran(history, input.teamId, contractEnd),
    seasonsPlayedForCurrentTeam: Object.values(history.teamSeasons).filter((teams) =>
      teams.includes(input.teamId)
    ).length,
    designatedTeamRoute: designatedTeamRoute(history, input.teamId),
    // The NBA's records list no renegotiation for current contracts.
    latestRenegotiationAt: unknownTemporal(),
    latestRenegotiationSalaryIncreasePercent: null,
    fourthSeasonFirstGameAt: fourthSeasonFirstDay ? standardInstant(fourthSeasonFirstDay) : unknownTemporal(),
    originalCompensation: compensation ?? [],
    // For a Rookie Scale Contract the Higher Max Criteria are measured as of
    // the July 1 after the fourth Season (CBA II §7(a)(i)), after any
    // extension is signed, so they stay pending. Otherwise they are measured
    // when the Contract is executed (II §7(a)(ii), §7(c)(ii)).
    awardEvidence: rookieScaleContract
      ? HIGHER_MAX_PENDING
      : awardEvidence(history, league.signingSalaryCapYear),
  };

  const capYear = firstExtended ?? league.signingSalaryCapYear;
  const publishedCap = league.salaryCaps[String(capYear)];
  const leagueEvidence: GovernedExtensionLeagueEvidence = {
    evidenceVersion: 1,
    status: 'derived',
    signingSalaryCapYear: league.signingSalaryCapYear,
    firstExtendedSalaryCapYear: capYear,
    // A later season's cap is not set yet: the signing season's, a lower bound
    // for ceilings only; marked so exact-share rules refuse instead.
    salaryCap: publishedCap ?? league.salaryCaps[String(league.signingSalaryCapYear)],
    ...(publishedCap === undefined ? { salaryCapPublished: false } : {}),
    estimatedAveragePlayerSalary: league.estimatedAveragePlayerSalary,
    ...(league.estimatedAveragePlayerSalaries
      ? { estimatedAveragePlayerSalaries: { ...league.estimatedAveragePlayerSalaries } }
      : {}),
    moratoriumEndsAt: { precision: 'instant', value: league.moratoriumEndsAt, rawValue: league.moratoriumEndsAt },
    regularSeasonFirstDay: {
      precision: 'date',
      value: league.regularSeasonFirstDay,
      rawValue: league.regularSeasonFirstDay,
    },
    source: {
      provider: league.document.provider,
      sourceUrl: league.document.url,
      retainedArtifactPath: league.document.path,
      artifactSha256: league.document.sha256,
      artifactBytes: league.document.bytes,
      retrievedAt: league.document.retrievedAt,
      publishedAt: league.document.publishedAt,
    },
  };
  return { contract, league: leagueEvidence };
}

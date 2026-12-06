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
 * contract ends (CBA2-C14.2: three immediately preceding Seasons of Service
 * with the Prior Team, with the trade and waiver-claim continuity routes):
 * the clock runs through trades and claims and restarts on a free-agent move
 * to a new team or after clearing waivers. Null when the records cannot tell.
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
      // A waiver claim keeps the player's prior service with the clock.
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
 * The Designated routes' trade-history window and the MVP, DPOY and All-NBA
 * lookbacks are not spelled out in the pinned rulebook (CBA2-C16.28 and
 * CBA2-C16.29 name them only), so they are not derived: the NBA's records of
 * trades and honors stay in the player-history supplement, and the rules
 * report these facts as not established until the rule text is pinned.
 */
const AWARDS_NOT_ESTABLISHED: GovernedExtensionContractEvidence['awardEvidence'] = {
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
  const fourthSeason =
    terms.isRookieScale === true && terms.isExtension !== true && input.bio.draftYear ? seasonOf(input.bio.draftYear + 4) : null;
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
    designatedTeamRoute: null,
    // The NBA's records list no renegotiation for current contracts.
    latestRenegotiationAt: unknownTemporal(),
    latestRenegotiationSalaryIncreasePercent: null,
    fourthSeasonFirstGameAt: fourthSeasonFirstDay ? standardInstant(fourthSeasonFirstDay) : unknownTemporal(),
    originalCompensation: compensation ?? [],
    awardEvidence: AWARDS_NOT_ESTABLISHED,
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

import { describe, expect, it } from 'vitest';

import type { ContractSalaryTerm, GovernedContractTerms } from '@/schemas/governedContractState';
import {
  GovernedExtensionContractEvidenceZ,
  GovernedExtensionLeagueEvidenceZ,
} from '@/schemas/governedExtension';
import {
  awardEvidence,
  buildExtensionEvidence,
  designatedTeamRoute,
  projectedQualifyingVeteran,
  standardInstant,
  type LeagueSeasonFacts,
  type PlayerHistoryFacts,
} from '@/features/architect/utils/contractSource/extensionEvidence';

const history = (over: Partial<PlayerHistoryFacts> = {}): PlayerHistoryFacts => ({
  playerId: 'p1',
  yearsOfService: 6,
  transactions: [],
  awards: [],
  teamSeasons: {},
  ...over,
});

const league: LeagueSeasonFacts = {
  signingSalaryCapYear: 2027,
  salaryCaps: { '2027': 164_961_000 },
  estimatedAveragePlayerSalary: null,
  moratoriumEndsAt: '2026-07-06T12:00:00-04:00',
  regularSeasonFirstDay: '2026-10-20',
  firstGameDays: { '2026-27': '2026-10-20', '2025-26': '2025-10-21' },
  document: {
    provider: 'league-office',
    url: 'league-release:2026-27-salary-cap',
    path: 'docs/x.html',
    sha256: `sha256:${'4'.repeat(64)}`,
    bytes: 10,
    retrievedAt: '2026-11-20T10:00:00-05:00',
    publishedAt: '2026-06-30',
  },
};

const unknown = { precision: 'unknown' as const, value: null, rawValue: null };
function row(season: string, salary: number | null, likely = 0, unlikely = 0): ContractSalaryTerm {
  return {
    season,
    salary,
    capHit: salary,
    guaranteed: true,
    guaranteedAmount: salary,
    option: null,
    optionHolder: null,
    optionUsed: null,
    optionDecisionDate: unknown,
    optionDecisionDeadline: unknown,
    optionDecisionTerms: null,
    tradeBonus: null,
    incentives: { likely, unlikely, criteriaEvidence: 'known' },
    guaranteeSchedule: [],
    voidedByExtension: false,
    voidedOn: unknown,
  };
}

const terms = (salaries: ContractSalaryTerm[], signed = '2023-07-08') =>
  ({
    isRookieScale: false,
    signingDate: { precision: 'date', value: signed, rawValue: signed },
    endSeason: salaries.at(-1)!.season,
    salaries,
  }) as unknown as GovernedContractTerms;

const identity = {
  releaseId: 'r',
  releaseVersion: 2,
  releaseDigest: `sha256:${'1'.repeat(64)}`,
  sourceProvider: 'p',
  sourceRecordVersion: '1',
  sourceObservationId: 'o',
  sourceArtifactSha256: `sha256:${'2'.repeat(64)}`,
  sourceContractPath: 'contract' as const,
};

describe('extension evidence from the NBA records', () => {
  it('uses noon Eastern with the right daylight offset', () => {
    expect(standardInstant('2023-07-08').value).toBe('2023-07-08T12:00:00-04:00');
    expect(standardInstant('2024-01-15').value).toBe('2024-01-15T12:00:00-05:00');
    expect(standardInstant('2024-03-10').value).toBe('2024-03-10T12:00:00-04:00');
    expect(standardInstant('2024-11-03').value).toBe('2024-11-03T12:00:00-05:00');
  });

  it('keeps the Bird clock through trades and claims, resets it on a new team or after a waiver', () => {
    const traded = history({
      transactions: [
        { date: '2022-07-01', kind: 'signed', team: 'BOS' },
        { date: '2023-02-01', kind: 'traded', team: 'MIA', fromTeam: 'BOS' },
      ],
    });
    expect(projectedQualifyingVeteran(traded, 'MIA', 2025)).toBe(true);
    const moved = history({
      transactions: [
        { date: '2022-07-01', kind: 'signed', team: 'BOS' },
        { date: '2024-07-06', kind: 'signed', team: 'MIA' },
      ],
    });
    expect(projectedQualifyingVeteran(moved, 'MIA', 2026)).toBe(false);
    expect(projectedQualifyingVeteran(moved, 'MIA', 2027)).toBe(true);
    const waived = history({
      transactions: [
        { date: '2021-07-01', kind: 'signed', team: 'MIA' },
        { date: '2023-01-05', kind: 'waived', team: 'MIA' },
        { date: '2023-01-10', kind: 'signed', team: 'MIA' },
      ],
    });
    expect(projectedQualifyingVeteran(waived, 'MIA', 2024)).toBe(false);
    // A waiver claim keeps the clock only in the first of the three Seasons.
    const claimed = history({
      transactions: [
        { date: '2021-07-01', kind: 'signed', team: 'BOS' },
        { date: '2023-01-05', kind: 'waived', team: 'BOS' },
        { date: '2023-01-07', kind: 'claimed', team: 'MIA' },
      ],
    });
    expect(projectedQualifyingVeteran(claimed, 'MIA', 2024)).toBe(false);
    expect(projectedQualifyingVeteran(claimed, 'MIA', 2025)).toBe(true);
    // Before the records: consecutive seasons with the team, or unknown.
    expect(
      projectedQualifyingVeteran(
        history({ teamSeasons: { '2012-13': ['MIA'], '2013-14': ['MIA'], '2014-15': ['MIA'] } }),
        'MIA',
        2016
      )
    ).toBe(true);
    expect(projectedQualifyingVeteran(history(), 'MIA', 2016)).toBeNull();
  });

  it('decides the Designated service route from the first contract and trades (CBA II §7(a)(ii))', () => {
    // First contract with LAC, traded to OKC within his first four cap years.
    const sga = history({
      transactions: [
        { date: '2018-07-03', kind: 're-signed', team: 'LAC' },
        { date: '2019-07-10', kind: 'traded', team: 'OKC', fromTeam: 'LAC' },
        { date: '2021-08-06', kind: 're-signed', team: 'OKC' },
      ],
      teamSeasons: { '2018-19': ['LAC'], '2019-20': ['OKC'] },
    });
    expect(designatedTeamRoute(sga, 'OKC')).toBe('permitted-trade-history');
    // A rookie signing with the prior team is not a change of team.
    expect(
      designatedTeamRoute(history({ transactions: [{ date: '2020-11-25', kind: 're-signed', team: 'MIA' }] }), 'MIA')
    ).toBe('original-team');
    // Traded in the fifth cap year under contract.
    const late = history({
      transactions: [
        { date: '2018-07-03', kind: 'signed', team: 'LAC' },
        { date: '2022-07-10', kind: 'traded', team: 'OKC', fromTeam: 'LAC' },
      ],
    });
    expect(designatedTeamRoute(late, 'OKC')).toBe('ineligible');
    // Changed teams as a free agent.
    const moved = history({
      transactions: [
        { date: '2018-07-03', kind: 'signed', team: 'LAC' },
        { date: '2020-07-10', kind: 'signed', team: 'OKC' },
      ],
    });
    expect(designatedTeamRoute(moved, 'OKC')).toBe('ineligible');
    // Career before the records begin.
    expect(
      designatedTeamRoute(
        history({ transactions: [{ date: '2016-07-03', kind: 're-signed', team: 'MIA' }], teamSeasons: { '2014-15': ['MIA'] } }),
        'MIA'
      )
    ).toBeNull();
  });

  it('applies the Higher Max Criteria (CBA II §7(a)(i))', () => {
    const mvp = awardEvidence(history({ awards: [{ season: '2023-24', award: 'MVP' }] }), 2027);
    expect(mvp).toMatchObject({ achievement: 'MVP', achievementSeason: '2023-24', qualificationWindowSatisfied: true, gameThresholdStatus: 'satisfied' });
    expect(awardEvidence(history({ awards: [{ season: '2025-26', award: 'ALL_NBA' }] }), 2027)).toMatchObject({ achievement: 'ALL_NBA', qualificationWindowSatisfied: true });
    expect(awardEvidence(history({ awards: [{ season: '2023-24', award: 'DPOY' }] }), 2027)).toMatchObject({ achievement: null, qualificationWindowSatisfied: false });
    expect(
      awardEvidence(history({ awards: [{ season: '2023-24', award: 'DPOY' }, { season: '2024-25', award: 'ALL_NBA' }] }), 2027)
    ).toMatchObject({ qualificationWindowSatisfied: true, achievementSeason: '2024-25' });
    expect(awardEvidence(history({ awards: [{ season: '2022-23', award: 'MVP' }] }), 2027).qualificationWindowSatisfied).toBe(false);
  });

  it('leaves the Higher Max pending for a Rookie Scale Contract (measured after the fourth Season)', () => {
    const rookie = buildExtensionEvidence({
      terms: { ...terms([row('2023-24', 5_000_000), row('2024-25', 5_200_000), row('2025-26', 5_400_000), row('2026-27', 7_000_000)], '2023-07-08'), isRookieScale: true, isExtension: false } as GovernedContractTerms,
      teamId: 'MIA',
      bio: { draftedBy: 'MIA', draftYear: 2023 },
      sourceIdentity: identity,
      // One honor only, in the Season immediately before signing.
      history: history({ awards: [{ season: '2025-26', award: 'ALL_NBA' }], transactions: [{ date: '2023-07-08', kind: 're-signed', team: 'MIA' }] }),
      historyObservedAt: '2026-11-20T10:00:00-05:00',
      factsThrough: '2026-11-14',
      league,
    });
    expect(rookie.contract.awardEvidence).toMatchObject({ status: 'unknown', qualificationWindowSatisfied: null });
  });

  it('builds contract and league evidence that the schemas accept', () => {
    const built = buildExtensionEvidence({
      terms: terms([row('2023-24', 10_000_000, 500_000), row('2024-25', 11_000_000), row('2025-26', 12_000_000), row('2026-27', 13_000_000, 0, 250_000)]),
      teamId: 'MIA',
      bio: { draftedBy: 'BOS', draftYear: 2018 },
      sourceIdentity: identity,
      history: history({
        transactions: [{ date: '2023-07-08', kind: 'signed', team: 'MIA' }],
        teamSeasons: { '2023-24': ['MIA'], '2024-25': ['MIA'], '2025-26': ['MIA'] },
      }),
      historyObservedAt: '2026-11-20T10:00:00-05:00',
      factsThrough: '2026-11-14',
      league,
    });
    expect(GovernedExtensionContractEvidenceZ.parse(built.contract)).toBeTruthy();
    expect(GovernedExtensionLeagueEvidenceZ.parse(built.league)).toBeTruthy();
    expect(built.contract).toMatchObject({
      status: 'derived',
      factsThrough: { precision: 'date', value: '2026-11-14' },
      originalSignedAt: { value: '2023-07-08T12:00:00-04:00' },
      transactionHistoryComplete: true,
      yearsOfServiceAtFirstExtendedSeason: 7,
      projectedQvfaAtOriginalExpiry: true,
      seasonsPlayedForCurrentTeam: 3,
      // First signed with MIA, no team change: the original-team route.
      designatedTeamRoute: 'original-team',
      awardEvidence: { status: 'derived', achievement: null, qualificationWindowSatisfied: false },
    });
    expect(built.contract.originalCompensation[0].bonuses).toEqual([
      { bonusId: 'likely-incentives', classification: 'likely', amount: 500_000 },
    ]);
    // Next season's cap is not set: the signing season's is used (a lower bound).
    expect(built.league).toMatchObject({
      firstExtendedSalaryCapYear: 2028,
      salaryCap: 164_961_000,
      salaryCapPublished: false,
      estimatedAveragePlayerSalary: null,
    });
  });

  it('marks evidence unknown when a salary is missing and history incomplete before the records', () => {
    const built = buildExtensionEvidence({
      terms: terms([row('2014-15', null), row('2015-16', 1)], '2014-07-10'),
      teamId: 'MIA',
      bio: { draftedBy: null, draftYear: null },
      sourceIdentity: identity,
      history: history({ yearsOfService: null }),
      historyObservedAt: '2026-11-20T10:00:00-05:00',
      factsThrough: '2026-11-14',
      league,
    });
    expect(built.contract.status).toBe('unknown');
    expect(built.contract.transactionHistoryComplete).toBe(false);
    expect(built.contract.yearsOfServiceAtFirstExtendedSeason).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import { projectAmendmentTimingTerms } from '@/features/architect/utils/tradeMachine/utils/tradeSigningTiming';
import { waiveTradeBonus } from '@/features/architect/utils/tradeMachine/utils/tradeBonusWaiver';
import type { GovernedTradeSalaryBasis } from '@/schemas/governedTradeSalaryBasis';

import type { ContractSalaryTerm } from '@/schemas/governedContractState';
import type { GovernedCalendarResolution } from '@/features/architect/utils/governedSeason';
import type { LifecycleProjectionManifest } from '@/features/architect/utils/contractHistory';
import {
  attachGovernedTradeSalaryBasisToRoster,
  collectUniqueWorldContractEventLedgers,
  loadWorldGovernedTradeSalaryBasisEntries,
  resolveGovernedTradeSalaryBasis,
  resolveTradeSalaryBasisPlayerId,
} from '@/features/architect/utils/tradeMachine/utils/governedTradeSalaryBasis';
import {
  computeMatchingValues,
  type MatchingValuePlayer,
} from '@/features/architect/utils/tradeMachine/utils/matchingValues';
import { normalizeTradeContextPayload } from '@/features/architect/utils/tradeContext/tradeContext.snapshot.payloadNorm';
import { normalizeCurrentStatePlayerSnapshot } from '@/features/architect/utils/mutationPipeline.helpers.playerNorm';
import { buildTradeValidationPlayer } from '@/features/architect/utils/tradeContext/tradeContext.payloadNormalization';
import {
  makeResultingState,
  signingEvent,
} from '../architect/contractHistory/contractHistoryFixtures';

const WORLD_ID = 'world-bze287';
const TEAM_ID = 'BOS';
const PLAYER_ID = 'player-0001';
const CONTRACT_ID = 'contract-0001';
const YEAR = 2027;
const SIGNING_LEAVES = ['CBA2-L03.16', 'CBA2-L03.17', 'CBA2-L03.18'];

function row(
  season: string,
  salary: number,
  guaranteedAmount = salary,
  guaranteeSchedule: ContractSalaryTerm['guaranteeSchedule'] = []
): ContractSalaryTerm {
  return {
    season,
    salary,
    capHit: salary,
    guaranteed: guaranteedAmount >= salary,
    guaranteedAmount,
    option: null,
    optionHolder: null,
    optionUsed: null,
    optionDecisionDate: { precision: 'unknown', value: null, rawValue: null },
    optionDecisionDeadline: {
      precision: 'unknown',
      value: null,
      rawValue: null,
    },
    tradeBonus: null,
    incentives: { likely: 0, unlikely: 0, criteriaEvidence: 'unsupported' },
    guaranteeSchedule,
    voidedByExtension: null,
    voidedOn: { precision: 'unknown', value: null, rawValue: null },
  };
}

function protectionStep(date: string, amount: number) {
  return {
    effectiveDate: { precision: 'date' as const, value: date, rawValue: date },
    guaranteedAmount: amount,
    status: 'Decision Pending',
    note: `Increases to ${amount} if not waived before ${date}`,
  };
}

function firstGameStep(season: string, amount: number) {
  return {
    effectiveDate: {
      precision: 'unknown' as const,
      value: null,
      rawValue: `first regular season game ${season}`,
    },
    guaranteedAmount: amount,
    status: 'Decision Pending',
    note: null,
  };
}

function instantProtectionStep(instant: string, amount: number) {
  return {
    effectiveDate: {
      precision: 'instant' as const,
      value: instant,
      rawValue: instant,
    },
    guaranteedAmount: amount,
    status: 'Decision Pending',
    note: `Increases to ${amount} at ${instant}`,
  };
}

const calendar: GovernedCalendarResolution = {
  state: 'available',
  seasonKey: '2026-27',
  regularSeasonOpening: {
    value: '2026-10-20',
    precision: 'date-only',
    governingTimeZone: 'America/New_York',
  },
  regularSeasonClosing: {
    value: '2027-04-11',
    precision: 'date-only',
    governingTimeZone: 'America/New_York',
  },
  uncertifiedFields: [],
  record: {
    recordId: 'GOV-CAL-BZE287',
    recordVersion: 1,
    authority: 'official',
    sourceRecordId: 'SRC-BZE287',
    sourceRecordVersion: 1,
    sourceField: 'fixture calendar',
    effectiveFrom: '2026-07-01T00:00:00-04:00',
    effectiveUntil: '2027-07-01T00:00:00-04:00',
    canonLeafIds: ['CBA2-A03.2'],
  },
  unavailableReason: null,
  conflictingRecordIds: [],
};

function state(
  salaries: ContractSalaryTerm[],
  overrides: {
    contractType?: string;
    signingDate?: string | null;
    signedUsing?: string;
    contractLength?: number;
    isExtension?: boolean;
    isRookieScale?: boolean;
    tradeKickerPercent?: number | null;
    signingTeam?: string;
    evidence?: unknown;
  } = {}
) {
  const base = makeResultingState({
    contractId: CONTRACT_ID,
    playerId: PLAYER_ID,
    teamId: TEAM_ID,
  });
  return makeResultingState({
    contractId: CONTRACT_ID,
    playerId: PLAYER_ID,
    teamId: TEAM_ID,
    terms: {
      ...base.terms,
      contractType: overrides.contractType ?? base.terms.contractType,
      ...(overrides.contractType === 'Two-Way'
        ? { endSeason: salaries.at(-1)?.season ?? null }
        : {}),
      ...(overrides.signingDate !== undefined
        ? {
            signingDate:
              overrides.signingDate === null
                ? { precision: 'unknown' as const, value: null, rawValue: null }
                : {
                    precision: 'date' as const,
                    value: overrides.signingDate,
                    rawValue: overrides.signingDate,
                  },
          }
        : {
            signingDate: {
              precision: 'date' as const,
              value: `${salaries[0].season.slice(0, 4)}-07-05`,
              rawValue: null,
            },
          }),
      signedUsing: overrides.signedUsing ?? 'Non-Bird Exception',
      ...(overrides.signingTeam ? { signingTeam: overrides.signingTeam } : {}),
      contractLength: overrides.contractLength ?? salaries.length,
      isExtension: overrides.isExtension ?? false,
      isRookieScale: overrides.isRookieScale ?? false,
      salaries,
      bonuses: {
        ...base.terms.bonuses,
        tradeKickerPercent: overrides.tradeKickerPercent ?? null,
      },
      ...(overrides.evidence !== undefined
        ? { tradeSalaryBasisEvidence: overrides.evidence }
        : {}),
    },
  });
}

function manifest(
  contractState: ReturnType<typeof state>
): LifecycleProjectionManifest {
  return {
    manifestVersion: 2,
    ledger: { ledgerId: 'world-bze287:contract-0001', ledgerVersion: 3 },
    worldId: WORLD_ID,
    contractId: CONTRACT_ID,
    playerId: PLAYER_ID,
    teamId: TEAM_ID,
    asOfDate: '2026-12-15T23:59:59Z',
    salaryCapYear: YEAR,
    seasonKey: '2026-27',
    consumedEvents: [],
    resultingContractVersion: contractState.contractVersion,
    resultingStateDigest: contractState.stateDigest,
    sourceRelease: contractState.source,
  };
}

function resolve(
  contractState: ReturnType<typeof state>,
  asOfDate: string,
  options: {
    extensionEffectiveAt?: string | null;
    salaryCapAtTrade?: number | null;
    rookieScaleExtension?: boolean;
    yearsOfService?: number;
    historicalContracts?: Parameters<
      typeof resolveGovernedTradeSalaryBasis
    >[0]['historicalContracts'];
  } = {}
) {
  return resolveGovernedTradeSalaryBasis({
    contractState,
    contractManifest: manifest(contractState),
    extensionEffectiveAt: options.extensionEffectiveAt,
    rookieScaleExtension: options.rookieScaleExtension,
    calendar,
    worldId: WORLD_ID,
    teamId: TEAM_ID,
    playerId: PLAYER_ID,
    asOfDate,
    salaryCapYear: YEAR,
    salaryCapAtTrade: options.salaryCapAtTrade,
    yearsOfService: options.yearsOfService,
    historicalContracts: options.historicalContracts,
  });
}

describe('governed ordinary Trade Machine salary basis', () => {
  it('does not turn a conflicting Two-Way signing method into Standard matching salary', () => {
    const source = state([row('2026-27', 636435)], {
      signedUsing: 'Two Way',
      signingDate: '2025-07-05',
    });
    const result = resolve(source, '2026-11-14');
    expect(result.status).toBe('needs-input');
    expect(result.reasons.join(' ')).toContain('clarify the Contract type');
    expect(result.outgoingSalary).toBeNull();
  });
  it('checks a signed future extension while matching the original current Contract', () => {
    const original = state([row('2026-27', 10_000_000)], {
      signingDate: '2024-07-05',
    });
    const extension = state([row('2027-28', 15_000_000)], {
      isExtension: true,
      signingDate: '2026-10-01',
    });
    const result = resolveGovernedTradeSalaryBasis({
      contractState: original,
      contractManifest: manifest(original),
      relatedContracts: [extension.terms],
      calendar,
      worldId: WORLD_ID,
      teamId: TEAM_ID,
      playerId: PLAYER_ID,
      asOfDate: '2026-11-14',
      salaryCapYear: YEAR,
    });
    expect(result.status).toBe('needs-input');
    expect(result.reasons.join(' ')).toContain('CBA2-A10.7');
    expect(result.outgoingSalary).toBeNull();
  });
  it('reads a saved extension event date and extended rows without rewriting its original Contract', () => {
    const original = state(
      [row('2025-26', 9_000_000), row('2026-27', 10_000_000)],
      { signingDate: '2024-07-05' }
    );
    const originalTerms = {
      ...original.terms,
      startSeason: '2025-26',
      endSeason: '2026-27',
    };
    const root = signingEvent({
      resultingState: { ...original, contractVersion: 1, terms: originalTerms },
    });
    const check = (
      secondSalary: number,
      kind: 'extension' | 'renegotiation' = 'extension'
    ) => {
      const merged = makeResultingState({
        ...original,
        contractVersion: 2,
        terms: {
          ...originalTerms,
          isExtension: true,
          endSeason: '2028-29',
          salaries: [
            ...originalTerms.salaries,
            row('2027-28', 12_000_000),
            row('2028-29', secondSalary),
          ],
        },
      });
      const event = signingEvent({
        eventId: 'extension',
        eventKind: kind,
        executedAt: '2026-11-01T17:00:00Z',
        effectiveAt: '2026-11-01T17:00:00Z',
        predecessorContractVersion: 1,
        resultingContractVersion: 2,
        resultingState: merged,
      });
      const before = JSON.stringify(merged);
      const amendmentContracts = projectAmendmentTimingTerms(merged.terms, [
        root,
        event,
      ]);
      const result = resolveGovernedTradeSalaryBasis({
        contractState: merged,
        contractManifest: manifest(merged),
        amendmentContracts,
        calendar,
        worldId: WORLD_ID,
        teamId: TEAM_ID,
        playerId: PLAYER_ID,
        asOfDate: '2026-11-14',
        salaryCapYear: YEAR,
      });
      expect(JSON.stringify(merged)).toBe(before);
      expect(amendmentContracts[1].signingDate.value).toBe(event.executedAt);
      return result;
    };
    expect(check(12_600_000)).toMatchObject({
      status: 'ready',
      incomingSalary: 10_000_000,
    });
    expect(check(12_600_000.01).reasons.join()).toContain(
      'extension salary change above 5%'
    );
    expect(check(12_600_000, 'renegotiation').reasons.join()).toContain(
      'renegotiation bars trading'
    );
  });
  it('does not acquire only the original minimum term when a signed future extension lengthens the Contract', () => {
    const retained = state(
      [row('2025-26', 2_000_000), row('2026-27', 2_100_000)],
      {
        signingDate: '2025-07-05',
        signedUsing: 'Minimum Salary Exception',
        contractLength: 2,
      }
    );
    const original = makeResultingState({
      ...retained,
      terms: {
        ...retained.terms,
        startSeason: '2025-26',
        endSeason: '2026-27',
      },
    });
    const future = {
      ...state([row('2027-28', 2_200_000)], {
        isExtension: true,
        signingDate: '2026-03-01',
      }).terms,
      startSeason: '2027-28',
      endSeason: '2027-28',
    };
    const check = (relatedContracts: (typeof future)[]) =>
      resolveGovernedTradeSalaryBasis({
        contractState: original,
        contractManifest: manifest(original),
        relatedContracts,
        calendar,
        worldId: WORLD_ID,
        teamId: TEAM_ID,
        playerId: PLAYER_ID,
        asOfDate: '2026-11-14',
        salaryCapYear: YEAR,
      });
    expect(check([])).toMatchObject({
      status: 'ready',
      minimumExceptionAcquisition: true,
    });
    expect(check([future])).toMatchObject({ status: 'ready' });
    expect(check([future]).minimumExceptionAcquisition).toBeUndefined();
  });
  it('refuses conflicting protection instead of treating an amount above Salary as full protection', () => {
    const source = state([row('2026-27', 10_000_000, 11_000_000)], {
      signingDate: '2025-07-05',
    });
    for (const date of ['2026-11-14', '2027-01-08']) {
      const result = resolve(source, date);
      expect(result.status).toBe('needs-input');
      expect(result.reasons.join(' ')).toContain('conflicting guarantee');
    }
  });
  it('authenticates a continuing Two-Way without inventing cash pay or requiring salary protection', () => {
    const rows = [row('2026-27', 636435, 0), row('2027-28', 650000, 0)];
    rows.forEach((term) => {
      term.guaranteedAmount = null;
    });
    const result = resolve(
      state(rows, {
        contractType: 'Two-Way',
        signingDate: '2026-07-10',
      }),
      '2027-06-05'
    );
    expect(result).toMatchObject({
      status: 'ready',
      method: 'two-way-exclusion',
      contractId: CONTRACT_ID,
      currentSalary: 636435,
      outgoingSalary: 0,
      incomingSalary: 0,
      poisonPillIncomingSalary: null,
    });
    expect(result.proof?.stateDigest).toMatch(/^fnv1a64:/);
    expect(result.canonLeafIds).toContain('CBA2-A02.14');
    const ordinary = resolve(
      state(rows, { signingDate: '2026-07-10' }),
      '2027-06-05'
    );
    expect(ordinary.status).toBe('needs-input');
  });
  it.each([
    [
      'expired',
      [row('2026-27', 636435)],
      '2026-07-10',
      '2027-06-05',
      /last Season of the Contract \(CBA2-L03.14\)/,
    ],
    [
      'missing-signing-date',
      [row('2026-27', 636435), row('2027-28', 650000)],
      null,
      '2027-06-05',
      /governed signing date/i,
    ],
    [
      'recent-signing',
      [row('2026-27', 636435), row('2027-28', 650000)],
      '2027-02-20',
      '2027-03-10',
      /thirty days/i,
    ],
    [
      'anniversary',
      [row('2026-27', 636435), row('2027-28', 650000)],
      '2027-02-20',
      '2027-03-22',
      /exact timing/i,
    ],
    [
      'after-deadline',
      [row('2026-27', 636435)],
      '2026-07-10',
      '2027-02-20',
      /through the last Regular Season game.*CBA2-L03.15/,
    ],
  ] as const)(
    'keeps %s Two-Way assignment unavailable',
    (_, rows, signingDate, date, reason) => {
      const result = resolve(
        state([...rows], { contractType: 'Two-Way', signingDate }),
        date
      );
      expect(result.status).toBe('needs-input');
      expect(result.reasons.join(' ')).toMatch(reason);
      expect(result.outgoingSalary).toBeNull();
    }
  );
  it('distinguishes missing continuing terms from a proved expiring Two-Way', () => {
    const contract = state([row('2026-27', 636435)], {
      contractType: 'Two-Way',
      signingDate: '2026-07-10',
    });
    const incomplete = makeResultingState({
      ...contract,
      terms: { ...contract.terms, endSeason: '2027-28' },
    });
    const result = resolve(incomplete, '2027-06-05');
    expect(result.status).toBe('needs-input');
    expect(result.reasons.join(' ')).toMatch(
      /missing next-season terms do not establish expiry/
    );
    expect(result.currentSalary).toBeNull();
  });
  it.each(['third-season', 'unknown-start', 'option-year'])(
    'withholds Two-Way authority for %s terms',
    (mode) => {
      const contract = state([row('2026-27', 636435), row('2027-28', 650000)], {
        contractType: 'Two-Way',
        signingDate: '2026-07-10',
      });
      const terms = structuredClone(contract.terms);
      if (mode === 'third-season') terms.startSeason = '2025-26';
      if (mode === 'unknown-start') terms.startSeason = null;
      if (mode === 'option-year') terms.salaries[1].option = 'TO';
      const result = resolve(
        makeResultingState({ ...contract, terms }),
        '2027-06-05'
      );
      expect(result.status).toBe('needs-input');
      expect(result.reasons.join(' ')).toMatch(
        mode === 'option-year' ? /Option Year/ : /one or two Seasons/
      );
      expect(result.outgoingSalary).toBeNull();
    }
  );
  it('uses exact protected and earned Base Compensation before January 8', () => {
    const contractState = state(
      [
        row('2026-27', 10_000_000, 6_000_000, [
          protectionStep('2027-01-10', 10_000_000),
        ]),
      ],
      {
        evidence: {
          evidenceVersion: 1,
          earnedBaseCompensation: [
            { season: '2026-27', asOfDate: '2026-12-15', amount: 4_000_000 },
          ],
          oneYearMinimum: null,
          poisonPill: null,
        },
      }
    );
    const result = resolve(contractState, '2026-12-15');

    expect(result).toMatchObject({
      status: 'ready',
      method: 'ordinary-protection',
      currentSalary: 10_000_000,
      outgoingSalary: 6_000_000,
      incomingSalary: 10_000_000,
      canonLeafIds: [...SIGNING_LEAVES, 'CBA2-A03.1'],
    });
    expect(result.proof?.stateDigest).toBe(contractState.stateDigest);
  });

  it('earns partially protected in-season Salary evenly by Regular Season day under a labeled assumption', () => {
    // 2026-10-20 to 2027-04-11 is 174 days; 56 fall before 2026-12-15.
    // Unearned = floor(10,000,000 x 118 / 174) = 6,781,609; earned = 3,218,391.
    const lowProtection = resolve(
      state([
        row('2026-27', 10_000_000, 2_000_000, [
          protectionStep('2027-01-10', 10_000_000),
        ]),
      ]),
      '2026-12-15'
    );
    expect(lowProtection.status).toBe('ready');
    expect(lowProtection.outgoingSalary).toBe(3_218_391);
    expect(lowProtection.assumptionIds).toContain(
      'regular-season-daily-earning'
    );
    expect(lowProtection.canonLeafIds).toContain('CBA2-A03.1');

    // Protection above the earned amount still sets the floor.
    const highProtection = resolve(
      state([
        row('2026-27', 10_000_000, 6_000_000, [
          protectionStep('2027-01-10', 10_000_000),
        ]),
      ]),
      '2026-12-15'
    );
    expect(highProtection.outgoingSalary).toBe(6_000_000);
  });

  it('fails closed on a software-test calendar when partially protected Salary lacks exact earned compensation', () => {
    const contractState = state([
      row('2026-27', 10_000_000, 6_000_000, [
        protectionStep('2027-01-10', 10_000_000),
      ]),
    ]);
    const result = resolveGovernedTradeSalaryBasis({
      contractState,
      contractManifest: manifest(contractState),
      calendar: {
        ...calendar,
        record: { ...calendar.record!, authority: 'software-test' },
      },
      worldId: WORLD_ID,
      teamId: TEAM_ID,
      playerId: PLAYER_ID,
      asOfDate: '2026-12-15',
      salaryCapYear: YEAR,
    });

    expect(result.status).toBe('needs-input');
    expect(result.reasons.join(' ')).toContain(
      'exact earned Base Compensation'
    );
  });

  it('holds an unlisted protection amount until January 10 (CBA2-R02.2)', () => {
    // No guarantee date is listed: the recorded amount holds before January 10.
    const contractState = state([row('2026-27', 10_000_000, 6_000_000)]);
    const before = resolve(contractState, '2026-12-15');
    expect(before.status).toBe('ready');
    expect(before.outgoingSalary).toBe(6_000_000);
    expect(before.assumptionIds).toContain('unlisted-protection-steps-none');
    expect(before.canonLeafIds).toContain('CBA2-R02.2');

    // Same as a listed January 10 step.
    const listed = resolve(
      state([
        row('2026-27', 10_000_000, 6_000_000, [
          protectionStep('2027-01-10', 10_000_000),
        ]),
      ]),
      '2026-12-15'
    );
    expect(before.outgoingSalary).toBe(listed.outgoingSalary);

    // From January 8 the full Salary is deemed protected (CBA2-A03.2).
    const january = resolve(contractState, '2027-01-12');
    expect(january.status).toBe('ready');
    expect(january.outgoingSalary).toBe(10_000_000);
  });

  it('reads a first-game protection step against the governed opening day', () => {
    // Opening day is 2026-10-20; fully protected from the first game.
    const contractState = state(
      [
        row('2025-26', 2_800_000),
        row('2026-27', 3_000_000, 250_000, [
          firstGameStep('2026-27', 3_000_000),
        ]),
      ],
      { signingDate: '2025-07-05' }
    );

    const before = resolve(contractState, '2026-10-19');
    expect(before.status).toBe('ready');
    expect(before.outgoingSalary).toBe(250_000);
    expect(before.assumptionIds ?? []).not.toContain(
      'first-game-within-first-week'
    );

    const openingWeek = resolve(contractState, '2026-10-26');
    expect(openingWeek.status).toBe('needs-input');
    expect(openingWeek.reasons.join(' ')).toContain(
      "Team's first Regular Season game"
    );

    const weekLater = resolve(contractState, '2026-10-27');
    expect(weekLater.status).toBe('ready');
    expect(weekLater.outgoingSalary).toBe(3_000_000);
    expect(weekLater.assumptionIds).toContain('first-game-within-first-week');
  });

  it('treats a later Season first-game step as not reached', () => {
    const result = resolve(
      state([
        row('2026-27', 3_000_000),
        row('2027-28', 3_200_000, 0, [firstGameStep('2027-28', 3_200_000)]),
      ]),
      '2026-12-15'
    );
    expect(result.status).toBe('ready');
  });

  it('keeps a first-game step open on a software-test calendar', () => {
    const contractState = state([
      row('2026-27', 3_000_000, 250_000, [firstGameStep('2026-27', 3_000_000)]),
    ]);
    const result = resolveGovernedTradeSalaryBasis({
      contractState,
      contractManifest: manifest(contractState),
      calendar: {
        ...calendar,
        record: { ...calendar.record!, authority: 'software-test' },
      },
      worldId: WORLD_ID,
      teamId: TEAM_ID,
      playerId: PLAYER_ID,
      asOfDate: '2026-12-15',
      salaryCapYear: YEAR,
    });
    expect(result.status).toBe('needs-input');
  });

  it('compares offset protection instants on their UTC date', () => {
    const result = resolve(
      state(
        [
          row('2026-27', 10_000_000, 2_000_000, [
            instantProtectionStep('2026-12-15T22:00:00-08:00', 8_000_000),
          ]),
        ],
        {
          evidence: {
            evidenceVersion: 1,
            earnedBaseCompensation: [
              { season: '2026-27', asOfDate: '2026-12-15', amount: 1_000_000 },
            ],
            oneYearMinimum: null,
            poisonPill: null,
          },
        }
      ),
      '2026-12-15'
    );

    expect(result.outgoingSalary).toBe(2_000_000);
  });

  it('changes only at the inclusive January 8 boundary', () => {
    const contractState = state(
      [
        row('2026-27', 10_000_000, 6_000_000, [
          protectionStep('2027-01-10', 10_000_000),
        ]),
      ],
      {
        evidence: {
          evidenceVersion: 1,
          earnedBaseCompensation: [
            { season: '2026-27', asOfDate: '2027-01-07', amount: 5_000_000 },
          ],
          oneYearMinimum: null,
          poisonPill: null,
        },
      }
    );

    expect(resolve(contractState, '2027-01-07')).toMatchObject({
      outgoingSalary: 6_000_000,
      method: 'ordinary-protection',
    });
    expect(resolve(contractState, '2027-01-08')).toMatchObject({
      outgoingSalary: 10_000_000,
      method: 'january-8-deemed-full',
      canonLeafIds: [...SIGNING_LEAVES, 'CBA2-A03.2'],
    });
  });

  it('uses the post-season lesser-of rule beginning the day after the last game', () => {
    const contractState = state([
      row('2026-27', 12_000_000),
      row('2027-28', 15_000_000, 10_000_000, [
        protectionStep('2027-06-30', 15_000_000),
      ]),
    ]);

    // The deadline day itself is before the 3 p.m. ET deadline.
    expect(resolve(contractState, '2027-02-11')).toMatchObject({
      outgoingSalary: 12_000_000,
      method: 'january-8-deemed-full',
    });
    expect(resolve(contractState, '2027-04-12')).toMatchObject({
      outgoingSalary: 10_000_000,
      method: 'postseason-lesser-of',
      canonLeafIds: [
        ...SIGNING_LEAVES,
        'CBA2-A03.1',
        'CBA2-A03.3',
        'CBA2-L03.14',
        'CBA2-L03.15',
      ],
    });
  });

  describe('trade deadline (V1 B7, named SIMULATION assumption)', () => {
    const optionRow = (used: boolean | null, option: 'PO' | 'ETO' = 'PO') => ({
      ...row('2027-28', 15_000_000),
      option,
      optionHolder: 'player' as const,
      optionUsed: used,
    });

    it('stops all trades from the deadline to the last Regular Season game (CBA2-L03.15)', () => {
      const contractState = state([
        row('2026-27', 12_000_000),
        row('2027-28', 15_000_000),
      ]);
      expect(resolve(contractState, '2027-02-11').status).toBe('ready');
      for (const date of ['2027-02-12', '2027-04-11']) {
        const result = resolve(contractState, date);
        expect(result.status).toBe('needs-input');
        expect(result.reasons.join(' ')).toMatch(/2027-02-11.*CBA2-L03.15/);
      }
      expect(resolve(contractState, '2027-04-12').status).toBe('ready');
    });

    it('refuses the last or possible last Season after the deadline (CBA2-L03.14)', () => {
      const expiring = state([row('2026-27', 12_000_000)]);
      expect(resolve(expiring, '2027-02-11').status).toBe('ready');
      const june = resolve(expiring, '2027-06-05');
      expect(june.status).toBe('needs-input');
      expect(june.reasons.join(' ')).toMatch(
        /last Season of the Contract \(CBA2-L03.14\)/
      );

      const undecided = resolve(
        state([row('2026-27', 12_000_000), optionRow(null)]),
        '2027-06-05'
      );
      expect(undecided.status).toBe('needs-input');
      expect(undecided.reasons.join(' ')).toMatch(/PO is undecided/);

      // Once exercised, this is no longer a possible last Season.
      expect(
        resolve(
          state([row('2026-27', 12_000_000), optionRow(true)]),
          '2027-06-05'
        ).status
      ).toBe('ready');

      // A declined Player Option ends the Contract: a certain last Season.
      const declined = resolve(
        state([row('2026-27', 12_000_000), optionRow(false)]),
        '2027-06-05'
      );
      expect(declined.status).toBe('needs-input');
      expect(declined.reasons.join(' ')).toMatch(
        /last Season of the Contract \(CBA2-L03.14\)/
      );
    });

    it('reads an ETO in its own direction: exercising ends the Contract, declining continues it', () => {
      const at = (used: boolean | null) =>
        resolve(
          state([row('2026-27', 12_000_000), optionRow(used, 'ETO')]),
          '2027-06-05'
        );
      expect(at(null).status).toBe('needs-input');
      expect(at(null).reasons.join(' ')).toMatch(/ETO is undecided/);
      expect(at(false).status).toBe('ready');
      expect(at(true).status).toBe('needs-input');
      expect(at(true).reasons.join(' ')).toMatch(
        /last Season of the Contract \(CBA2-L03.14\)/
      );
    });

    it('names the deadline as a SIMULATION assumption in the result and the refusal', () => {
      const contractState = state([
        row('2026-27', 12_000_000),
        row('2027-28', 15_000_000),
      ]);
      const before = resolve(contractState, '2027-01-08');
      expect(before.status).toBe('ready');
      expect(before.assumptionIds).toEqual(['simulation-trade-deadline']);
      const blocked = resolve(contractState, '2027-03-01');
      expect(blocked.assumptionIds).toEqual(['simulation-trade-deadline']);
      expect(blocked.reasons.join(' ')).toMatch(
        /2027-02-11, 3 p\.m\. ET, a SIMULATION assumption; a trade dated that day counts as before it/
      );
    });
  });

  it('includes authenticated League reimbursement for a one-year Minimum Contract', () => {
    const contractState = state(
      [row('2026-27', 3_000_000, 0, [protectionStep('2027-01-10', 3_000_000)])],
      {
        signedUsing: 'Minimum Salary Exception',
        contractLength: 1,
        evidence: {
          evidenceVersion: 1,
          earnedBaseCompensation: [
            { season: '2026-27', asOfDate: '2026-12-15', amount: 1_000_000 },
          ],
          oneYearMinimum: {
            qualifies: true,
            leagueReimbursedUnearnedPortion: 500_000,
          },
          poisonPill: null,
        },
      }
    );
    const result = resolve(contractState, '2026-12-15');

    expect(result.outgoingSalary).toBe(1_500_000);
    expect(result.canonLeafIds).toEqual([
      ...SIGNING_LEAVES,
      'CBA2-A03.12',
      'CBA2-A03.1',
    ]);
  });

  describe('League reimbursement from the Minimum Annual Salary Scale', () => {
    // 2026-27 nine-YOS and two-YOS minimums: $3,524,115 and $2,449,421.
    const minimumState = (capHit = 2_449_421, salary = 3_524_115) => {
      const minimumRow = row('2026-27', salary, 0, [
        protectionStep('2027-01-10', salary),
      ]);
      minimumRow.capHit = capHit;
      return state([minimumRow], {
        signedUsing: 'Minimum Salary Exception',
        contractLength: 1,
        signingDate: '2026-07-10',
      });
    };

    it('leaves the unearned League repayment out of the reducible Salary', () => {
      const result = resolve(minimumState(), '2026-12-15', {
        yearsOfService: 9,
      });

      // Earned 3,524,115 - floor(3,524,115 x 118 / 174) = 1,134,198; the
      // $1,074,694 repayment's unearned part is floor(x 118 / 174) = 728,815.
      expect(result.status).toBe('ready');
      expect(result.outgoingSalary).toBe(1_863_013);
      expect(result.canonLeafIds).toEqual(
        expect.arrayContaining(['CBA2-A03.12', 'CBA2-C05.1', 'CBA2-C05.3'])
      );
      expect(result.assumptionIds).toEqual(
        expect.arrayContaining([
          'minimum-scale-yearly-rounding',
          'regular-season-daily-earning',
        ])
      );
    });

    it('prorates the minimums for a mid-season signing (CBA2-C19.16)', () => {
      // Signed November 23: 140 of 174 Regular Season days left. Seven-YOS
      // $3,286,399 x 140 / 174 = $2,644,229; two-YOS $2,449,421 x 140 / 174
      // = $1,970,798.50, rounded half up to $1,970,799.
      const minimumRow = row('2026-27', 2_644_229, 0, [
        protectionStep('2027-01-10', 2_644_229),
      ]);
      minimumRow.capHit = 1_970_799;
      const restOfSeason = state([minimumRow], {
        signedUsing: 'Minimum Salary Exception',
        contractLength: 1,
        signingDate: '2026-11-23',
      });
      // The three-month bar on a new signing (CBA2-L03.17) runs to February
      // 23, after January 8 deems the Salary fully protected, so a trade never
      // reaches the reimbursement. The prorated amounts must not add a second,
      // false problem.
      const result = resolve(restOfSeason, '2026-12-15', {
        yearsOfService: 7,
      });
      expect(result.status).toBe('needs-input');
      expect(result.reasons).toEqual([
        expect.stringContaining('(CBA2-L03.17)'),
      ]);

      // The full-season amounts do not match a mid-season signing.
      const fullSeason = row('2026-27', 3_286_399, 0, [
        protectionStep('2027-01-10', 3_286_399),
      ]);
      fullSeason.capHit = 2_449_421;
      const wrong = resolve(
        state([fullSeason], {
          signedUsing: 'Minimum Salary Exception',
          contractLength: 1,
          signingDate: '2026-11-23',
        }),
        '2026-12-15',
        { yearsOfService: 7 }
      );
      expect(wrong.status).toBe('needs-input');
      expect(wrong.reasons.join(' ')).toContain(
        'prorated for 140 of 174 Regular Season days'
      );
    });

    it('needs input below three Years of Service or off the scale', () => {
      const twoYos = resolve(minimumState(2_449_421, 2_449_421), '2026-12-15', {
        yearsOfService: 2,
      });
      expect(twoYos.status).toBe('needs-input');
      expect(twoYos.reasons.join(' ')).toContain('fewer than three Years');

      const wrongCapHit = resolve(minimumState(2_500_000), '2026-12-15', {
        yearsOfService: 9,
      });
      expect(wrongCapHit.status).toBe('needs-input');
      expect(wrongCapHit.reasons.join(' ')).toContain('does not match');

      const noYos = resolve(minimumState(), '2026-12-15');
      expect(noYos.status).toBe('needs-input');
      expect(noYos.reasons.join(' ')).toContain('Years of Service');
    });
  });

  it('does not invent trade-bonus treatment outside the tranche', () => {
    const kickerRow = row('2026-27', 10_000_000);
    kickerRow.tradeBonus = 500_000;
    const rowKicker = resolve(state([kickerRow]), '2027-01-08');
    const kicker = resolve(
      state([row('2026-27', 10_000_000)], { tradeKickerPercent: 0.15 }),
      '2027-01-08'
    );

    expect(rowKicker.status).toBe('needs-input');
    expect(rowKicker.reasons.join(' ')).toContain(
      'recorded trade bonus that does not match its cap hit'
    );
    expect(kicker.status).toBe('needs-input');
    expect(kicker.reasons.join(' ')).toContain('between 1% and 15%');
  });

  it('adds the trade-year trade bonus to incoming Salary only (CBA2-A04.8, A04.15, A04.16)', () => {
    const result = resolve(
      state([row('2026-27', 10_000_000)], {
        tradeKickerPercent: 15,
        signingTeam: TEAM_ID,
      }),
      '2026-12-15',
      { salaryCapAtTrade: 164_961_000 }
    );
    // 56 of 174 Regular Season days earned by Dec 15.
    const basis = Math.floor((10_000_000 * 118) / 174);
    const bonus = Math.floor((basis * 15) / 100);
    expect(result.status).toBe('ready');
    expect(result.outgoingSalary).toBe(10_000_000);
    expect(result.incomingSalary).toBe(10_000_000 + bonus);
    expect(result.tradeBonus).toMatchObject({
      percent: 15,
      calculationBasis: basis,
      statedBonus: bonus,
      tradeYearAllocation: bonus,
      maximumReduction: 0,
    });
    expect(result.assumptionIds).toEqual(
      expect.arrayContaining([
        'regular-season-daily-earning',
        'trade-bonus-not-waived',
      ])
    );
    expect(result.canonLeafIds).toEqual(
      expect.arrayContaining(['CBA2-A04.15', 'CBA2-A04.16'])
    );
  });

  it('reads prior-Season Salary for the trade-bonus maximum from contract history (CBA2-A04.9)', () => {
    const source = state([row('2026-27', 57_000_000)], {
      tradeKickerPercent: 15,
      signingTeam: TEAM_ID,
    });
    const options = { salaryCapAtTrade: 164_961_000, yearsOfService: 12 };
    const without = resolve(source, '2026-12-15', options);
    expect(without.status).toBe('needs-input');
    expect(without.reasons.join(' ')).toContain('prior season Salary');

    const history = state([row('2025-26', 57_000_000)]).terms;
    const result = resolve(source, '2026-12-15', {
      ...options,
      historicalContracts: [
        { terms: history, effectiveAt: '2026-06-05T00:00:00Z' },
      ],
    });
    // max = max(35% of Cap = $57,736,350, 105% of $57M = $59,850,000).
    expect(result.status).toBe('ready');
    expect(result.tradeBonus).toMatchObject({ tradeYearAllocation: 2_850_000 });
    expect(result.incomingSalary).toBe(59_850_000);
    expect(result.assumptionIds).toContain(
      'historical-contract-timing-context'
    );
  });

  it('counts a Likely Bonus in trade Salary and leaves an Unlikely Bonus out (CBA2-C06.1, C06.2)', () => {
    const likelyRow = row('2026-27', 10_000_000);
    likelyRow.incentives.likely = 250_000;
    likelyRow.capHit = 10_250_000; // a recorded cap hit includes the Likely Bonus
    const likely = resolve(state([likelyRow]), '2027-01-08');

    expect(likely.status).toBe('ready');
    expect(likely.currentSalary).toBe(10_250_000);
    expect(likely.outgoingSalary).toBe(10_250_000);
    expect(likely.incomingSalary).toBe(10_250_000);
    expect(likely.canonLeafIds).toEqual(
      expect.arrayContaining(['CBA2-C06.1', 'CBA2-C06.2'])
    );
    expect(likely.assumptionIds).toContain('bonus-classification-as-labeled');

    // Without a recorded cap hit the team books hold only the bare Salary.
    likelyRow.capHit = null;
    expect(
      resolve(state([likelyRow]), '2027-01-08').reasons.join(' ')
    ).toContain('no recorded cap hit');

    const unlikelyRow = row('2026-27', 10_000_000);
    unlikelyRow.incentives.unlikely = 1_000_000;
    const unlikely = resolve(state([unlikelyRow]), '2027-01-08');
    expect(unlikely.status).toBe('ready');
    expect(unlikely.outgoingSalary).toBe(10_000_000);
    expect(unlikely.incomingSalary).toBe(10_000_000);
  });

  it('reads a 120% Rookie Scale salary that already holds its Likely Bonus', () => {
    // Burries-shaped record: salary and cap hit are the full amount; only
    // the Base Compensation (salary minus the Likely Bonus) is protected.
    const rookieRow = row('2026-27', 6_417_360, 5_775_624);
    rookieRow.incentives.likely = 641_736;
    const rookie = resolve(
      state([rookieRow], { isRookieScale: true }),
      '2026-12-15'
    );
    expect(rookie.status).toBe('ready');
    expect(rookie.currentSalary).toBe(6_417_360);
    expect(rookie.outgoingSalary).toBe(6_417_360);
    expect(rookie.incomingSalary).toBe(6_417_360);
    expect(rookie.assumptionIds).toContain('rookie-likely-bonus-in-salary');

    // The same shape outside a Rookie Scale Contract stays needs-input.
    expect(resolve(state([rookieRow]), '2026-12-15').status).toBe(
      'needs-input'
    );
    // A protection that does not equal salary minus the bonus is not read
    // this way.
    const other = row('2026-27', 6_417_360, 5_000_000);
    other.incentives.likely = 641_736;
    expect(
      resolve(state([other], { isRookieScale: true }), '2026-12-15').status
    ).toBe('needs-input');
  });

  it('reads an earlier trade bonus inside the cap hit (CBA2-A04.15)', () => {
    // Kuzma-shaped record: traded once, cap hit $633,333 above Base
    // Compensation plus the Likely Bonus.
    const tradedRow = row('2026-27', 19_431_819);
    tradedRow.incentives.likely = 425_000;
    tradedRow.capHit = 20_490_152;
    const traded = resolve(
      state([tradedRow], { tradeKickerPercent: 15, signingTeam: 'WAS' }),
      '2026-12-15'
    );
    expect(traded.status).toBe('ready');
    expect(traded.outgoingSalary).toBe(20_490_152);
    expect(traded.incomingSalary).toBe(20_490_152);
    expect(traded.tradeBonus).toBeUndefined();
    expect(traded.assumptionIds).toContain('earlier-trade-bonus-in-cap-hit');
    expect(traded.canonLeafIds).toContain('CBA2-A04.15');

    // Still with the signing team, or no trade bonus: the gap needs input.
    expect(
      resolve(
        state([tradedRow], { tradeKickerPercent: 15, signingTeam: TEAM_ID }),
        '2026-12-15'
      ).status
    ).toBe('needs-input');
    expect(
      resolve(state([tradedRow], { signingTeam: 'WAS' }), '2026-12-15').status
    ).toBe('needs-input');

    // No Performance Bonus: the earlier trade bonus is still read.
    const plainRow = row('2026-27', 19_431_819);
    plainRow.capHit = 20_065_152;
    expect(
      resolve(
        state([plainRow], { tradeKickerPercent: 15, signingTeam: 'WAS' }),
        '2026-12-15'
      ).outgoingSalary
    ).toBe(20_065_152);
  });

  it('keeps bonus Salary as needs-input when it cannot be read safely', () => {
    const conflict = row('2026-27', 10_000_000);
    conflict.incentives.likely = 250_000; // capHit stays at the bare Salary
    expect(
      resolve(state([conflict]), '2027-01-08').reasons.join(' ')
    ).toContain('cap hit does not equal');

    const partial = row('2026-27', 10_000_000, 4_000_000);
    partial.incentives.likely = 250_000;
    partial.capHit = 10_250_000;
    // Before the Regular Season nothing is earned, so only 4M is protected.
    const partialResult = resolve(state([partial]), '2026-09-01');
    expect(partialResult.status).toBe('needs-input');
    expect(partialResult.reasons.join(' ')).toContain('not fully protected');

    const invalid = row('2026-27', 10_000_000);
    invalid.incentives.unlikely = -1;
    expect(resolve(state([invalid]), '2027-01-08').reasons.join(' ')).toContain(
      'Unlikely Bonus is missing or invalid'
    );
  });
});

describe('2025-26 zero/one-YOS Minimum uplift', () => {
  const calendar2026: GovernedCalendarResolution = {
    ...calendar,
    seasonKey: '2025-26',
    regularSeasonOpening: {
      ...calendar.regularSeasonOpening!,
      value: '2025-10-21',
    },
    regularSeasonClosing: {
      ...calendar.regularSeasonClosing!,
      value: '2026-04-12',
    },
  };
  const at = (salary: number) => {
    const contractState = state(
      [row('2025-26', salary), row('2026-27', 2_411_090)],
      {
        signedUsing: 'Minimum Salary Exception',
        contractLength: 2,
      }
    );
    return resolveGovernedTradeSalaryBasis({
      contractState,
      contractManifest: {
        ...manifest(contractState),
        salaryCapYear: 2026,
        seasonKey: '2025-26',
      },
      calendar: calendar2026,
      worldId: WORLD_ID,
      teamId: TEAM_ID,
      playerId: PLAYER_ID,
      asOfDate: '2026-06-05',
      salaryCapYear: 2026,
    });
  };

  it('blocks June 5 finalist Standard players, but not other teams or Two-Way players (L03.15)', () => {
    const check = (teamId: string, twoWay = false) => {
      const contractState = state(
        [row('2025-26', 2_000_000), row('2026-27', 2_100_000)],
        twoWay ? { contractType: 'Two-Way' } : {}
      );
      return resolveGovernedTradeSalaryBasis({
        contractState,
        contractManifest: {
          ...manifest(contractState),
          salaryCapYear: 2026,
          seasonKey: '2025-26',
        },
        calendar: calendar2026,
        worldId: WORLD_ID,
        teamId,
        playerId: PLAYER_ID,
        asOfDate: '2026-06-05',
        salaryCapYear: 2026,
      });
    };
    for (const team of ['NYK', 'SAS']) {
      const blocked = check(team);
      expect(blocked.status).toBe('needs-input');
      expect(blocked.reasons.join(' ')).toContain('CBA2-L03.15');
      expect(blocked.assumptionIds).toContain('june5-postseason-rosters');
      expect(check(team, true).reasons.join(' ')).not.toContain(
        'postseason roster'
      );
    }
    expect(check('CHI').status).toBe('ready');
    expect(check('TOR').status).toBe('ready');
  });

  it('matches a Contract carrying an Apron uplift at its Salary; the uplift moves in the books', () => {
    const uplift = at(623_967);
    expect(uplift.status).toBe('ready');
    expect(uplift.outgoingSalary).toBe(623_967);
    expect(uplift.incomingSalary).toBe(623_967);
    expect(at(857_804).status).toBe('ready');
  });

  it('marks a two-Season, bonus-free Minimum Exception Contract as acquirable with the Minimum Exception', () => {
    expect(at(623_967).minimumExceptionAcquisition).toBe(true);
    const longer = state(
      [
        row('2025-26', 623_967),
        row('2026-27', 2_411_090),
        row('2027-28', 2_500_000),
      ],
      { signedUsing: 'Minimum Salary Exception', contractLength: 3 }
    );
    const result = resolveGovernedTradeSalaryBasis({
      contractState: longer,
      contractManifest: {
        ...manifest(longer),
        salaryCapYear: 2026,
        seasonKey: '2025-26',
      },
      calendar: calendar2026,
      worldId: WORLD_ID,
      teamId: TEAM_ID,
      playerId: PLAYER_ID,
      asOfDate: '2026-06-05',
      salaryCapYear: 2026,
    });
    expect(result.status).toBe('ready');
    expect(result.minimumExceptionAcquisition).toBeUndefined();
    // Seasons left, counting the current Salary Cap Year (exception paths).
    expect(at(623_967).contractSeasonsRemaining).toBe(2);
    expect(result.contractSeasonsRemaining).toBe(3);
  });
});

describe('governed poison-pill incoming basis', () => {
  const extensionSignedAt = '2026-10-01T12:00:00-04:00';

  it('averages the original final year with every fixed extended year only before the boundary', () => {
    const contractState = state(
      [
        row('2026-27', 10_000_000),
        row('2027-28', 20_000_000),
        row('2028-29', 22_000_000),
        row('2029-30', 24_000_000),
      ],
      {
        isExtension: true,
        isRookieScale: true,
        evidence: {
          evidenceVersion: 1,
          earnedBaseCompensation: [],
          oneYearMinimum: null,
          poisonPill: {
            rookieScaleExtendedUnderVii7b: true,
            extensionSignedAt,
            firstFollowingSalaryCapYearStartsAt: '2027-07-01T00:00:00-04:00',
            originalLastSeason: '2026-27',
            extendedTerms: [
              fixed('2027-28', 20_000_000),
              fixed('2028-29', 22_000_000),
              fixed('2029-30', 24_000_000),
            ],
          },
        },
      }
    );

    const active = resolve(contractState, '2027-02-01', {
      extensionEffectiveAt: extensionSignedAt,
    });
    const expired = resolve(contractState, '2027-04-12', {
      extensionEffectiveAt: extensionSignedAt,
    });
    expect(active.poisonPillIncomingSalary).toBe(19_000_000);
    expect(active.canonLeafIds).toContain('CBA2-A03.5');
    // The same terms extending a contract that was itself an extension (a
    // Veteran Extension, VII §7(a)), even with an old copied rookie label.
    const veteran = resolve(contractState, '2027-02-01', {
      extensionEffectiveAt: extensionSignedAt,
      rookieScaleExtension: false,
    });
    expect(veteran.poisonPillIncomingSalary ?? null).toBeNull();
    expect(veteran.canonLeafIds).not.toContain('CBA2-A03.5');
    // Still before July 1; post-season changes outgoing, not poison-pill timing.
    expect(expired.poisonPillIncomingSalary).toBe(19_000_000);
  });

  it('averages a signed future Rookie Scale Extension for the acquiring Team (CBA2-A03.5)', () => {
    const draft = state(
      [
        row('2023-24', 8_000_000),
        row('2024-25', 8_500_000),
        row('2025-26', 9_000_000),
        row('2026-27', 10_000_000),
      ],
      { isRookieScale: true, signingDate: '2023-07-05' }
    );
    const original = makeResultingState({
      ...draft,
      terms: { ...draft.terms, startSeason: '2023-24', endSeason: '2026-27' },
    });
    const extension = (salaries: number[], signingDate = '2026-10-01') => {
      const rows = salaries.map((salary, index) =>
        row(`${2027 + index}-${String(28 + index).slice(-2)}`, salary)
      );
      return {
        ...state(rows, { isExtension: true, isRookieScale: true, signingDate })
          .terms,
        startSeason: '2027-28',
        endSeason: rows.at(-1)!.season,
      };
    };
    const check = (
      terms: ReturnType<typeof extension>,
      asOfDate = '2026-11-14'
    ) =>
      resolveGovernedTradeSalaryBasis({
        contractState: original,
        contractManifest: manifest(original),
        relatedContracts: [terms],
        calendar,
        worldId: WORLD_ID,
        teamId: TEAM_ID,
        playerId: PLAYER_ID,
        asOfDate,
        salaryCapYear: YEAR,
        salaryCapAtTrade: 164_961_000,
      });

    // (10 + 20 + 22 + 24) / 4 = 19 million; the sender still sends 10 million.
    const fixed = check(extension([20_000_000, 22_000_000, 24_000_000]));
    expect(fixed.status).toBe('ready');
    expect(fixed.outgoingSalary).toBe(10_000_000);
    expect(fixed.incomingSalary).toBe(10_000_000);
    expect(fixed.poisonPillIncomingSalary).toBe(19_000_000);
    expect(fixed.canonLeafIds).toContain('CBA2-A03.5');
    expect(fixed.assumptionIds).toContain('rookie-extension-fixed-salary');
    // The acquiring Team takes on the extended Seasons too.
    expect(fixed.contractSeasonsRemaining).toBe(4);

    // Not yet signed at the world date: no poison pill.
    const unsigned = check(
      extension([20_000_000, 22_000_000, 24_000_000], '2026-12-01')
    );
    expect(unsigned.status).toBe('ready');
    expect(unsigned.poisonPillIncomingSalary).toBeNull();
    expect(unsigned.contractSeasonsRemaining).toBe(1);

    // A first Salary at 25% of the Cap may be a percentage of a future Cap.
    const maximum = check(extension([41_240_250, 44_539_470]));
    expect(maximum.status).toBe('needs-input');
    expect(maximum.reasons.join(' ')).toContain('contracted percentage');

    // A recorded Salary-Cap percentage is taken on 104.5% of the Cap at the
    // trade, $164,961,000 x 1.045 = $172,384,245 (CBA2-A03.6). All Seasons
    // at 25%, 27%, 29%, 31%, 33%: (10,000,000 + 249,957,155.25) / 6.
    const withPercents = (
      terms: ReturnType<typeof extension>,
      percents: (number | undefined)[]
    ) => ({
      ...terms,
      salaries: terms.salaries.map((entry, index) =>
        percents[index] === undefined
          ? entry
          : { ...entry, capPercent: percents[index] }
      ),
    });
    const fullMax = withPercents(
      extension([43_500_000, 46_980_000, 50_460_000, 53_940_000, 57_420_000]),
      [25, 27, 29, 31, 33]
    );
    const percentResult = check(fullMax);
    expect(percentResult.status).toBe('ready');
    expect(percentResult.poisonPillIncomingSalary).toBe(43_326_192);
    expect(percentResult.outgoingSalary).toBe(10_000_000);
    expect(percentResult.canonLeafIds).toEqual(
      expect.arrayContaining(['CBA2-A03.5', 'CBA2-A03.6', 'CBA2-A03.14'])
    );
    expect(percentResult.assumptionIds ?? []).not.toContain(
      'rookie-extension-fixed-salary'
    );
    // First Season 25%, the rest fixed dollars:
    // (10,000,000 + 43,096,061.25 + 41,201,600 + 44,497,728) / 4.
    const firstOnly = check(
      withPercents(extension([44_000_000, 41_201_600, 44_497_728]), [25])
    );
    expect(firstOnly.status).toBe('ready');
    expect(firstOnly.poisonPillIncomingSalary).toBe(34_698_847);
    // A later Season's percentage without the first Season's is not ordinary.
    const laterOnly = check(
      withPercents(extension([44_000_000, 41_201_600]), [undefined, 25])
    );
    expect(laterOnly.status).toBe('needs-input');
    // Above the ordinary 25% maximum (no Higher Max credit, CBA2-A03.14).
    const higher = check(
      withPercents(extension([49_000_000, 52_000_000]), [30, 32])
    );
    expect(higher.status).toBe('needs-input');
    expect(higher.reasons.join(' ')).toContain('above 25%');

    // A missing extended Season cannot be averaged.
    const gap = extension([20_000_000, 22_000_000]);
    const broken = check({ ...gap, endSeason: '2029-30' });
    expect(broken.status).toBe('needs-input');
    expect(broken.reasons.join(' ')).toContain('complete exact Salaries');
  });

  it('pays the trade bonus a signed Rookie Scale Extension adds, inside the poison-pill average (CBA2-A04.19, A04.4, A03.5)', () => {
    // Amen Thompson-like: pick 4 of 2023 at 120% of scale in 2026-27, a
    // five-year $208M Extension signed 2026-09-03 with a 10% trade bonus.
    const draft = state([row('2026-27', 12_258_609)], {
      isRookieScale: true,
      signingDate: '2023-07-05',
      signingTeam: TEAM_ID,
    });
    const original = makeResultingState({
      ...draft,
      terms: { ...draft.terms, startSeason: '2023-24', endSeason: '2026-27' },
    });
    const salaries = [
      35_862_069, 38_731_034, 41_600_000, 44_468_966, 47_337_931,
    ];
    const rows = salaries.map((salary, index) =>
      row(`${2027 + index}-${String(28 + index).slice(-2)}`, salary)
    );
    const extension = {
      ...state(rows, {
        isExtension: true,
        isRookieScale: true,
        signingDate: '2026-09-03',
        signingTeam: TEAM_ID,
        tradeKickerPercent: 10,
      }).terms,
      startSeason: '2027-28',
      endSeason: '2031-32',
    };
    const proof = {
      contractId: 'extension-contract',
      ledgerId: 'extension-ledger',
      ledgerVersion: 1,
      contractVersion: 1,
      stateDigest: 'fnv1a64:0123456789abcdef',
    };
    const result = resolveGovernedTradeSalaryBasis({
      contractState: original,
      contractManifest: manifest(original),
      relatedContracts: [extension],
      relatedProofs: new Map([[extension, proof]]),
      draftYear: 2023,
      draftPick: 4,
      yearsOfService: 3,
      calendar,
      worldId: WORLD_ID,
      teamId: TEAM_ID,
      playerId: PLAYER_ID,
      asOfDate: '2026-12-12',
      salaryCapYear: YEAR,
      salaryCapAtTrade: 164_961_000,
    });
    expect(result.status).toBe('ready');
    // The trade year is at 120% of its Rookie Scale Amount: no trade-year
    // bonus, so matching Salary is unchanged (CBA2-A04.4).
    expect(result.outgoingSalary).toBe(12_258_609);
    expect(result.incomingSalary).toBe(12_258_609);
    expect(result.tradeBonus).toMatchObject({
      percent: 10,
      statedBonus: 21_652_466,
      tradeYearAllocation: 0,
      maximumReduction: 3_608_746,
      extension: { firstSeason: '2027-28', ...proof },
    });
    // Poison pill: (12,258,609 + $208M + 5 x 3,608,744) / 6.
    expect(result.poisonPillIncomingSalary).toBe(39_717_054);
    expect(result.assumptionIds).toEqual(
      expect.arrayContaining([
        'rookie-extension-fixed-salary',
        'poison-pill-with-trade-bonus',
      ])
    );
    expect(result.canonLeafIds).toEqual(
      expect.arrayContaining(['CBA2-A03.5', 'CBA2-A04.19', 'CBA2-A04.4'])
    );
    // Without the collected Rookie Scale Amount it still needs input.
    const unknownPick = resolveGovernedTradeSalaryBasis({
      contractState: original,
      contractManifest: manifest(original),
      relatedContracts: [extension],
      draftYear: 2023,
      yearsOfService: 3,
      calendar,
      worldId: WORLD_ID,
      teamId: TEAM_ID,
      playerId: PLAYER_ID,
      asOfDate: '2026-12-12',
      salaryCapYear: YEAR,
      salaryCapAtTrade: 164_961_000,
    });
    expect(unknownPick.status).toBe('needs-input');
    expect(unknownPick.reasons.join(' ')).toContain('120%');
    // Waiving the whole bonus takes it out of the average too:
    // (12,258,609 + $208M) / 6.
    const waived = waiveTradeBonus(
      result as GovernedTradeSalaryBasis,
      21_652_466
    );
    expect(waived.ok).toBe(true);
    if (waived.ok) {
      expect(waived.basis.poisonPillIncomingSalary).toBe(36_709_768);
    }
  });

  it('keeps a trade bonus an earlier trade recorded in the poison-pill average (CBA2-A04.15, A03.5)', () => {
    // The same Contract after one trade: the bonus is on the extended
    // Seasons and is not paid again.
    const original = makeResultingState({
      ...state([row('2026-27', 12_258_609)], {
        isRookieScale: true,
        signingDate: '2023-07-05',
        signingTeam: 'OTH',
      }),
    });
    original.terms = {
      ...original.terms,
      startSeason: '2023-24',
      endSeason: '2026-27',
    };
    const salaries = [
      35_862_069, 38_731_034, 41_600_000, 44_468_966, 47_337_931,
    ];
    const amended = (bonus: number, capHitExtra: number) => ({
      ...state(
        salaries.map((salary, index) => ({
          ...row(`${2027 + index}-${String(28 + index).slice(-2)}`, salary),
          tradeBonus: bonus,
          capHit: salary + capHitExtra,
        })),
        {
          isExtension: true,
          isRookieScale: true,
          signingDate: '2026-09-03',
          signingTeam: 'OTH',
          tradeKickerPercent: 10,
        }
      ).terms,
      startSeason: '2027-28',
      endSeason: '2031-32',
    });
    const resolve = (extension: ReturnType<typeof amended>) =>
      resolveGovernedTradeSalaryBasis({
        contractState: original,
        contractManifest: manifest(original),
        relatedContracts: [extension],
        draftYear: 2023,
        draftPick: 4,
        yearsOfService: 3,
        calendar,
        worldId: WORLD_ID,
        teamId: TEAM_ID,
        playerId: PLAYER_ID,
        asOfDate: '2026-12-12',
        salaryCapYear: YEAR,
        salaryCapAtTrade: 164_961_000,
      });
    const result = resolve(amended(3_608_744, 3_608_744));
    expect(result.status).toBe('ready');
    // (12,258,609 + $208M + 5 x 3,608,744) / 6.
    expect(result.poisonPillIncomingSalary).toBe(39_717_054);
    const mismatch = resolve(amended(3_608_744, 0));
    expect(mismatch.status).toBe('needs-input');
    expect(mismatch.reasons.join(' ')).toContain('does not match its cap hit');
    // A bonus the earlier trade paid into this Season counts on both sides.
    const paidNow = makeResultingState({
      ...state(
        [
          {
            ...row('2026-27', 10_000_000),
            tradeBonus: 1_000_000,
            capHit: 11_000_000,
          },
        ],
        {
          isRookieScale: true,
          signingDate: '2023-07-05',
          signingTeam: 'OTH',
        }
      ),
    });
    paidNow.terms = {
      ...paidNow.terms,
      startSeason: '2023-24',
      endSeason: '2026-27',
    };
    const second = resolveGovernedTradeSalaryBasis({
      contractState: paidNow,
      contractManifest: manifest(paidNow),
      relatedContracts: [amended(3_608_744, 3_608_744)],
      draftYear: 2023,
      draftPick: 4,
      yearsOfService: 3,
      calendar,
      worldId: WORLD_ID,
      teamId: TEAM_ID,
      playerId: PLAYER_ID,
      asOfDate: '2026-12-12',
      salaryCapYear: YEAR,
      salaryCapAtTrade: 164_961_000,
    });
    expect(second.status).toBe('ready');
    expect(second.outgoingSalary).toBe(11_000_000);
    // (11,000,000 + $208M + 5 x 3,608,744) / 6.
    expect(second.poisonPillIncomingSalary).toBe(39_507_286);
  });

  it('uses 104.5% Cap, no Higher Max credit, and the over-maximum deemed amendment', () => {
    const contractState = state(
      [row('2026-27', 10_000_000), row('2027-28', 51_000_000)],
      {
        isExtension: true,
        isRookieScale: true,
        evidence: {
          evidenceVersion: 1,
          earnedBaseCompensation: [],
          oneYearMinimum: null,
          poisonPill: {
            rookieScaleExtendedUnderVii7b: true,
            extensionSignedAt,
            firstFollowingSalaryCapYearStartsAt: '2027-07-01T00:00:00-04:00',
            originalLastSeason: '2026-27',
            extendedTerms: [
              {
                season: '2027-28',
                salaryBasis: 'percentage-of-assumed-cap',
                fixedSalary: null,
                salaryPercentage: 0.25,
                unlikelyBonuses: 2_000_000,
                applicableMaximumAnnualSalary: 35_000_000,
              },
            ],
          },
        },
      }
    );
    const result = resolve(contractState, '2027-02-01', {
      extensionEffectiveAt: extensionSignedAt,
      salaryCapAtTrade: 164_961_000,
    });

    expect(result.poisonPillIncomingSalary).toBe(21_500_000);
    expect(result.canonLeafIds).toEqual([
      ...SIGNING_LEAVES,
      'CBA2-A03.2',
      'CBA2-A03.5',
      'CBA2-A03.6',
      'CBA2-A03.10',
      'CBA2-A03.14',
    ]);
  });

  it('rejects a Higher Max percentage and missing governed Cap', () => {
    const evidence = {
      evidenceVersion: 1 as const,
      earnedBaseCompensation: [],
      oneYearMinimum: null,
      poisonPill: {
        rookieScaleExtendedUnderVii7b: true,
        extensionSignedAt,
        firstFollowingSalaryCapYearStartsAt: '2027-07-01T00:00:00-04:00',
        originalLastSeason: '2026-27',
        extendedTerms: [
          {
            season: '2027-28',
            salaryBasis: 'percentage-of-assumed-cap' as const,
            fixedSalary: null,
            salaryPercentage: 0.3,
            unlikelyBonuses: 0,
            applicableMaximumAnnualSalary: 60_000_000,
          },
        ],
      },
    };
    const contractState = state(
      [row('2026-27', 10_000_000), row('2027-28', 51_000_000)],
      { isExtension: true, isRookieScale: true, evidence }
    );

    const higherMax = resolve(contractState, '2027-02-01', {
      extensionEffectiveAt: extensionSignedAt,
      salaryCapAtTrade: 164_961_000,
    });
    const noCapState = state(
      [row('2026-27', 10_000_000), row('2027-28', 51_000_000)],
      {
        isExtension: true,
        isRookieScale: true,
        evidence: {
          ...evidence,
          poisonPill: {
            ...evidence.poisonPill,
            extendedTerms: [
              {
                ...evidence.poisonPill.extendedTerms[0],
                salaryPercentage: 0.25,
              },
            ],
          },
        },
      }
    );
    const noCap = resolve(noCapState, '2027-02-01', {
      extensionEffectiveAt: extensionSignedAt,
    });

    expect(higherMax.status).toBe('needs-input');
    expect(noCap.status).toBe('needs-input');
  });
});

describe('saved-world validation trust boundary', () => {
  it('rejects a missing Team identity before loading world authority', async () => {
    await expect(
      loadWorldGovernedTradeSalaryBasisEntries({
        worldId: WORLD_ID,
        teamId: '   ',
        rosterPlayerIds: [PLAYER_ID],
        worldAsOfDate: '2027-01-08',
        salaryCapYear: YEAR,
      })
    ).rejects.toThrow('requires a Team identity');
  });

  it('uses ready authority and rejects a byte-identical player with a different world identity', () => {
    const authority = resolve(
      state([row('2026-27', 10_000_000)]),
      '2027-01-08'
    );
    const player: MatchingValuePlayer = {
      id: PLAYER_ID,
      salary: 1,
      governedTradeSalaryBasis: authority,
    };
    const accepted = computeMatchingValues({
      teams: [{ teamId: TEAM_ID, sends: [player] }],
      yearKey: '2026-27',
      worldId: WORLD_ID,
      asOfDate: '2027-01-08',
      requireGovernedSalaryBasis: true,
    });
    const tampered = computeMatchingValues({
      teams: [{ teamId: TEAM_ID, sends: [{ ...player }] }],
      yearKey: YEAR,
      worldId: 'other-world',
      asOfDate: '2027-01-08',
      requireGovernedSalaryBasis: true,
    });

    expect(accepted.salaryBasisIssues).toEqual([]);
    expect(player.matchOutgoing).toBe(10_000_000);
    expect(tampered.salaryBasisIssues[0]?.reason).toContain('does not match');
  });

  it('never falls back to legacy salary when sign-and-trade authority is malformed', () => {
    const player: MatchingValuePlayer = {
      id: PLAYER_ID,
      salary: 99_000_000,
      signAndTrade: true,
      governedSignAndTradeAuthority: { status: 'forged' } as never,
    };

    const result = computeMatchingValues({
      teams: [{ teamId: TEAM_ID, sends: [player] }],
      yearKey: '2026-27',
      worldId: WORLD_ID,
      asOfDate: '2027-01-08',
      requireGovernedSalaryBasis: true,
    });

    expect(result.salaryBasisIssues[0]?.reason).toContain(
      'missing or malformed'
    );
    expect(player.matchOutgoing).toBe(0);
    expect(player.matchIncoming).toBe(0);
  });

  it('treats equivalent team identity casing as the same governed team', () => {
    const authority = resolve(
      state([row('2026-27', 10_000_000)]),
      '2027-01-08'
    );
    const result = computeMatchingValues({
      teams: [
        {
          teamId: TEAM_ID.toLowerCase(),
          sends: [
            {
              id: PLAYER_ID,
              salary: 1,
              governedTradeSalaryBasis: authority,
            },
          ],
        },
      ],
      yearKey: '2026-27',
      worldId: WORLD_ID,
      asOfDate: '2027-01-08',
      requireGovernedSalaryBasis: true,
    });

    expect(result.salaryBasisIssues).toEqual([]);
  });

  it('preserves unmatched roster players without an undefined authority key', () => {
    const player = { playerId: PLAYER_ID, name: 'Fixture Player' };
    const [unmatched] = attachGovernedTradeSalaryBasisToRoster(
      [player],
      new Map()
    );

    expect(resolveTradeSalaryBasisPlayerId(player)).toBe(PLAYER_ID);
    expect(
      resolveTradeSalaryBasisPlayerId({ bio: { playerId: PLAYER_ID } })
    ).toBe(PLAYER_ID);
    expect(unmatched).toBe(player);
    expect('governedTradeSalaryBasis' in unmatched).toBe(false);
  });

  it('carries proof through apply validation but strips it from mutable player persistence', () => {
    const authority = resolve(
      state([row('2026-27', 10_000_000)]),
      '2027-01-08'
    );
    const normalized = normalizeTradeContextPayload({
      teams: [
        {
          teamCode: TEAM_ID,
          sends: [
            {
              player_id: PLAYER_ID,
              tradeTo: 'LAL',
              governedTradeSalaryBasis: authority,
            },
          ],
        },
        { teamCode: 'LAL', sends: [] },
      ],
    });
    const persistencePlayer = normalizeCurrentStatePlayerSnapshot({
      player_id: PLAYER_ID,
      teamCode: 'LAL',
      governedTradeSalaryBasis: authority,
    });

    expect(normalized.teams[0].sends[0].governedTradeSalaryBasis).toEqual(
      authority
    );
    expect(persistencePlayer).not.toHaveProperty('governedTradeSalaryBasis');
  });

  it('replaces a payload salary receipt with live current-state authority at apply time', () => {
    const authority = resolve(
      state([row('2026-27', 10_000_000)]),
      '2027-01-08'
    );
    const forged = {
      ...authority,
      outgoingSalary: 1,
      incomingSalary: 1,
      aggregationFacts: {
        acquisition: {
          status: 'known',
          acquiredAt: '2020-01-01',
          viaException: false,
        },
        minimumSalaryCapYear: YEAR,
        minimumTradedPlayer: false,
      },
    };
    const fromLiveState = buildTradeValidationPlayer({
      player: {
        player_id: PLAYER_ID,
        governedTradeSalaryBasis: forged,
      },
      sourceTeamState: {
        [Symbol.for('scoutzero.liveGovernedTradeSalaryAuthority')]: true,
        players: [
          { player_id: PLAYER_ID, governedTradeSalaryBasis: authority },
        ],
      },
    });
    const withoutLiveState = buildTradeValidationPlayer({
      player: {
        player_id: PLAYER_ID,
        governedTradeSalaryBasis: forged,
      },
      sourceTeamState: {
        [Symbol.for('scoutzero.liveGovernedTradeSalaryAuthority')]: true,
        players: [{ player_id: PLAYER_ID }],
      },
    });

    expect(fromLiveState.governedTradeSalaryBasis).toEqual(authority);
    expect(withoutLiveState).not.toHaveProperty('governedTradeSalaryBasis');
  });

  it('finds a prior-team Contract overlay but rejects duplicate ownership', () => {
    const overlay = {
      payloadVersion: 2 as const,
      ledgerId: 'ledger-prior-team',
      ledgerVersion: 1,
      events: [signingEvent()],
    };
    const unique = collectUniqueWorldContractEventLedgers([
      { teamCode: 'LAL', contractEventLedgers: [] },
      { teamCode: 'BOS', contractEventLedgers: [overlay] },
    ]);

    expect(unique.get(overlay.ledgerId)).toEqual(overlay);
    expect(() =>
      collectUniqueWorldContractEventLedgers([
        { teamCode: 'LAL', contractEventLedgers: [overlay] },
        { teamCode: 'BOS', contractEventLedgers: [overlay] },
      ])
    ).toThrow('owned by more than one Team snapshot');
  });
});

function fixed(season: string, salary: number) {
  return {
    season,
    salaryBasis: 'fixed' as const,
    fixedSalary: salary,
    salaryPercentage: null,
    unlikelyBonuses: 0,
    applicableMaximumAnnualSalary: salary,
  };
}

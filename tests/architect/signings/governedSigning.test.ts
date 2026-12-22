import { tradeMinimumUpliftFor } from '@/features/architect/utils/tradeMachine/utils/tradeMinimumUplift';
import { describe, expect, it } from 'vitest';

import { validateSigning } from '@/features/architect/utils/capLegalityValidation';
import { getCapRulesForYear } from '@/features/architect/utils/capRulesProfile';
import {
  applyWorldMutation,
  buildGeneralMutationDashboardReloadTeamSnapshot,
  computeWorldMutation,
  persistWorldMutation,
  type ArchitectMutationContract,
  type ArchitectMutationPlayerRecord,
  type ArchitectMutationTeamRecord,
  type MutationDocumentSnapshotReceipt,
} from '@/features/architect/utils/mutationPipeline';
import { mutationSnapshotDigest } from '@/features/architect/utils/mutationPipeline.snapshotDigest';
import {
  applyGovernedSigningSetOff,
  resolveGovernedSigningAuthority,
} from '@/features/architect/utils/signings';
import { GovernedWaiverLifecycleZ } from '@/schemas/governedWaiver';
import type { TeamSalaryBookInputs } from '@/schemas/salaryBooks';
import { getAllMockData, seedMockData } from '../../__mocks__/firebase';
import {
  getMockTeamSnapshot,
  seedTeamSnapshot,
  seedWorldMetadata,
  type MockTeam,
} from '../../helpers/architectTestHelpers';

const WORLD_ID = 'world-bze-286';
const TEAM_ID = 'MIA';
const PLAYER_ID = 'player-bze-286';
const OPERATION_ID = 'operation-bze-286';
const WORLD_DATE = '2026-07-08';
const RECORDED_AT = '2026-08-21T12:00:00-04:00';

function contract(
  overrides: Partial<ArchitectMutationContract> = {}
): ArchitectMutationContract {
  return {
    contractType: 'Standard',
    years: 2,
    contractYears: 2,
    totalValue: 21_000_000,
    signedUsing: 'Full MLE',
    salariesByYear: [
      {
        season: '2026-27',
        salary: 10_000_000,
        capHit: 10_000_000,
        guaranteed: true,
      },
      {
        season: '2027-28',
        salary: 11_000_000,
        capHit: 11_000_000,
        guaranteed: true,
      },
    ],
    ...overrides,
  };
}

function player(
  overrides: Partial<ArchitectMutationPlayerRecord> = {}
): ArchitectMutationPlayerRecord {
  return {
    id: PLAYER_ID,
    player_id: PLAYER_ID,
    playerId: PLAYER_ID,
    name: 'Governed Signing Player',
    displayName: 'Governed Signing Player',
    teamCode: null,
    bio: { yearsExperience: 6 },
    contract: null,
    ...overrides,
  };
}

function team(
  overrides: Partial<ArchitectMutationTeamRecord> = {}
): ArchitectMutationTeamRecord {
  return {
    teamCode: TEAM_ID,
    teamName: 'Miami Heat',
    roster: [],
    players: [],
    capHolds: [],
    deadCap: [],
    contractEventLedgers: [],
    exceptions: {
      mle: {
        enabled: true,
        available: true,
        amount: 14_104_000,
        maxAmount: 14_104_000,
        totalAmount: 14_104_000,
        usedAmount: 0,
        remainingAmount: 14_104_000,
      },
      room: {
        enabled: true,
        available: true,
        amount: 8_781_000,
        maxAmount: 8_781_000,
        totalAmount: 8_781_000,
        usedAmount: 0,
        remainingAmount: 8_781_000,
      },
      bae: {
        enabled: true,
        available: true,
        amount: 5_477_000,
        maxAmount: 5_477_000,
        totalAmount: 5_477_000,
        usedAmount: 0,
        remainingAmount: 5_477_000,
      },
    },
    totals: {
      teamSalary: 100_000_000,
      apronTeamSalary: 101_000_000,
      taxSalary: 102_000_000,
      totalSalary: 100_000_000,
      capHit: 100_000_000,
      totalCapAllocations: 100_000_000,
      rosterCount: 0,
    },
    source: { type: 'world-snapshot', provider: 'test' },
    ...overrides,
  };
}

function governedSalaryBookInputs({
  taxBaselineEffectiveFrom = '2026-07-01T00:00:00Z',
}: {
  taxBaselineEffectiveFrom?: string;
} = {}): TeamSalaryBookInputs {
  const line = (
    ledger: 'apron-team-salary' | 'tax-salary',
    leafId: string,
    amount: number
  ) => ({
    id: `${ledger}:${leafId}`,
    ledger,
    label: leafId,
    amount,
    effectiveFrom: '2026-07-01T00:00:00Z',
    canonLeafIds: [leafId],
    source: {
      authority: 'external-determination' as const,
      reference: `fixture:${leafId}`,
    },
  });
  return {
    version: 1 as const,
    salaryCapYear: 2027,
    apronAdjustments: {
      status: 'ready' as const,
      lineItems: [
        line('apron-team-salary', 'CBA2-C07.2', 1_000_000),
        line('apron-team-salary', 'CBA2-C07.3', 0),
        line('apron-team-salary', 'CBA2-C07.4', 0),
        line('apron-team-salary', 'CBA2-C07.5', 0),
        line('apron-team-salary', 'CBA2-C07.6', 0),
        line('apron-team-salary', 'CBA2-C07.7', 0),
        line('apron-team-salary', 'CBA2-C07.8', 0),
        line('apron-team-salary', 'CBA2-C07.9', 0),
        line('apron-team-salary', 'CBA2-C07.10', 0),
        line('apron-team-salary', 'CBA2-C07.11', 0),
      ],
    },
    taxSalary: {
      status: 'ready' as const,
      lineItems: [
        {
          ...line('tax-salary', 'CBA2-C08.1', 100_000_000),
          effectiveFrom: taxBaselineEffectiveFrom,
        },
        line('tax-salary', 'CBA2-C08.2', 0),
        line('tax-salary', 'CBA2-C08.3', 0),
        line('tax-salary', 'CBA2-C08.4', 0),
        line('tax-salary', 'CBA2-C08.5', 0),
        line('tax-salary', 'CBA2-C08.6', 0),
        line('tax-salary', 'CBA2-C08.7', 0),
        line('tax-salary', 'CBA2-C08.8', 0),
      ],
    },
  };
}

function governedRosterPlayers(): ArchitectMutationPlayerRecord[] {
  return Array.from({ length: 14 }, (_, index) => ({
    id: `filler-${index + 1}`,
    playerId: `filler-${index + 1}`,
    player_id: `filler-${index + 1}`,
    name: `Filler ${index + 1}`,
    displayName: `Filler ${index + 1}`,
    teamCode: TEAM_ID,
    contract: {
      contractType: 'Standard',
      years: 1,
      contractYears: 1,
      totalValue: 1_000_000,
      salariesByYear: [
        {
          season: '2026-27',
          salary: 1_000_000,
          capHit: 1_000_000,
          guaranteed: true,
        },
      ],
    },
  }));
}

function governedTeam(
  overrides: Partial<ArchitectMutationTeamRecord> = {}
): ArchitectMutationTeamRecord {
  const players = governedRosterPlayers();
  return team({
    roster: players.map((entry) => String(entry.playerId)),
    players,
    salaryBookInputs: governedSalaryBookInputs(),
    ...overrides,
  });
}

function localReceipt(data: unknown): MutationDocumentSnapshotReceipt {
  const digest = mutationSnapshotDigest(data);
  return Object.freeze({
    exists: true,
    digest,
    sourceWorldId: WORLD_ID,
    sourceDigest: digest,
    sourceLineage: Object.freeze([]),
  });
}

function computeSigning({
  targetTeam = team(),
  targetPlayer = player(),
  signingContract = contract(),
  asOfDate = WORLD_DATE,
  signedUsing = 'Full MLE',
  recordedAt = RECORDED_AT,
}: {
  targetTeam?: ArchitectMutationTeamRecord;
  targetPlayer?: ArchitectMutationPlayerRecord;
  signingContract?: ArchitectMutationContract;
  asOfDate?: string | null;
  signedUsing?: string | null;
  recordedAt?: string;
} = {}) {
  return computeWorldMutation({
    mutationType: 'signFreeAgent',
    payload: {
      teamCode: TEAM_ID,
      playerId: PLAYER_ID,
      contract: signingContract,
      signedUsing,
    },
    currentState: {
      team: targetTeam,
      player: targetPlayer,
      teamCode: TEAM_ID,
      signingTeamSnapshot: localReceipt(targetTeam),
      signingPlayerSnapshot: localReceipt(targetPlayer),
    },
    seasonId: '2026-27',
    timestamp: Date.parse(recordedAt),
    asOfDate,
    worldId: WORLD_ID,
    operationId: OPERATION_ID,
    authoringIdentity: 'user-bze-286',
    recordedAt,
  });
}

function waiverLifecycle() {
  const row = (season: string) => ({
    season,
    protectedBaseCompensation: 15_000_000,
    buyoutReduction: 0,
    playerPayment: 15_000_000,
    teamSalary: 15_000_000,
    setOffReduction: null,
    isTeamSalaryStretched: false,
  });
  const event = (
    eventId: string,
    eventVersion: number,
    eventKind:
      | 'waiver-request'
      | 'waiver-expiry'
      | 'contract-termination'
      | 'set-off-authority',
    effectiveAt: string,
    predecessorEventId: string | null
  ) => ({
    eventId,
    eventVersion,
    eventKind,
    effectiveAt,
    recordedAt: effectiveAt,
    predecessorEventId,
    authoringIdentity: 'user-bze-284',
    canonLeafIds: ['CBA2-R05.2'],
  });
  const received = '2026-06-01T12:00:00-04:00';
  const expires = '2026-06-03T12:00:00-04:00';
  return GovernedWaiverLifecycleZ.parse({
    lifecycleVersion: 1,
    lifecycleId: 'waiver-lifecycle-bze-286',
    worldId: WORLD_ID,
    teamId: 'BOS',
    playerId: PLAYER_ID,
    playerName: 'Governed Signing Player',
    contractId: 'prior-contract-bze-286',
    path: 'standard',
    leagueReceivedAt: received,
    expiresAt: expires,
    terminationAt: expires,
    requestIrrevocable: true,
    outcome: 'ordinary-unclaimed',
    events: [
      event('waiver-request', 1, 'waiver-request', received, null),
      event('waiver-expiry', 2, 'waiver-expiry', expires, 'waiver-request'),
      event(
        'contract-termination',
        3,
        'contract-termination',
        expires,
        'waiver-expiry'
      ),
      event(
        'set-off-authority',
        4,
        'set-off-authority',
        expires,
        'contract-termination'
      ),
    ],
    originalContractSeasons: ['2026-27', '2027-28'],
    protectedBaseCompensation: 30_000_000,
    buyoutReduction: 0,
    buyoutAgreementAt: null,
    playerSignatureRecorded: false,
    teamSignatureRecorded: false,
    stretchElectionAt: null,
    stretchBranch: null,
    stretchYears: null,
    salaryCapAtElection: null,
    formerPlayerCeilingAtElection: null,
    allocationsBeforeStretch: [row('2026-27'), row('2027-28')],
    allocations: [row('2026-27'), row('2027-28')],
    paymentAllocations: [row('2026-27'), row('2027-28')],
    setOffStatus: 'needs-authenticated-earnings',
    setOffFormula: '50% of new Base Compensation above the applicable minimum',
    setOffApplication: null,
    originalContractEndsAt: '2028-06-30T23:59:59-04:00',
    reacquisitionRestrictedUntil: null,
    contractAuthority: {
      ledgerId: 'prior-ledger-bze-286',
      ledgerVersion: 1,
      stateDigest: 'fnv1a64:0123456789abcdef',
    },
    canonLeafIds: ['CBA2-R05.2', 'CBA2-R05.7'],
  });
}

describe('governed ordinary signing authority', () => {
  it('uses verified service, full later years and the correct charge on a December offer', () => {
    const target = governedTeam();
    const date = '2026-12-22';
    const bio = { yearsOfService: 7, experience: 0 };
    const check = (service: object, salary: number, capHit = salary, next?: number) => {
      const who = player({ bio: service });
      const years = next ? 2 : 1;
      const offer = contract({
        years, contractYears: years, totalValue: salary + (next ?? 0),
        salariesByYear: [
          { season: '2026-27', salary, capHit },
          ...(next ? [{ season: '2027-28', salary: next, capHit: next }] : []),
        ],
      });
      const common = { team: target, player: who, contract: offer };
      const validation = validateSigning({
        ...common, year: 2027, asOfDate: date, signedUsing: 'Full MLE',
      });
      const decision = resolveGovernedSigningAuthority({
        ...common, salaryCapYear: 2027, worldDate: date, mechanism: 'FULL_MLE',
      });
      return {
        issues: validation.violations.filter((v) => v.rule === 'min_salary_violation').map((v) => v.message),
        authority: decision.status === 'complete' ? [] : decision.reasons,
      };
    };
    for (const messages of Object.values(check({}, 1_000_000))) {
      expect(messages.join(' ')).toMatch(/years of service/);
    }
    for (const messages of Object.values(check(bio, 1_000_000))) {
      expect(messages.join(' ')).toContain('$2,096,496');
    }
    for (const messages of Object.values(check(bio, 2_096_496, 2_096_496, 2_201_320))) {
      expect(messages.join(' ')).toContain('$3,681,991');
    }
    for (const charge of [2_096_496, 6_000_000]) {
      for (const messages of Object.values(check(bio, 3_000_000, charge))) {
        expect(messages.join(' ')).toMatch(/cap hit/);
      }
    }
    expect(check({ yearsOfService: 0 }, 1_000_000)).toEqual({ issues: [], authority: [] });
    expect(check(bio, 3_600_000, 3_600_000, 3_681_991)).toEqual({ issues: [], authority: [] });
  });

  it('keeps rest-of-season citations out of Two-Way history', () => {
    const result = resolveGovernedSigningAuthority({
      team: governedTeam(), player: player({ bio: {} }),
      contract: contract({
        contractType: 'two-way', years: 1, contractYears: 1, totalValue: 500_000,
        signedUsing: 'None', salariesByYear: [{ season: '2026-27', salary: 500_000, capHit: 0 }],
      }),
      mechanism: 'CAP_SPACE_OR_RIGHTS', worldDate: '2026-12-22', salaryCapYear: 2027,
    });
    expect(result.status).toBe('complete');
    if (result.status === 'complete') {
      expect(result.authority.canonLeafIds).not.toContain('CBA2-C19.14');
    }
  });

  it.each([
    ['2026-07-02', 'FULL_MLE', team(), /closed during the July Moratorium/],
    ['2027-01-15', 'FULL_MLE', team({ exceptions: {} }), /no balance recorded/],
    ['2027-04-12', 'FULL_MLE', team(), /supported through 2027-04-11/],
    [WORLD_DATE, 'DPE', team(), /unsupported for ordinary signings/],
  ] as const)('explains signing readiness at %s for %s', (worldDate, mechanism, teamState, message) => {
    const result = resolveGovernedSigningAuthority({
      team: teamState,
      contract: contract(),
      mechanism,
      worldDate,
      salaryCapYear: 2027,
    });
    expect(result.status).toBe('needs-input');
    expect('reasons' in result && result.reasons[0]).toMatch(message);
  });

  it('uses exact official season inputs and charges only first-year salary to an exception', () => {
    const resolved = resolveGovernedSigningAuthority({
      team: team(),
      contract: contract(),
      mechanism: 'FULL_MLE',
      worldDate: WORLD_DATE,
      salaryCapYear: 2027,
    });
    expect(resolved.status).toBe('complete');
    if (resolved.status !== 'complete') return;
    expect(resolved.authority.exceptionCharge).toBe(10_000_000);
    expect(resolved.authority.worldDate).toBe(WORLD_DATE);
    expect(resolved.authority.seasonInputManifest).toMatchObject({
      manifestVersion: 2,
      salaryCapYear: 2027,
      requiredAuthority: 'official',
    });
    expect(resolved.authority.canonLeafIds).toContain('CBA2-C13.35');
    expect(resolved.authority.canonLeafIds).not.toContain('CBA2-C23.6');
  });

  it.each([
    ['2026-10-02', 1_357_763],
    ['2026-10-20', 1_357_763],
    // CBA2-C13.23: 149 inclusive days remaining out of 174.
    ['2026-11-14', 1_162_682],
  ])('validates and computes the ordinary Minimum for %s', (asOfDate, amount) => {
    const targetTeam = governedTeam();
    const targetPlayer = player({ age: 22, bio: { yearsExperience: 0 } });
    const prepareContract = (salary: number) =>
      contract({
        totalValue: salary,
        years: 1,
        contractYears: 1,
        signedUsing: 'Minimum',
        salariesByYear: [{ season: '2026-27', salary, capHit: salary }],
      });
    const validate = (salary: number) =>
      validateSigning({
        team: targetTeam,
        player: targetPlayer,
        contract: prepareContract(salary),
        signedUsing: 'Minimum',
        year: 2027,
        asOfDate,
      });
    expect(validate(amount).violations).toEqual([]);
    expect(validate(amount - 1).violations).toEqual(
      expect.arrayContaining([expect.objectContaining({ rule: 'min_salary_violation' })])
    );
    expect(validate(amount + 1).violations).toEqual(
      expect.arrayContaining([expect.objectContaining({ rule: 'first_year_max_invalid' })])
    );
    const result = computeSigning({
      targetTeam,
      targetPlayer,
      signingContract: prepareContract(amount),
      signedUsing: 'Minimum',
      asOfDate,
      recordedAt: '2026-11-15T12:00:00-05:00',
    });
    expect(result.success, String(result.error)).toBe(true);
    expect(
      result.teamUpdates?.[0]?.team.players?.find((entry) => entry.playerId === PLAYER_ID)
        ?.contract?.salariesByYear?.[0]
    ).toMatchObject({ salary: amount, capHit: amount });
  });

  it('preserves the exception through the deadline and applies the retained basis afterward', () => {
    // CBA2-C13.5 protects January use. On February 12, CBA2-C13.3
    // applies 33 days of reduction: $8m - ($8m × 33 / 174).
    const asOfDate = '2027-01-11';
    const targetTeam = governedTeam({
      exceptions: {
        mle: { enabled: true, totalAmount: 8_000_000, usedAmount: 0, remainingAmount: 8_000_000 },
      },
    });
    const makeOffer = (salary: number) => contract({
      totalValue: salary,
      years: 1,
      contractYears: 1,
      signedUsing: 'Full MLE',
      salariesByYear: [{ season: '2026-27', salary, capHit: salary }],
    });
    for (const protectedDate of [asOfDate, '2027-02-11T15:00:00-05:00']) {
      expect(resolveGovernedSigningAuthority({
        team: targetTeam,
        contract: makeOffer(8_000_000),
        mechanism: 'FULL_MLE',
        worldDate: protectedDate,
        salaryCapYear: 2027,
      }).status).toBe('complete');
    }
    expect(resolveGovernedSigningAuthority({
      team: targetTeam,
      contract: makeOffer(8_000_000),
      mechanism: 'FULL_MLE',
      worldDate: '2027-02-11T15:00:01-05:00',
      salaryCapYear: 2027,
    }).status).toBe('blocked');
    const tooLarge = resolveGovernedSigningAuthority({
      team: targetTeam,
      contract: makeOffer(6_482_759),
      mechanism: 'FULL_MLE',
      worldDate: '2027-02-12',
      salaryCapYear: 2027,
    });
    expect(tooLarge).toMatchObject({
      status: 'blocked',
      reasons: expect.arrayContaining([expect.stringContaining('$6,482,758')]),
    });
    const first = computeSigning({
      targetTeam,
      signingContract: makeOffer(5_000_000),
      asOfDate,
      recordedAt: '2027-01-11T16:00:00-05:00',
    });
    expect(first.success, String(first.error)).toBe(true);
    const after = first.teamUpdates?.[0]?.team;
    expect(after?.exceptions?.mle).toMatchObject({
      usedAmount: 5_000_000,
      remainingAmount: 3_000_000,
      january10Proration: { salaryCapYear: 2027, unusedAmount: 8_000_000 },
    });
    if (!after) throw new Error('Expected the saved team result.');
    const dashboard = buildGeneralMutationDashboardReloadTeamSnapshot(after);
    expect(dashboard?.exceptions?.mle?.january10Proration).toEqual({
      salaryCapYear: 2027,
      unusedAmount: 8_000_000,
    });
    // The $8m opening basis still controls the reduction after the $5m use.
    const next = resolveGovernedSigningAuthority({
      team: { ...after, exceptions: dashboard?.exceptions },
      contract: makeOffer(1_482_759),
      mechanism: 'FULL_MLE',
      worldDate: '2027-02-12',
      salaryCapYear: 2027,
    });
    expect(next).toMatchObject({
      status: 'blocked',
      reasons: expect.arrayContaining([expect.stringContaining('$1,482,758')]),
    });
  });

  it('rejects a missing or conflicting compensation route', () => {
    const missing = resolveGovernedSigningAuthority({
      team: team(),
      contract: contract(),
      mechanism: 'UNKNOWN',
      worldDate: WORLD_DATE,
      salaryCapYear: 2027,
    });
    expect(missing.status).toBe('needs-input');
    if (missing.status === 'needs-input') {
      expect(missing.reasons.join(' ')).toMatch(/unsupported for ordinary signings/i);
    }

    const conflicting = computeSigning({
      signingContract: contract({ exceptionType: 'Minimum' }),
      signedUsing: 'Full MLE',
    });
    expect(conflicting.success).toBe(false);
    expect(conflicting.error).toMatch(/route conflicts/i);
    expect(conflicting.teamUpdates || []).toEqual([]);
  });

  it.each([
    ['missing date', null, contract(), 2027, /exact saved-world date/i],
    ['wrong year', '2025-07-08', contract(), 2027, /do not agree/i],
    [
      'wrong salary row year',
      WORLD_DATE,
      contract({
        salariesByYear: [
          { season: '2025-26', salary: 10_000_000, capHit: 10_000_000 },
          { season: '2027-28', salary: 11_000_000, capHit: 11_000_000 },
        ],
      }),
      2027,
      /wrong Contract Season/i,
    ],
    [
      'malformed money',
      WORLD_DATE,
      contract({
        salariesByYear: [
          { season: '2026-27', salary: 10_000_000.5, capHit: 10_000_000 },
          { season: '2027-28', salary: 11_000_000, capHit: 11_000_000 },
        ],
      }),
      2027,
      /whole-dollar/i,
    ],
    [
      'conflicting length',
      WORLD_DATE,
      contract({ contractYears: 3 }),
      2027,
      /length.*rows/i,
    ],
    [
      'conflicting total',
      WORLD_DATE,
      contract({ totalValue: 22_000_000 }),
      2027,
      /total value conflicts/i,
    ],
    ['moratorium', '2026-07-01', contract(), 2027, /closed during the July Moratorium/i],
    [
      'unsupported governed year',
      '2027-07-08',
      contract({
        salariesByYear: [
          { season: '2027-28', salary: 10_000_000, capHit: 10_000_000 },
          { season: '2028-29', salary: 11_000_000, capHit: 11_000_000 },
        ],
      }),
      2028,
      /not a supported season/i,
    ],
  ] as const)(
    'fails closed for %s',
    (_label, worldDate, signingContract, salaryCapYear, expected) => {
      const resolved = resolveGovernedSigningAuthority({
        team: team(),
        contract: signingContract,
        mechanism: 'FULL_MLE',
        worldDate,
        salaryCapYear,
      });
      expect(resolved.status).toBe('needs-input');
      if (resolved.status !== 'needs-input') return;
      expect(resolved.reasons.join(' ')).toMatch(expected);
    }
  );

  it('requires the January balance when prior exception spending has no date', () => {
    const targetTeam = team({
      exceptions: {
        mle: { enabled: true, totalAmount: 14_000_000, usedAmount: 500_000, remainingAmount: 13_500_000 },
      },
    });
    const resolved = resolveGovernedSigningAuthority({
      team: targetTeam,
      contract: contract(),
      mechanism: 'FULL_MLE',
      worldDate: '2027-02-12',
      salaryCapYear: 2027,
    });
    expect(resolved).toMatchObject({
      status: 'needs-input',
      reasons: expect.arrayContaining([expect.stringContaining('January 10 exception balance')]),
    });
  });

  it('fails before writes when the canonical exception would be overused', () => {
    const result = computeSigning({
      targetTeam: team({
        exceptions: {
          mle: {
            enabled: true,
            available: true,
            amount: 14_104_000,
            maxAmount: 14_104_000,
            totalAmount: 14_104_000,
            usedAmount: 5_000_000,
            remainingAmount: 9_104_000,
          },
        },
      }),
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/exceeds remaining MLE/i);
    expect(result.teamUpdates || []).toEqual([]);
    expect(result.playerUpdates || []).toEqual([]);
  });

  it('permits the Canon three-Season Room MLE term and enforces Room/BAE same-year exclusivity', () => {
    const roomContract = contract({
      years: 3,
      contractYears: 3,
      totalValue: 18_915_000,
      signedUsing: 'Room MLE',
      salariesByYear: [
        { season: '2026-27', salary: 6_000_000, capHit: 6_000_000 },
        { season: '2027-28', salary: 6_300_000, capHit: 6_300_000 },
        { season: '2028-29', salary: 6_615_000, capHit: 6_615_000 },
      ],
    });
    const eligible = validateSigning({
      team: governedTeam(),
      player: player(),
      contract: roomContract,
      signedUsing: 'Room MLE',
      year: 2027,
      asOfDate: '2026-07-08T00:00:00Z',
    });
    expect(
      eligible.violations.filter((issue) =>
        ['contract_years_invalid', 'exception_blocked'].includes(issue.rule)
      )
    ).toEqual([]);

    const teamWithPriorBaeUse = governedTeam();
    const priorBaeUse = validateSigning({
      team: {
        ...teamWithPriorBaeUse,
        exceptions: {
          ...teamWithPriorBaeUse.exceptions,
          bae: {
            ...teamWithPriorBaeUse.exceptions?.bae,
            usedAmount: 1,
            remainingAmount: 5_000_000,
          },
        },
      },
      player: player(),
      contract: roomContract,
      signedUsing: 'Room MLE',
      year: 2027,
      asOfDate: '2026-07-08T00:00:00Z',
    });
    expect(priorBaeUse.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rule: 'exception_blocked' }),
      ])
    );
  });

  it('warns instead of inventing an exact minimum charge when veteran service time is unverified', () => {
    const result = validateSigning({
      team: governedTeam(),
      player: player({ bio: { age: 30 } }),
      contract: contract({
        years: 1,
        contractYears: 1,
        totalValue: 5_000_000,
        signedUsing: 'Minimum',
        salariesByYear: [
          {
            season: '2026-27',
            salary: 5_000_000,
            capHit: 5_000_000,
            guaranteed: true,
          },
        ],
      }),
      signedUsing: 'Minimum',
      year: 2027,
      asOfDate: '2026-07-08T00:00:00Z',
    });

    expect(result.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          rule: 'minimum_reimbursement_yos_unverified',
        }),
      ])
    );
    expect(
      result.violations.filter(
        (issue) => issue.rule === 'first_year_max_invalid'
      )
    ).toEqual([]);
  });
});

describe('governed signing result and immutable history', () => {
  it('returns an explicit needs-input result and writes nothing when the saved-world date is missing', async () => {
    const targetTeam = team();
    const targetPlayer = player();
    seedWorldMetadata(WORLD_ID, {
      worldId: WORLD_ID,
      userId: 'user-bze-286',
      worldName: 'BZE-286 missing-date world',
      season: '2026-27',
      asOfDate: null,
      parentWorldId: null,
    });
    seedTeamSnapshot(WORLD_ID, TEAM_ID, targetTeam as MockTeam, {
      padRoster: false,
    });
    seedMockData(
      `architect_worlds/${WORLD_ID}/teams/${TEAM_ID}/players/${PLAYER_ID}`,
      targetPlayer
    );
    seedMockData(`architect_basePlayers/${PLAYER_ID}`, targetPlayer);
    const before = new Map(getAllMockData());
    const result = await applyWorldMutation({
      userId: 'user-bze-286',
      worldId: WORLD_ID,
      seasonId: '2026-27',
      mutationType: 'signFreeAgent',
      payload: {
        teamCode: TEAM_ID,
        playerId: PLAYER_ID,
        contract: contract(),
        signedUsing: 'Full MLE',
      },
      timestamp: Date.parse(RECORDED_AT),
      operationId: OPERATION_ID,
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/exact saved-world date/i);
    expect(getAllMockData()).toEqual(before);
  });

  it('does not borrow a salary book when governed inputs are incomplete', async () => {
    const targetTeam = team();
    const targetPlayer = player();
    seedWorldMetadata(WORLD_ID, {
      worldId: WORLD_ID,
      userId: 'user-bze-286',
      worldName: 'BZE-286 incomplete-books world',
      season: '2026-27',
      asOfDate: WORLD_DATE,
      parentWorldId: null,
    });
    seedTeamSnapshot(WORLD_ID, TEAM_ID, targetTeam as MockTeam, {
      padRoster: false,
    });
    seedMockData(`architect_basePlayers/${PLAYER_ID}`, targetPlayer);
    seedMockData(
      `architect_worlds/${WORLD_ID}/teams/${TEAM_ID}/players/${PLAYER_ID}`,
      targetPlayer
    );
    const before = new Map(getAllMockData());
    const result = await applyWorldMutation({
      userId: 'user-bze-286',
      worldId: WORLD_ID,
      seasonId: '2026-27',
      mutationType: 'signFreeAgent',
      payload: {
        teamCode: TEAM_ID,
        playerId: PLAYER_ID,
        contract: contract(),
        signedUsing: 'Full MLE',
      },
      timestamp: Date.parse(RECORDED_AT),
      operationId: `${OPERATION_ID}:missing-books`,
    });
    expect(result.success).toBe(false);
    expect(
      `${result.error || ''} ${JSON.stringify(result.violations || [])}`
    ).toMatch(/salary book|governed input|needs input/i);
    expect(getAllMockData()).toEqual(before);
  });

  it('returns Needs input and writes nothing when the saved-world date precedes the Tax Salary baseline', async () => {
    const targetTeam = governedTeam({
      salaryBookInputs: governedSalaryBookInputs({
        taxBaselineEffectiveFrom: '2026-07-09T00:00:00Z',
      }),
    });
    const targetPlayer = player({ bio: { yearsExperience: 0 } });
    const zeroYosMinimum =
      getCapRulesForYear(2027).salaries.getMinimumForYOS(0);
    seedWorldMetadata(WORLD_ID, {
      worldId: WORLD_ID,
      userId: 'user-bze-286',
      worldName: 'BZE-286 pre-Tax-baseline world',
      season: '2026-27',
      asOfDate: WORLD_DATE,
      parentWorldId: null,
    });
    seedTeamSnapshot(WORLD_ID, TEAM_ID, targetTeam as MockTeam, {
      padRoster: false,
    });
    seedMockData(`architect_basePlayers/${PLAYER_ID}`, targetPlayer);
    seedMockData(
      `architect_worlds/${WORLD_ID}/teams/${TEAM_ID}/players/${PLAYER_ID}`,
      targetPlayer
    );
    const before = new Map(getAllMockData());
    const result = await applyWorldMutation({
      userId: 'user-bze-286',
      worldId: WORLD_ID,
      seasonId: '2026-27',
      mutationType: 'signFreeAgent',
      payload: {
        teamCode: TEAM_ID,
        playerId: PLAYER_ID,
        contract: contract({
          years: 1,
          contractYears: 1,
          totalValue: zeroYosMinimum,
          signedUsing: 'Minimum',
          salariesByYear: [
            {
              season: '2026-27',
              salary: zeroYosMinimum,
              capHit: zeroYosMinimum,
              guaranteed: true,
            },
          ],
        }),
        signedUsing: 'Minimum',
      },
      timestamp: Date.parse(RECORDED_AT),
      operationId: `${OPERATION_ID}:pre-tax-baseline`,
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Tax Salary needs input.*baseline/i);
    expect(getAllMockData()).toEqual(before);
  });

  it('signs in the current season without inventing the future C08.1 Tax baseline', () => {
    const books = governedSalaryBookInputs();
    books.taxSalary = {
      status: 'needs-input',
      missingInputs: ['salaryBookInputs.taxSalary.baseline'],
      reason:
        'Final 2026-27 Tax Salary has no observed last-game baseline yet.',
    };
    const targetTeam = governedTeam({ salaryBookInputs: books });
    const signingContract = contract({
      totalValue: 20_500_000,
      salariesByYear: [
        {
          season: '2026-27',
          salary: 10_000_000,
          capHit: 10_000_000,
          guaranteed: true,
        },
        {
          season: '2027-28',
          salary: 10_500_000,
          capHit: 10_500_000,
          guaranteed: true,
        },
      ],
    });
    const validation = validateSigning({
      team: targetTeam,
      player: player(),
      contract: signingContract,
      signedUsing: 'Full MLE',
      year: 2027,
      asOfDate: '2026-11-14',
    });
    expect(validation.violations).toEqual([]);
    const result = computeSigning({
      targetTeam,
      signingContract,
      asOfDate: '2026-11-14',
      recordedAt: '2026-11-15T12:00:00-05:00',
    });
    expect(result.success, String(result.error)).toBe(true);
    const after = result.teamUpdates?.[0]?.team;
    // Fourteen declared $1m contracts + $10m signing; retained $1m apron adjustment.
    expect(after?.totals).toMatchObject({
      teamSalary: 24_000_000,
      apronTeamSalary: 25_000_000,
      taxSalary: null,
    });
    expect(after?.salaryBookInputs?.taxSalary).toEqual(books.taxSalary);
    expect(
      after?.players?.find((p) => p.playerId === PLAYER_ID)?.contract
        ?.totalValue
    ).toBe(20_500_000);
    for (const asOfDate of ['2027-04-12', null]) {
      const invalid = validateSigning({
        team: targetTeam,
        player: player(),
        contract: signingContract,
        signedUsing: 'Full MLE',
        year: 2027,
        asOfDate: asOfDate ?? undefined,
      });
      expect(
        invalid.violations.some((v) => v.rule === 'salary_book_needs_input')
      ).toBe(true);
    }
    const otherMissingTaxInput = structuredClone(targetTeam);
    otherMissingTaxInput.salaryBookInputs!.taxSalary = {
      status: 'needs-input',
      missingInputs: ['salaryBookInputs.taxSalary.incentives'],
      reason: 'A different unresolved input is not a pending baseline.',
    };
    expect(
      validateSigning({
        team: otherMissingTaxInput,
        player: player(),
        contract: signingContract,
        signedUsing: 'Full MLE',
        year: 2027,
        asOfDate: '2026-11-14',
      }).violations.some((v) => v.rule === 'salary_book_needs_input')
    ).toBe(true);
    const overApron = structuredClone(targetTeam);
    if (overApron.salaryBookInputs!.apronAdjustments.status === 'ready')
      overApron.salaryBookInputs!.apronAdjustments.lineItems[0].amount = 210_000_000;
    expect(
      validateSigning({
        team: overApron,
        player: player(),
        contract: signingContract,
        signedUsing: 'Full MLE',
        year: 2027,
        asOfDate: '2026-11-14',
      }).violations.some((v) => v.rule === 'hard_cap')
    ).toBe(true);
  });

  it('creates a root contract event, consumes first-year exception usage, and absolves the cap hold', () => {
    const targetTeam = team({
      capHolds: [
        {
          playerId: PLAYER_ID,
          playerName: 'Governed Signing Player',
          amount: 12_000_000,
          type: 'FA Cap Hold',
          season: '2026-27',
          active: true,
        },
      ],
    });
    const result = computeSigning({ targetTeam });
    expect(result.success, String(result.error || '')).toBe(true);
    const updated = result.teamUpdates?.[0]?.team;
    expect(updated?.exceptions?.mle).toMatchObject({
      usedAmount: 10_000_000,
      remainingAmount: 4_104_000,
      lastUsedAt: '2026-07-08T00:00:00-04:00',
    });
    expect(updated?.capHolds).toEqual([]);
    expect(updated?.contractEventLedgers).toHaveLength(1);
    const ledger = updated?.contractEventLedgers?.[0];
    expect(ledger?.events).toHaveLength(1);
    expect(ledger?.events[0]).toMatchObject({
      eventKind: 'signing',
      executedAt: '2026-07-08T00:00:00-04:00',
      effectiveAt: '2026-07-08T00:00:00-04:00',
      recordedAt: RECORDED_AT,
      resultingState: {
        establishmentKind: 'signing',
        source: {
          sourceKind: 'saved-world-signing',
          worldAsOfDate: {
            precision: 'date',
            value: WORLD_DATE,
            rawValue: WORLD_DATE,
          },
        },
      },
    });
    expect(ledger?.events[0]?.resultingState.terms.sourceLimitations).toContain(
      'Salary-only Architect authoring does not establish a signing bonus under CBA2-C23.6.'
    );
  });

  it('reconciles the authenticated aggregate incomplete-roster charge after adding a standard player', () => {
    const players = governedRosterPlayers().slice(0, 3);
    const salaryBookInputs = governedSalaryBookInputs();
    salaryBookInputs.incompleteRosterCharge = {
      id: 'team-salary:incomplete-roster',
      ledger: 'team-salary',
      label: 'Eleven authenticated incomplete-roster charges',
      amount: 11 * 1_357_763,
      effectiveFrom: '2026-07-01T00:00:00Z',
      canonLeafIds: ['CBA2-A01.1'],
      source: {
        authority: 'external-determination',
        reference: 'fixture:2026-27-rookie-minimum',
      },
    };
    if (salaryBookInputs.apronAdjustments.status === 'ready') {
      salaryBookInputs.apronAdjustments.lineItems =
        salaryBookInputs.apronAdjustments.lineItems.map((lineItem) =>
          lineItem.canonLeafIds.includes('CBA2-C07.11')
            ? { ...lineItem, amount: -(11 * 1_357_763) }
            : lineItem
        );
    }
    const result = computeSigning({
      targetTeam: governedTeam({
        players,
        roster: players.map((entry) => String(entry.playerId)),
        salaryBookInputs,
      }),
      signingContract: contract({ exceptionType: 'None' }),
      signedUsing: null,
    });
    expect(result.success, String(result.error || '')).toBe(true);
    expect(
      result.teamUpdates?.[0]?.team.salaryBookInputs?.incompleteRosterCharge
        ?.amount
    ).toBe(10 * 1_357_763);
  });

  it('uses the two-YOS Team/Apron/Tax charge for an eligible veteran minimum while preserving actual compensation', () => {
    const rules = getCapRulesForYear(2027);
    expect(rules).toBeTruthy();
    if (!rules) return;
    const actualSalary = rules.salaries.getMinimumForYOS(8);
    const teamCharge = rules.salaries.getMinimumForYOS(2);
    const minimumContract = contract({
      years: 1,
      contractYears: 1,
      totalValue: actualSalary,
      signedUsing: 'Minimum',
      salariesByYear: [
        {
          season: '2026-27',
          salary: actualSalary,
          capHit: teamCharge,
          guaranteed: true,
        },
      ],
    });
    const veteran = player({ bio: { yearsExperience: 8 } });
    const validation = validateSigning({
      team: team(),
      player: veteran,
      contract: minimumContract,
      signedUsing: 'Minimum',
      year: 2027,
      asOfDate: '2026-07-08T12:00:00-04:00',
    });
    expect(
      validation.violations.filter((issue) =>
        ['min_salary_violation', 'first_year_max_invalid'].includes(issue.rule)
      )
    ).toEqual([]);
    const result = computeSigning({
      targetTeam: governedTeam(),
      targetPlayer: veteran,
      signingContract: minimumContract,
      signedUsing: 'Minimum',
    });
    expect(result.success, String(result.error || '')).toBe(true);
    expect(
      result.playerUpdates?.[0]?.player.contract?.salariesByYear?.[0]
    ).toMatchObject({
      salary: actualSalary,
      capHit: teamCharge,
    });
    expect(
      result.teamUpdates?.[0]?.team.totals,
      JSON.stringify(result.teamUpdates?.[0]?.team.totals?.salaryBooks)
    ).toMatchObject({
      teamSalary: expect.any(Number),
      apronTeamSalary: expect.any(Number),
      taxSalary: expect.any(Number),
    });
    expect(result.teamUpdates?.[0]?.team.totals?.taxSalary).toBe(
      100_000_000 + teamCharge
    );
    expect(
      result.teamUpdates?.[0]?.team.salaryBookInputs?.taxSalary.status ===
        'ready' &&
        result.teamUpdates[0].team.salaryBookInputs.taxSalary.lineItems.some(
          (lineItem) =>
            lineItem.canonLeafIds.includes('CBA2-C08.2') &&
            lineItem.amount === teamCharge
        )
    ).toBe(true);
    expect(
      result.teamUpdates?.[0]?.team.salaryBookInputs?.apronAdjustments
        .status === 'ready' &&
        result.teamUpdates[0].team.salaryBookInputs.apronAdjustments.lineItems.some(
          (lineItem) =>
            lineItem.id === `apron-team-salary:minimum-uplift:${OPERATION_ID}`
        )
    ).toBe(false);
    expect(
      result.teamUpdates?.[0]?.team.salaryBookInputs?.taxSalary.status ===
        'ready' &&
        result.teamUpdates[0].team.salaryBookInputs.taxSalary.lineItems.some(
          (lineItem) =>
            lineItem.id === `tax-salary:minimum-uplift:${OPERATION_ID}`
        )
    ).toBe(false);
  });

  it('adds separate exact C07.3 Apron and C08.7 Tax uplifts for a qualifying 2026-27 zero-YOS Minimum Contract', () => {
    const rules = getCapRulesForYear(2027);
    const zeroYosMinimum = rules.salaries.getMinimumForYOS(0);
    const twoYosMinimum = rules.salaries.getMinimumForYOS(2);
    expect(zeroYosMinimum).toBe(1_357_763);
    expect(twoYosMinimum).toBe(2_449_421);
    const uplift = twoYosMinimum - zeroYosMinimum;
    expect(uplift).toBe(1_091_658);
    const targetTeam = governedTeam();
    expect(
      targetTeam.salaryBookInputs?.taxSalary.status === 'ready' &&
        targetTeam.salaryBookInputs.taxSalary.lineItems.some(
          (lineItem) =>
            lineItem.canonLeafIds.includes('CBA2-C08.7') &&
            lineItem.amount === 0
        )
    ).toBe(true);
    const result = computeSigning({
      targetTeam,
      targetPlayer: player({ bio: { yearsExperience: 0 } }),
      signingContract: contract({
        years: 1,
        contractYears: 1,
        totalValue: zeroYosMinimum,
        signedUsing: 'Minimum',
        salariesByYear: [
          {
            season: '2026-27',
            salary: zeroYosMinimum,
            capHit: zeroYosMinimum,
            guaranteed: true,
          },
        ],
      }),
      signedUsing: 'Minimum',
    });
    expect(result.success, String(result.error || '')).toBe(true);
    const updatedTeam = result.teamUpdates?.[0]?.team;
    const apronInput = updatedTeam?.salaryBookInputs?.apronAdjustments;
    const taxInput = updatedTeam?.salaryBookInputs?.taxSalary;
    expect(apronInput?.status).toBe('ready');
    expect(taxInput?.status).toBe('ready');
    if (apronInput?.status !== 'ready' || taxInput?.status !== 'ready') return;

    // The row names its player so a later trade can move it with the Contract.
    expect(
      tradeMinimumUpliftFor(
        updatedTeam?.salaryBookInputs,
        String(result.playerUpdates?.[0]?.playerId),
        '2026-12-01'
      )
    ).toMatchObject({ status: 'ready', amount: uplift });
    expect(
      apronInput.lineItems.filter(
        (lineItem) =>
          lineItem.id === `apron-team-salary:minimum-uplift:${OPERATION_ID}` &&
          lineItem.canonLeafIds.includes('CBA2-C07.3') &&
          lineItem.amount === uplift
      )
    ).toHaveLength(1);
    expect(
      taxInput.lineItems.filter(
        (lineItem) =>
          lineItem.id === `tax-salary:minimum-uplift:${OPERATION_ID}` &&
          lineItem.canonLeafIds.includes('CBA2-C08.7') &&
          lineItem.amount === uplift
      )
    ).toHaveLength(1);
    expect(
      taxInput.lineItems.filter(
        (lineItem) =>
          lineItem.id === `tax-salary:signing:${OPERATION_ID}` &&
          lineItem.canonLeafIds.includes('CBA2-C08.2') &&
          lineItem.amount === zeroYosMinimum
      )
    ).toHaveLength(1);
    expect(updatedTeam?.totals).toMatchObject({
      teamSalary: 15_357_763,
      apronTeamSalary: 17_449_421,
      taxSalary: 102_449_421,
    });
    expect(
      new Set([
        updatedTeam?.totals?.teamSalary,
        updatedTeam?.totals?.apronTeamSalary,
        updatedTeam?.totals?.taxSalary,
      ]).size
    ).toBe(3);
  });

  it('adds the exact C07.3 and C08.7 uplift for a qualifying one-YOS Minimum Contract', () => {
    const rules = getCapRulesForYear(2027);
    const oneYosMinimum = rules.salaries.getMinimumForYOS(1);
    const uplift = rules.salaries.getMinimumForYOS(2) - oneYosMinimum;
    expect(oneYosMinimum).toBe(2_185_116);
    expect(uplift).toBe(264_305);
    const result = computeSigning({
      targetTeam: governedTeam(),
      targetPlayer: player({ bio: { yearsExperience: 1 } }),
      signingContract: contract({
        years: 1,
        contractYears: 1,
        totalValue: oneYosMinimum,
        signedUsing: 'Minimum',
        salariesByYear: [
          {
            season: '2026-27',
            salary: oneYosMinimum,
            capHit: oneYosMinimum,
            guaranteed: true,
          },
        ],
      }),
      signedUsing: 'Minimum',
    });
    expect(result.success, String(result.error || '')).toBe(true);
    const inputs = result.teamUpdates?.[0]?.team.salaryBookInputs;
    expect(
      inputs?.apronAdjustments.status === 'ready' &&
        inputs.apronAdjustments.lineItems.some(
          (lineItem) =>
            lineItem.id ===
              `apron-team-salary:minimum-uplift:${OPERATION_ID}` &&
            lineItem.amount === uplift
        )
    ).toBe(true);
    expect(
      inputs?.taxSalary.status === 'ready' &&
        inputs.taxSalary.lineItems.some(
          (lineItem) =>
            lineItem.id === `tax-salary:minimum-uplift:${OPERATION_ID}` &&
            lineItem.amount === uplift
        )
    ).toBe(true);
  });

  it.each([0, 1])(
    'does not add C07.3 or C08.7 uplifts for an otherwise qualifying %i-YOS two-Season Minimum Contract',
    (yearsOfService) => {
      const minimum =
        getCapRulesForYear(2027).salaries.getMinimumForYOS(yearsOfService);
      const signingContract = contract({
        years: 2,
        contractYears: 2,
        totalValue: minimum * 2,
        signedUsing: 'Minimum',
        salariesByYear: [
          {
            season: '2026-27',
            salary: minimum,
            capHit: minimum,
            guaranteed: true,
          },
          {
            season: '2027-28',
            salary: minimum,
            capHit: minimum,
            guaranteed: true,
          },
        ],
      });
      const result = computeSigning({
        targetTeam: governedTeam(),
        targetPlayer: player({ bio: { yearsExperience: yearsOfService } }),
        signingContract,
        signedUsing: 'Minimum',
      });
      expect(result.success, String(result.error || '')).toBe(true);
      const updatedTeam = result.teamUpdates?.[0]?.team;
      const apronInput = updatedTeam?.salaryBookInputs?.apronAdjustments;
      const taxInput = updatedTeam?.salaryBookInputs?.taxSalary;
      expect(
        apronInput?.status === 'ready' &&
          apronInput.lineItems.some((lineItem) =>
            lineItem.id.includes(`minimum-uplift:${OPERATION_ID}`)
          )
      ).toBe(false);
      expect(
        taxInput?.status === 'ready' &&
          taxInput.lineItems.some((lineItem) =>
            lineItem.id.includes(`minimum-uplift:${OPERATION_ID}`)
          )
      ).toBe(false);
      expect(updatedTeam?.totals?.teamSalary).toBe(14_000_000 + minimum);
    }
  );

  it.each([0, 1])(
    'fails closed when a %i-YOS two-Season Minimum Contract carries stale one-year metadata',
    (yearsOfService) => {
      const minimum =
        getCapRulesForYear(2027).salaries.getMinimumForYOS(yearsOfService);
      const result = computeSigning({
        targetTeam: governedTeam(),
        targetPlayer: player({ bio: { yearsExperience: yearsOfService } }),
        signingContract: contract({
          years: 1,
          contractYears: 1,
          totalValue: minimum * 2,
          signedUsing: 'Minimum',
          salariesByYear: [
            {
              season: '2026-27',
              salary: minimum,
              capHit: minimum,
              guaranteed: true,
            },
            {
              season: '2027-28',
              salary: minimum,
              capHit: minimum,
              guaranteed: true,
            },
          ],
        }),
        signedUsing: 'Minimum',
      });
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/Contract length.*salary rows.*agree/i);
      expect(result.teamUpdates || []).toEqual([]);
      expect(result.playerUpdates || []).toEqual([]);
    }
  );

  it('fails closed before the authenticated Tax Salary baseline without an Apron-only result', () => {
    const targetTeam = governedTeam({
      salaryBookInputs: governedSalaryBookInputs({
        taxBaselineEffectiveFrom: '2026-07-09T00:00:00Z',
      }),
    });
    const beforeTeam = structuredClone(targetTeam);
    const zeroYosMinimum =
      getCapRulesForYear(2027).salaries.getMinimumForYOS(0);
    const result = computeSigning({
      targetTeam,
      targetPlayer: player({ bio: { yearsExperience: 0 } }),
      signingContract: contract({
        years: 1,
        contractYears: 1,
        totalValue: zeroYosMinimum,
        signedUsing: 'Minimum',
        salariesByYear: [
          {
            season: '2026-27',
            salary: zeroYosMinimum,
            capHit: zeroYosMinimum,
            guaranteed: true,
          },
        ],
      }),
      signedUsing: 'Minimum',
    });
    expect(result).toMatchObject({
      success: false,
      error: expect.stringMatching(/Tax Salary needs input.*baseline/i),
    });
    expect(result.teamUpdates || []).toEqual([]);
    expect(result.playerUpdates || []).toEqual([]);
    expect(targetTeam).toEqual(beforeTeam);
    expect(JSON.stringify(targetTeam.salaryBookInputs)).not.toContain(
      `minimum-uplift:${OPERATION_ID}`
    );
  });

  it('permits a signing at the exact authenticated Tax Salary baseline boundary', () => {
    const targetTeam = governedTeam({
      salaryBookInputs: governedSalaryBookInputs({
        taxBaselineEffectiveFrom: '2026-07-08T00:00:00Z',
      }),
    });
    const result = computeSigning({ targetTeam });
    expect(result.success, String(result.error || '')).toBe(true);
    const taxInput = result.teamUpdates?.[0]?.team.salaryBookInputs?.taxSalary;
    expect(taxInput?.status).toBe('ready');
    if (taxInput?.status !== 'ready') return;
    expect(
      taxInput.lineItems.filter(
        (lineItem) =>
          lineItem.id === `tax-salary:signing:${OPERATION_ID}` &&
          lineItem.canonLeafIds.includes('CBA2-C08.2')
      )
    ).toHaveLength(1);
  });

  it('does not add C07.3 or C08.7 operation lines for a non-Minimum Contract shape', () => {
    const zeroYosMinimum =
      getCapRulesForYear(2027).salaries.getMinimumForYOS(0);
    const result = computeSigning({
      targetTeam: governedTeam(),
      targetPlayer: player({ bio: { yearsExperience: 0 } }),
      signingContract: contract({
        years: 1,
        contractYears: 1,
        totalValue: zeroYosMinimum,
        signedUsing: null,
        exceptionType: 'None',
        salariesByYear: [
          {
            season: '2026-27',
            salary: zeroYosMinimum,
            capHit: zeroYosMinimum,
            guaranteed: true,
          },
        ],
      }),
      signedUsing: null,
    });
    expect(result.success, String(result.error || '')).toBe(true);
    const inputs = result.teamUpdates?.[0]?.team.salaryBookInputs;
    expect(
      inputs?.apronAdjustments.status === 'ready' &&
        inputs.apronAdjustments.lineItems.some((lineItem) =>
          lineItem.id.includes(`minimum-uplift:${OPERATION_ID}`)
        )
    ).toBe(false);
    expect(
      inputs?.taxSalary.status === 'ready' &&
        inputs.taxSalary.lineItems.some((lineItem) =>
          lineItem.id.includes(`minimum-uplift:${OPERATION_ID}`)
        )
    ).toBe(false);
  });

  it('fails closed when a Minimum signing lacks exact years of service', () => {
    const rules = getCapRulesForYear(2027);
    const rookieMinimum = rules.salaries.getMinimumForYOS(0);
    const result = computeSigning({
      targetTeam: governedTeam(),
      targetPlayer: player({ bio: {} }),
      signingContract: contract({
        years: 1,
        contractYears: 1,
        totalValue: rookieMinimum,
        signedUsing: 'Vet Minimum',
        exceptionType: 'Vet Minimum',
        salariesByYear: [
          {
            season: '2026-27',
            salary: rookieMinimum,
            capHit: rookieMinimum,
            guaranteed: true,
          },
        ],
      }),
      signedUsing: 'Vet Minimum',
    });
    expect(result).toMatchObject({
      success: false,
      error: expect.stringMatching(/exact nonnegative years of service/i),
    });
  });

  it('fails closed instead of truncating fractional years of service', () => {
    const rules = getCapRulesForYear(2027);
    const rookieMinimum = rules.salaries.getMinimumForYOS(0);
    const result = computeSigning({
      targetTeam: governedTeam(),
      targetPlayer: player({ bio: { yearsExperience: 0.5 } }),
      signingContract: contract({
        years: 1,
        contractYears: 1,
        totalValue: rookieMinimum,
        signedUsing: 'Minimum',
        salariesByYear: [
          {
            season: '2026-27',
            salary: rookieMinimum,
            capHit: rookieMinimum,
            guaranteed: true,
          },
        ],
      }),
      signedUsing: 'Minimum',
    });

    expect(result).toMatchObject({
      success: false,
      error: expect.stringMatching(/exact nonnegative years of service/i),
    });
  });

  it('records malformed optional Contract dates as unknown rather than instants', () => {
    const result = computeSigning({
      signingContract: contract({
        salariesByYear: [
          {
            season: '2026-27',
            salary: 10_000_000,
            capHit: 10_000_000,
            guaranteed: true,
            optionDecisionDate: 'not-an-instant',
          },
          {
            season: '2027-28',
            salary: 11_000_000,
            capHit: 11_000_000,
            guaranteed: true,
          },
        ],
      }),
    });
    expect(result.success, String(result.error || '')).toBe(true);
    expect(
      result.teamUpdates?.[0]?.team.contractEventLedgers?.[0]?.events[0]
        ?.resultingState.terms.salaries[0]?.optionDecisionDate
    ).toEqual({ precision: 'unknown', value: null, rawValue: null });
  });

  it('persists the team, player, world event, and contract ledger atomically with reload parity', async () => {
    const targetTeam = team();
    const targetPlayer = player();
    seedWorldMetadata(WORLD_ID, {
      worldId: WORLD_ID,
      userId: 'user-bze-286',
      worldName: 'BZE-286 signing world',
      season: '2026-27',
      asOfDate: WORLD_DATE,
      parentWorldId: null,
    });
    seedTeamSnapshot(WORLD_ID, TEAM_ID, targetTeam as MockTeam, {
      padRoster: false,
    });
    seedMockData(
      `architect_worlds/${WORLD_ID}/teams/${TEAM_ID}/players/${PLAYER_ID}`,
      targetPlayer
    );
    const computed = computeSigning({ targetTeam, targetPlayer });
    expect(computed.success, String(computed.error || '')).toBe(true);
    const persisted = await persistWorldMutation({
      worldId: WORLD_ID,
      seasonId: '2026-27',
      mutationType: 'signFreeAgent',
      computeResult: computed,
      committedTeamUpdates: computed.teamUpdates || [],
      timestamp: Date.parse(RECORDED_AT),
    });
    expect(persisted.success, String(persisted.error || '')).toBe(true);
    const reloaded = getMockTeamSnapshot(WORLD_ID, TEAM_ID);
    expect(reloaded?.roster).toContain(PLAYER_ID);
    expect(reloaded?.contractEventLedgers).toEqual(
      computed.teamUpdates?.[0]?.team.contractEventLedgers
    );
    expect(
      getAllMockData().get(
        `architect_worlds/${WORLD_ID}/teams/${TEAM_ID}/players/${PLAYER_ID}`
      )
    ).toMatchObject({ teamCode: TEAM_ID });
    expect(persisted.writesSummary.eventsWritten).toBe(1);
    expect(persisted.event).toMatchObject({
      mutationType: 'signFreeAgent',
      metadata: {
        governedSigningWorldDate: WORLD_DATE,
        governedSigningEffectiveAt: '2026-07-08T00:00:00-04:00',
      },
    });
  });

  it('persists and reloads one exact C07.3 Apron and C08.7 Tax uplift without duplication', async () => {
    const zeroYosMinimum =
      getCapRulesForYear(2027).salaries.getMinimumForYOS(0);
    const uplift =
      getCapRulesForYear(2027).salaries.getMinimumForYOS(2) - zeroYosMinimum;
    const targetTeam = governedTeam();
    const targetPlayer = player({ bio: { yearsExperience: 0 } });
    const signingContract = contract({
      years: 1,
      contractYears: 1,
      totalValue: zeroYosMinimum,
      signedUsing: 'Minimum',
      salariesByYear: [
        {
          season: '2026-27',
          salary: zeroYosMinimum,
          capHit: zeroYosMinimum,
          guaranteed: true,
        },
      ],
    });
    seedWorldMetadata(WORLD_ID, {
      worldId: WORLD_ID,
      userId: 'user-bze-286',
      worldName: 'BZE-286 zero-YOS signing world',
      season: '2026-27',
      asOfDate: WORLD_DATE,
      parentWorldId: null,
    });
    seedTeamSnapshot(WORLD_ID, TEAM_ID, targetTeam as MockTeam, {
      padRoster: false,
    });
    seedMockData(
      `architect_worlds/${WORLD_ID}/teams/${TEAM_ID}/players/${PLAYER_ID}`,
      targetPlayer
    );
    const computed = computeSigning({
      targetTeam,
      targetPlayer,
      signingContract,
      signedUsing: 'Minimum',
    });
    expect(computed.success, String(computed.error || '')).toBe(true);
    const computedTaxTotal = computed.teamUpdates?.[0]?.team.totals?.taxSalary;
    expect(computedTaxTotal).toBe(102_449_421);

    const persisted = await persistWorldMutation({
      worldId: WORLD_ID,
      seasonId: '2026-27',
      mutationType: 'signFreeAgent',
      computeResult: computed,
      committedTeamUpdates: computed.teamUpdates || [],
      timestamp: Date.parse(RECORDED_AT),
    });
    expect(persisted.success, String(persisted.error || '')).toBe(true);
    const reloaded = getMockTeamSnapshot(WORLD_ID, TEAM_ID);
    expect(reloaded?.totals?.taxSalary).toBe(computedTaxTotal);
    expect(reloaded?.totals).toMatchObject({
      teamSalary: 15_357_763,
      apronTeamSalary: 17_449_421,
      taxSalary: 102_449_421,
    });
    const reloadedTaxInput = reloaded?.salaryBookInputs?.taxSalary;
    const reloadedApronInput = reloaded?.salaryBookInputs?.apronAdjustments;
    expect(reloadedTaxInput?.status).toBe('ready');
    expect(reloadedApronInput?.status).toBe('ready');
    if (
      reloadedTaxInput?.status !== 'ready' ||
      reloadedApronInput?.status !== 'ready'
    ) {
      return;
    }
    expect(
      reloadedApronInput.lineItems.filter(
        (lineItem) =>
          lineItem.id === `apron-team-salary:minimum-uplift:${OPERATION_ID}` &&
          lineItem.canonLeafIds.includes('CBA2-C07.3') &&
          lineItem.amount === uplift
      )
    ).toHaveLength(1);
    expect(
      reloadedTaxInput.lineItems.filter(
        (lineItem) =>
          lineItem.id === `tax-salary:minimum-uplift:${OPERATION_ID}` &&
          lineItem.canonLeafIds.includes('CBA2-C08.7') &&
          lineItem.amount === uplift
      )
    ).toHaveLength(1);
    expect(
      reloadedTaxInput.lineItems.filter(
        (lineItem) =>
          lineItem.id === `tax-salary:signing:${OPERATION_ID}` &&
          lineItem.canonLeafIds.includes('CBA2-C08.2') &&
          lineItem.amount === zeroYosMinimum
      )
    ).toHaveLength(1);
    expect(JSON.stringify(persisted.event)).toContain('signFreeAgent');
    expect(JSON.stringify(reloaded?.contractEventLedgers)).toContain(
      'saved-world-signing'
    );
  });

  it('persists and reloads a two-Season zero-YOS Minimum without adding either uplift', async () => {
    const minimum = getCapRulesForYear(2027).salaries.getMinimumForYOS(0);
    const targetTeam = governedTeam();
    const targetPlayer = player({ bio: { yearsExperience: 0 } });
    const signingContract = contract({
      years: 2,
      contractYears: 2,
      totalValue: minimum * 2,
      signedUsing: 'Minimum',
      salariesByYear: [
        {
          season: '2026-27',
          salary: minimum,
          capHit: minimum,
          guaranteed: true,
        },
        {
          season: '2027-28',
          salary: minimum,
          capHit: minimum,
          guaranteed: true,
        },
      ],
    });
    seedWorldMetadata(WORLD_ID, {
      worldId: WORLD_ID,
      userId: 'user-bze-286',
      worldName: 'BZE-286 two-Season Minimum world',
      season: '2026-27',
      asOfDate: WORLD_DATE,
      parentWorldId: null,
    });
    seedTeamSnapshot(WORLD_ID, TEAM_ID, targetTeam as MockTeam, {
      padRoster: false,
    });
    seedMockData(
      `architect_worlds/${WORLD_ID}/teams/${TEAM_ID}/players/${PLAYER_ID}`,
      targetPlayer
    );
    const computed = computeSigning({
      targetTeam,
      targetPlayer,
      signingContract,
      signedUsing: 'Minimum',
    });
    expect(computed.success, String(computed.error || '')).toBe(true);
    const persisted = await persistWorldMutation({
      worldId: WORLD_ID,
      seasonId: '2026-27',
      mutationType: 'signFreeAgent',
      computeResult: computed,
      committedTeamUpdates: computed.teamUpdates || [],
      timestamp: Date.parse(RECORDED_AT),
    });
    expect(persisted.success, String(persisted.error || '')).toBe(true);
    const reloaded = getMockTeamSnapshot(WORLD_ID, TEAM_ID);
    const serializedInputs = JSON.stringify(reloaded?.salaryBookInputs);
    expect(serializedInputs).not.toContain(
      `apron-team-salary:minimum-uplift:${OPERATION_ID}`
    );
    expect(serializedInputs).not.toContain(
      `tax-salary:minimum-uplift:${OPERATION_ID}`
    );
    expect(reloaded?.totals?.teamSalary).toBe(15_357_763);
  });

  it('rejects a concurrent Team change with no player, event, or signing overwrite', async () => {
    const targetTeam = team();
    const targetPlayer = player();
    seedWorldMetadata(WORLD_ID, {
      worldId: WORLD_ID,
      userId: 'user-bze-286',
      worldName: 'BZE-286 stale signing world',
      season: '2026-27',
      asOfDate: WORLD_DATE,
      parentWorldId: null,
    });
    seedTeamSnapshot(WORLD_ID, TEAM_ID, targetTeam as MockTeam, {
      padRoster: false,
    });
    seedMockData(
      `architect_worlds/${WORLD_ID}/teams/${TEAM_ID}/players/${PLAYER_ID}`,
      targetPlayer
    );
    const computed = computeSigning({ targetTeam, targetPlayer });
    expect(computed.success, String(computed.error || '')).toBe(true);
    seedTeamSnapshot(
      WORLD_ID,
      TEAM_ID,
      { ...targetTeam, teamName: 'Changed concurrently' } as MockTeam,
      { padRoster: false }
    );
    const eventPathsBefore = [...getAllMockData().keys()].filter((path) =>
      path.startsWith(`architect_worlds/${WORLD_ID}/events/`)
    );
    const persisted = await persistWorldMutation({
      worldId: WORLD_ID,
      seasonId: '2026-27',
      mutationType: 'signFreeAgent',
      computeResult: computed,
      committedTeamUpdates: computed.teamUpdates || [],
      timestamp: Date.parse(RECORDED_AT),
    });
    expect(persisted.success).toBe(false);
    expect(String(persisted.error)).toMatch(/Team snapshot.*changed/i);
    expect(getMockTeamSnapshot(WORLD_ID, TEAM_ID)).toMatchObject({
      teamName: 'Changed concurrently',
      roster: [],
    });
    expect(
      getAllMockData().get(
        `architect_worlds/${WORLD_ID}/teams/${TEAM_ID}/players/${PLAYER_ID}`
      )
    ).toEqual(targetPlayer);
    expect(
      [...getAllMockData().keys()].filter((path) =>
        path.startsWith(`architect_worlds/${WORLD_ID}/events/`)
      )
    ).toEqual(eventPathsBefore);
  });

  it('rejects a concurrent player change with no Team, event, or signing overwrite', async () => {
    const targetTeam = team();
    const targetPlayer = player();
    seedWorldMetadata(WORLD_ID, {
      worldId: WORLD_ID,
      userId: 'user-bze-286',
      worldName: 'BZE-286 stale player world',
      season: '2026-27',
      asOfDate: WORLD_DATE,
      parentWorldId: null,
    });
    seedTeamSnapshot(WORLD_ID, TEAM_ID, targetTeam as MockTeam, {
      padRoster: false,
    });
    seedMockData(
      `architect_worlds/${WORLD_ID}/teams/${TEAM_ID}/players/${PLAYER_ID}`,
      targetPlayer
    );
    const computed = computeSigning({ targetTeam, targetPlayer });
    expect(computed.success, String(computed.error || '')).toBe(true);
    const changedPlayer = { ...targetPlayer, name: 'Changed concurrently' };
    seedMockData(
      `architect_worlds/${WORLD_ID}/teams/${TEAM_ID}/players/${PLAYER_ID}`,
      changedPlayer
    );
    const eventPathsBefore = [...getAllMockData().keys()].filter((path) =>
      path.startsWith(`architect_worlds/${WORLD_ID}/events/`)
    );
    const persisted = await persistWorldMutation({
      worldId: WORLD_ID,
      seasonId: '2026-27',
      mutationType: 'signFreeAgent',
      computeResult: computed,
      committedTeamUpdates: computed.teamUpdates || [],
      timestamp: Date.parse(RECORDED_AT),
    });
    expect(persisted.success).toBe(false);
    expect(String(persisted.error)).toMatch(/Player snapshot.*changed/i);
    expect(getMockTeamSnapshot(WORLD_ID, TEAM_ID)).toMatchObject({
      roster: [],
    });
    expect(
      getAllMockData().get(
        `architect_worlds/${WORLD_ID}/teams/${TEAM_ID}/players/${PLAYER_ID}`
      )
    ).toEqual(changedPlayer);
    expect(
      [...getAllMockData().keys()].filter((path) =>
        path.startsWith(`architect_worlds/${WORLD_ID}/events/`)
      )
    ).toEqual(eventPathsBefore);
  });
});

describe('governed signing waiver set-off', () => {
  it('applies authenticated new compensation to the prior obligation and appends one immutable event', () => {
    const lifecycle = waiverLifecycle();
    const signingContract = contract({
      years: 1,
      contractYears: 1,
      totalValue: 10_000_000,
      salariesByYear: [
        {
          season: '2026-27',
          salary: 10_000_000,
          capHit: 10_000_000,
          guaranteed: true,
        },
      ],
    });
    const priorTeam = team({
      teamCode: 'BOS',
      deadCap: [
        {
          playerId: PLAYER_ID,
          playerName: 'Governed Signing Player',
          amountByYear: lifecycle.allocations.map((allocation) => ({
            season: allocation.season,
            amount: allocation.teamSalary,
            isStretched: false,
          })),
          governedLifecycle: lifecycle,
        },
      ],
    });
    const authority = resolveGovernedSigningAuthority({
      team: team(),
      contract: signingContract,
      mechanism: 'FULL_MLE',
      worldDate: WORLD_DATE,
      salaryCapYear: 2027,
    });
    expect(authority.status).toBe('complete');
    if (authority.status !== 'complete') return;
    const result = applyGovernedSigningSetOff({
      priorTeam,
      signingTeamId: TEAM_ID,
      player: player(),
      contract: signingContract,
      contractId: 'new-contract-bze-286',
      operationId: OPERATION_ID,
      authoringIdentity: 'user-bze-286',
      recordedAt: RECORDED_AT,
      authority: authority.authority,
    });
    expect(result.applied).toBe(true);
    expect(result.reduction).toBe(
      Math.floor(
        (10_000_000 - getCapRulesForYear(2027).salaries.getMinimumForYOS(1)) / 2
      )
    );
    const updated = GovernedWaiverLifecycleZ.parse(
      result.team.deadCap?.[0]?.governedLifecycle
    );
    expect(updated.setOffStatus).toBe('applied-nba-signing');
    expect(updated.setOffApplication).toMatchObject({
      operationId: OPERATION_ID,
      signingTeamId: TEAM_ID,
      reduction: result.reduction,
    });
    expect(updated.events.at(-1)).toMatchObject({
      eventVersion: 5,
      eventKind: 'set-off-application',
      predecessorEventId: 'set-off-authority',
    });
    expect(
      updated.allocations.reduce(
        (sum, allocation) => sum + (allocation.setOffReduction || 0),
        0
      )
    ).toBe(result.reduction);
  });

  it('fails closed when an overlapping season lacks an official minimum-salary scale', () => {
    const lifecycle = waiverLifecycle();
    const authority = resolveGovernedSigningAuthority({
      team: team(),
      contract: contract(),
      mechanism: 'FULL_MLE',
      worldDate: WORLD_DATE,
      salaryCapYear: 2027,
    });
    expect(authority.status).toBe('complete');
    if (authority.status !== 'complete') return;

    expect(() =>
      applyGovernedSigningSetOff({
        priorTeam: team({
          teamCode: 'BOS',
          deadCap: [
            {
              playerId: PLAYER_ID,
              governedLifecycle: lifecycle,
            },
          ],
        }),
        signingTeamId: TEAM_ID,
        player: player(),
        contract: contract(),
        contractId: 'new-contract-bze-286',
        operationId: OPERATION_ID,
        authoringIdentity: 'user-bze-286',
        recordedAt: RECORDED_AT,
        authority: authority.authority,
      })
    ).toThrow(/exact overlapping Base Compensation and Minimum Salary inputs/i);
  });

  it('fails closed for malformed or conflicting prior-team waiver obligations', () => {
    const lifecycle = waiverLifecycle();
    const authority = resolveGovernedSigningAuthority({
      team: team(),
      contract: contract(),
      mechanism: 'FULL_MLE',
      worldDate: WORLD_DATE,
      salaryCapYear: 2027,
    });
    expect(authority.status).toBe('complete');
    if (authority.status !== 'complete') return;
    const oneYearContract = contract({
      years: 1,
      contractYears: 1,
      totalValue: 10_000_000,
      salariesByYear: [
        {
          season: '2026-27',
          salary: 10_000_000,
          capHit: 10_000_000,
          guaranteed: true,
        },
      ],
    });
    const call = (deadCap: ArchitectMutationTeamRecord['deadCap']) =>
      applyGovernedSigningSetOff({
        priorTeam: team({ teamCode: 'BOS', deadCap }),
        signingTeamId: TEAM_ID,
        player: player(),
        contract: oneYearContract,
        contractId: 'new-contract-bze-286',
        operationId: OPERATION_ID,
        authoringIdentity: 'user-bze-286',
        recordedAt: RECORDED_AT,
        authority: authority.authority,
      });
    expect(() =>
      call([
        {
          playerId: PLAYER_ID,
          governedLifecycle: { ...lifecycle, lifecycleVersion: 2 },
        },
      ])
    ).toThrow(/malformed/i);
    expect(() =>
      call([
        {
          playerId: PLAYER_ID,
          governedLifecycle: { ...lifecycle, playerId: 'other-player' },
        },
      ])
    ).toThrow(/conflicts with the signing player/i);
    const duplicate = {
      playerId: PLAYER_ID,
      governedLifecycle: lifecycle,
    };
    expect(() => call([duplicate, { ...duplicate }])).toThrow(/more than one/i);

    const unrelatedMalformed = {
      playerId: 'unrelated-player',
      governedLifecycle: { lifecycleVersion: 2 },
    };
    expect(
      call([
        unrelatedMalformed,
        { playerId: PLAYER_ID, governedLifecycle: lifecycle },
      ]).applied
    ).toBe(true);
  });

  it('does not append a set-off event when no Team Salary obligation remains', () => {
    const lifecycle = waiverLifecycle();
    const zeroRow = (row: (typeof lifecycle.allocations)[number]) => ({
      ...row,
      protectedBaseCompensation: 0,
      playerPayment: 0,
      teamSalary: 0,
    });
    const zeroLifecycle = GovernedWaiverLifecycleZ.parse({
      ...lifecycle,
      protectedBaseCompensation: 0,
      allocationsBeforeStretch: lifecycle.allocationsBeforeStretch.map(zeroRow),
      allocations: lifecycle.allocations.map(zeroRow),
      paymentAllocations: lifecycle.paymentAllocations.map(zeroRow),
    });
    const signingContract = contract({
      years: 1,
      contractYears: 1,
      totalValue: 10_000_000,
      salariesByYear: [
        {
          season: '2026-27',
          salary: 10_000_000,
          capHit: 10_000_000,
          guaranteed: true,
        },
      ],
    });
    const authority = resolveGovernedSigningAuthority({
      team: team(),
      contract: signingContract,
      mechanism: 'FULL_MLE',
      worldDate: WORLD_DATE,
      salaryCapYear: 2027,
    });
    expect(authority.status).toBe('complete');
    if (authority.status !== 'complete') return;
    const priorTeam = team({
      teamCode: 'BOS',
      deadCap: [{ playerId: PLAYER_ID, governedLifecycle: zeroLifecycle }],
    });
    const result = applyGovernedSigningSetOff({
      priorTeam,
      signingTeamId: TEAM_ID,
      player: player(),
      contract: signingContract,
      contractId: 'new-contract-bze-286',
      operationId: OPERATION_ID,
      authoringIdentity: 'user-bze-286',
      recordedAt: RECORDED_AT,
      authority: authority.authority,
    });
    expect(result).toEqual({ team: priorTeam, reduction: 0, applied: false });
  });
});

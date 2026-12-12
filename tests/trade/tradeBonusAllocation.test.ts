import { describe, expect, it } from 'vitest';

import {
  computeTradeBonusAllocation,
  contractedCapPercent,
  priorSeasonSalaryFrom,
  regularSeasonDaysEarned,
} from '@/features/architect/utils/tradeMachine/utils/tradeBonusAllocation';
import { officialSalaryCap } from '@/features/architect/utils/tradeMachine/utils/governedTradeSalaryBasis';
import { SALARY_CAP_2022_23 } from '@/features/architect/utils/governedSeason/minimumAnnualSalaryScale';
import type {
  ContractSalaryTerm,
  GovernedContractTerms,
} from '@/schemas/governedContractState';

const NONE = { value: null, status: 'unknown' } as never;

function row(
  season: string,
  salary: number,
  extra: Partial<ContractSalaryTerm> = {}
): ContractSalaryTerm {
  return {
    season,
    salary,
    capHit: salary,
    guaranteed: true,
    guaranteedAmount: salary,
    option: null,
    optionHolder: null,
    optionUsed: null,
    optionDecisionDate: NONE,
    optionDecisionDeadline: NONE,
    tradeBonus: null,
    incentives: { likely: 0, unlikely: 0, criteriaEvidence: 'unknown' },
    guaranteeSchedule: [],
    voidedByExtension: null,
    voidedOn: NONE,
    ...extra,
  };
}

function terms(
  salaries: ContractSalaryTerm[],
  extra: Partial<GovernedContractTerms> = {}
): GovernedContractTerms {
  return {
    contractType: 'Veteran',
    isExtension: false,
    isRookieScale: false,
    signedUsing: 'Bird Rights',
    signingTeam: 'MIN',
    salaries,
    bonuses: { tradeKickerPercent: 15 },
    endSeason: salaries[salaries.length - 1]?.season ?? null,
    startSeason: salaries[0]?.season ?? null,
    ...extra,
  } as GovernedContractTerms;
}

// 2026-27 Regular Season: Oct 20 to Apr 11 = 174 days.
const SEASON = {
  salaryCapYear: 2027,
  regularSeasonOpening: '2026-10-20',
  regularSeasonClosing: '2027-04-11',
};

function run(
  contract: GovernedContractTerms,
  overrides: Partial<Parameters<typeof computeTradeBonusAllocation>[0]> = {}
) {
  const current = contract.salaries.find((entry) => entry.season === '2026-27');
  return computeTradeBonusAllocation({
    terms: contract,
    teamId: 'MIN',
    asOfDate: '2026-07-15',
    salaryCap: 164_961_000,
    yearsOfService: 12,
    tradeYearSalary: current?.salary ?? 0,
    tradeYearUnlikelyBonus: 0,
    ...SEASON,
    ...overrides,
  });
}

describe('regularSeasonDaysEarned', () => {
  it('counts Regular Season days before the trade date', () => {
    expect(
      regularSeasonDaysEarned('2026-07-15', '2026-10-20', '2027-04-11')
    ).toEqual({ earned: 0, total: 174 });
    expect(
      regularSeasonDaysEarned('2026-10-21', '2026-10-20', '2027-04-11')
    ).toEqual({ earned: 1, total: 174 });
    expect(
      regularSeasonDaysEarned('2027-06-01', '2026-10-20', '2027-04-11')
    ).toEqual({ earned: 174, total: 174 });
  });
});

describe('computeTradeBonusAllocation', () => {
  it('returns none without a trade bonus', () => {
    const result = run(
      terms([row('2026-27', 30_000_000)], {
        bonuses: { tradeKickerPercent: null },
      })
    );
    expect(result.status).toBe('none');
  });

  it('pays 15% of remaining Base Compensation, excluding an unexercised Player Option, all in the trade year when fully protected', () => {
    // Randle-like: 2026-27 and a 2027-28 Player Option.
    const contract = terms([
      row('2025-26', 30_000_000),
      row('2026-27', 31_000_000),
      row('2027-28', 32_000_000, { option: 'PO', optionHolder: 'player' }),
    ]);
    const result = run(contract);
    expect(result).toMatchObject({
      status: 'ready',
      percent: 15,
      calculationBasis: 31_000_000,
      statedBonus: 4_650_000,
      tradeYearAllocation: 4_650_000,
      maximumReduction: 0,
      allocations: [
        { season: '2026-27', amount: 4_650_000 },
        { season: '2027-28', amount: 0 },
      ],
      assumptionIds: ['regular-season-daily-earning', 'trade-bonus-not-waived'],
    });
  });

  it('prorates the current season by Regular Season days and splits by protected share', () => {
    const contract = terms([
      row('2026-27', 17_400_000),
      row('2027-28', 20_000_000, {
        guaranteed: false,
        guaranteedAmount: 10_000_000,
      }),
    ]);
    // 87 of 174 days earned: half of 2026-27 remains.
    const result = run(contract, { asOfDate: '2027-01-15' });
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') return;
    expect(result.calculationBasis).toBe(8_700_000 + 20_000_000);
    expect(result.statedBonus).toBe(4_305_000);
    // Weights 1 : 0.5.
    expect(result.allocations).toEqual([
      { season: '2026-27', amount: 2_870_000 },
      { season: '2027-28', amount: 1_435_000 },
    ]);
  });

  it('reads a dated protection schedule as it stands on the trade date (CBA2-A04.22)', () => {
    const schedule = [
      {
        effectiveDate: {
          value: '2027-07-15',
          precision: 'date',
          rawValue: 'July 15, 2027',
        },
        guaranteedAmount: 20_000_000,
      },
    ] as never;
    const contract = terms([
      row('2026-27', 17_400_000),
      row('2027-28', 20_000_000, {
        guaranteed: false,
        guaranteedAmount: 10_000_000,
        guaranteeSchedule: schedule,
      }),
    ]);
    const seen: string[] = [];
    const result = run(contract, {
      asOfDate: '2027-01-15',
      protectedAmountAt: (entry) => {
        seen.push(entry.season ?? '');
        return 10_000_000;
      },
    });
    expect(seen).toEqual(['2027-28']);
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') return;
    // Half of 2027-28 is protected on the trade date: weights 1 : 0.5.
    expect(result.allocations).toEqual([
      { season: '2026-27', amount: 2_870_000 },
      { season: '2027-28', amount: 1_435_000 },
    ]);
    const unread = run(contract, {
      asOfDate: '2027-01-15',
      protectedAmountAt: () => null,
    });
    expect(unread.status).toBe('needs-input');
  });

  it('pays nothing when the Contract was signed by another team (already traded)', () => {
    const result = run(
      terms([row('2026-27', 30_000_000)], { signingTeam: 'NYK' })
    );
    expect(result).toEqual({
      status: 'none',
      assumptionIds: ['trade-bonus-prior-trade'],
    });
  });

  it.each([
    [
      'an out-of-range percentage',
      terms([row('2026-27', 1)], { bonuses: { tradeKickerPercent: 0.15 } }),
      'between 1% and 15%',
    ],
    [
      'no signing team',
      terms([row('2026-27', 1)], { signingTeam: null }),
      'no signing team',
    ],
    [
      'a sign-and-trade',
      terms([row('2026-27', 1)], { signedUsing: 'Sign-and-Trade' }),
      'second trade',
    ],
    [
      'a saved Sign & Trade Contract now on another team',
      terms([row('2026-27', 1)], {
        contractType: 'Sign & Trade',
        signingTeam: 'NYK',
      }),
      'second trade',
    ],
    [
      'a Rookie Scale Contract',
      terms([row('2026-27', 1)], { isRookieScale: true }),
      '120%',
    ],
    [
      'an Early Termination Option',
      terms([row('2026-27', 1), row('2027-28', 1, { option: 'ETO' })]),
      'Early Termination',
    ],
    [
      'a guarantee schedule',
      terms([row('2026-27', 1, { guaranteeSchedule: [{}] as never })]),
      'no exact protection',
    ],
  ])('needs input for %s', (_label, contract, text) => {
    const result = run(contract);
    expect(result.status).toBe('needs-input');
    if (result.status === 'needs-input')
      expect(result.reasons.join(' ')).toContain(text);
  });

  it('needs input when the signing team is not a team code', () => {
    const result = run(terms([row('2026-27', 1)], { signingTeam: 'team-MIN' }));
    expect(result.status).toBe('needs-input');
  });

  // Rookie Scale Contract ending 2026-27 at 120% of its Rookie Scale Amount,
  // extended from 2027-28 (Amen Thompson-like). Trade on 2026-12-12: 53 of
  // 174 Regular Season days earned.
  const rookie = (salary: number) =>
    terms([row('2026-27', salary)], {
      contractType: 'ROOKIE SCALE CONTRACT',
      isRookieScale: true,
      bonuses: { tradeKickerPercent: null },
      startSeason: '2023-24',
    });
  const extensionOf = (
    salaries: number[],
    percent: number | null,
    extra: Partial<GovernedContractTerms> = {},
    rowExtra: (index: number) => Partial<ContractSalaryTerm> = () => ({})
  ) => {
    const rows = salaries.map((salary, index) =>
      row(
        `${2027 + index}-${String(28 + index).slice(-2)}`,
        salary,
        rowExtra(index)
      )
    );
    return terms(rows, {
      contractType: 'ROOKIE SCALE EXTENSION',
      isExtension: true,
      isRookieScale: true,
      bonuses: { tradeKickerPercent: percent },
      signingDate: { precision: 'date', value: '2026-09-03', rawValue: null },
      ...extra,
    });
  };
  const AMEN = [35_862_069, 38_731_034, 41_600_000, 44_468_966, 47_337_931];
  const onTrade = {
    asOfDate: '2026-12-12',
    yearsOfService: 3,
    tradeAcquisitionDates: [] as string[],
  };

  it('pays a bonus a signed Extension adds on the first trade after it, over both terms (A04.19, A04.25)', () => {
    const contract = rookie(12_258_609);
    const extension = extensionOf(AMEN, 10);
    const result = run(contract, {
      ...onTrade,
      relatedContracts: [contract, extension],
      rookieScaleMaximum: 12_258_609,
    });
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') return;
    // Unearned 2026-27: 12,258,609 x 121 / 174 = 8,524,664; plus the
    // Extension's $208,000,000 (A04.16, A04.25). 10% = $21,652,466.
    expect(result.calculationBasis).toBe(216_524_664);
    expect(result.statedBonus).toBe(21_652_466);
    // Six fully protected Seasons share it equally (A04.22); the trade year
    // is already at 120% of its Rookie Scale Amount, so its share is cut to
    // zero (A04.4).
    expect(result.allocations).toEqual([
      { season: '2026-27', amount: 0 },
      { season: '2027-28', amount: 3_608_744 },
      { season: '2028-29', amount: 3_608_744 },
      { season: '2029-30', amount: 3_608_744 },
      { season: '2030-31', amount: 3_608_744 },
      { season: '2031-32', amount: 3_608_744 },
    ]);
    expect(result.tradeYearAllocation).toBe(0);
    expect(result.maximumReduction).toBe(3_608_746);
    expect(result.tradeYearRoom).toBe(0);
    expect(result.canonLeafIds).toEqual(
      expect.arrayContaining(['CBA2-A04.19', 'CBA2-A04.25', 'CBA2-A04.4'])
    );
    expect(result.spanningExtension).toBe(extension);
  });

  it('prices recorded Salary-Cap percentages at 4.5% Cap growth and skips an unexercised Option Year (A04.26, A04.16)', () => {
    // Wembanyama-like: 25/27/29/31/33% of the first Season's Cap, fifth-year
    // Player Option, 15% bonus. Assumed 2027-28 Cap: 164,961,000 x 1.045.
    const contract = rookie(16_868_246);
    const extension = extensionOf(
      [43_500_000, 46_980_000, 50_460_000, 53_940_000, 57_420_000],
      15,
      {},
      (index) => ({
        capPercent: [25, 27, 29, 31, 33][index],
        ...(index === 4
          ? { option: 'PO' as const, optionHolder: 'player' as const }
          : {}),
      })
    );
    const result = run(contract, {
      ...onTrade,
      relatedContracts: [contract, extension],
      rookieScaleMaximum: 16_868_246,
    });
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') return;
    // 11,730,217 + 43,096,061 + 46,543,746 + 49,991,431 + 53,439,115.
    expect(result.calculationBasis).toBe(204_800_570);
    expect(result.statedBonus).toBe(30_720_085);
    expect(result.allocations.map((entry) => entry.amount)).toEqual([
      0, 6_144_017, 6_144_017, 6_144_017, 6_144_017, 0,
    ]);
  });

  it('pays nothing once the player was traded after the Extension (A04.19)', () => {
    const contract = rookie(12_258_609);
    const extension = extensionOf(AMEN, 10);
    const base = {
      relatedContracts: [contract, extension],
      rookieScaleMaximum: 12_258_609,
    };
    expect(
      run(contract, {
        ...onTrade,
        ...base,
        tradeAcquisitionDates: ['2026-10-01'],
      }).status
    ).toBe('none');
    // Extended by another team: already traded since.
    expect(
      run(contract, {
        ...onTrade,
        relatedContracts: [
          contract,
          extensionOf(AMEN, 10, { signingTeam: 'HOU' }),
        ],
        rookieScaleMaximum: 12_258_609,
      })
    ).toEqual({ status: 'none', assumptionIds: ['trade-bonus-prior-trade'] });
    // Signed after this date: no bonus yet.
    expect(
      run(contract, {
        ...onTrade,
        relatedContracts: [
          contract,
          extensionOf(AMEN, 10, {
            signingDate: {
              precision: 'date',
              value: '2026-12-20',
              rawValue: null,
            },
          }),
        ],
        rookieScaleMaximum: 12_258_609,
      }).status
    ).toBe('none');
  });

  it.each([
    [
      'no recorded Rookie Scale Amount',
      { rookieScaleMaximum: null },
      AMEN,
      '120%',
    ],
    [
      'an unread trade acquisition history',
      { tradeAcquisitionDates: null },
      AMEN,
      'acquisition history',
    ],
    [
      'a first extended Season that may be a percentage',
      {},
      [43_500_000, 46_980_000],
      'contracted percentage',
    ],
  ] as const)(
    'needs input for an added bonus with %s',
    (_label, overrides, salaries, text) => {
      const contract = rookie(12_258_609);
      const extension = extensionOf([...salaries], 10);
      const result = run(contract, {
        ...onTrade,
        relatedContracts: [contract, extension],
        rookieScaleMaximum: 12_258_609,
        ...overrides,
      });
      expect(result.status).toBe('needs-input');
      if (result.status === 'needs-input')
        expect(result.reasons.join(' ')).toContain(text);
    }
  );

  it('keeps a bonus that also covers a signed Extension over both terms (A04.25)', () => {
    // Veteran Contract with 15% and an unexercised 2027-28 Player Option,
    // extended from 2027-28 with the same 15%.
    const contract = terms([
      row('2026-27', 20_000_000),
      row('2027-28', 21_000_000, { option: 'PO', optionHolder: 'player' }),
    ]);
    const extension = terms(
      [row('2027-28', 22_000_000), row('2028-29', 23_000_000)],
      {
        isExtension: true,
        signingDate: { precision: 'date', value: '2026-07-08', rawValue: null },
      }
    );
    const result = run(contract, { relatedContracts: [contract, extension] });
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') return;
    // Trade before the season: all of 2026-27 plus the Extension's Seasons;
    // the replaced Option Year adds nothing.
    expect(result.calculationBasis).toBe(65_000_000);
    expect(result.statedBonus).toBe(9_750_000);
    expect(result.allocations).toEqual([
      { season: '2026-27', amount: 3_250_000 },
      { season: '2027-28', amount: 3_250_000 },
      { season: '2028-29', amount: 3_250_000 },
    ]);
    expect(result.canonLeafIds).toContain('CBA2-A04.25');
    // A different percentage on the Extension needs input.
    const other = run(contract, {
      relatedContracts: [
        contract,
        { ...extension, bonuses: { tradeKickerPercent: 10 } },
      ],
    });
    expect(other.status).toBe('needs-input');
    // So does an original Season the Extension overlaps that is not an
    // unexercised Option Year.
    const fixed = terms([
      row('2026-27', 20_000_000),
      row('2027-28', 21_000_000),
    ]);
    expect(run(fixed, { relatedContracts: [fixed, extension] }).status).toBe(
      'needs-input'
    );
  });

  it('returns none when a signed Extension adds no bonus', () => {
    const contract = terms([row('2026-27', 1)], {
      bonuses: { tradeKickerPercent: null },
    });
    const plain = terms([row('2027-28', 1)], {
      isExtension: true,
      bonuses: { tradeKickerPercent: null },
    });
    expect(run(contract, { relatedContracts: [contract, plain] }).status).toBe(
      'none'
    );
  });
  it('uses only the original term when the signed Extension records no trade bonus (A04.11, A04.24)', () => {
    const contract = terms([
      row('2026-27', 20_000_000, { guaranteed: true }),
      row('2027-28', 21_000_000, { guaranteed: true }),
    ]);
    const extension = terms(
      [row('2028-29', 40_000_000), row('2029-30', 42_000_000)],
      { isExtension: true, bonuses: { tradeKickerPercent: null } }
    );
    const alone = run(contract);
    const result = run(contract, { relatedContracts: [contract, extension] });

    expect(result.status).toBe('ready');
    if (result.status !== 'ready' || alone.status !== 'ready') return;
    expect(result.calculationBasis).toBe(alone.calculationBasis);
    expect(result.allocations.map((entry) => entry.season)).toEqual([
      '2026-27',
      '2027-28',
    ]);
    expect(result.assumptionIds).toContain(
      'extension-trade-bonus-original-term'
    );
    expect(result.canonLeafIds).toEqual(['CBA2-A04.11', 'CBA2-A04.24']);
    expect(alone.canonLeafIds).toEqual([]);
  });

  // CBA2-SC-005(i): YOS 6, Cap $164,961,000, prior Salary $40M, pre-bonus
  // Salary $41M, stated bonus $2M -> reduced to $1M. YOS 10 -> no reduction.
  // The record may lag one season, so YOS 5 here means 5 or 6 at the trade.
  function maximumCase(yearsOfService: number) {
    // 2026-27 is $41M; a $13,333,334 basis at 15% gives a $2M stated bonus.
    const contract = terms([
      row('2025-26', 40_000_000),
      row('2026-27', 13_333_334, { guaranteed: true }),
    ]);
    return run(contract, {
      yearsOfService,
      tradeYearSalary: 41_000_000,
    });
  }

  it('reduces the trade-year bonus to the maximum (SC-005(i) P+)', () => {
    const result = maximumCase(5);
    expect(result).toMatchObject({
      status: 'ready',
      statedBonus: 2_000_000,
      tradeYearAllocation: 1_000_000,
      maximumReduction: 1_000_000,
    });
  });

  it('does not reduce at ten Years of Service (SC-005(i) P-)', () => {
    const result = maximumCase(10);
    expect(result).toMatchObject({
      status: 'ready',
      tradeYearAllocation: 2_000_000,
      maximumReduction: 0,
    });
  });

  it('counts a prior-season Likely Bonus in prior Salary for the maximum', () => {
    const contract = terms([
      row('2025-26', 55_000_000, {
        incentives: {
          likely: 2_000_000,
          unlikely: 0,
          criteriaEvidence: 'unknown',
        },
      }),
      row('2026-27', 57_000_000),
    ]);
    // max = max(35% of Cap = $57,736,350, 105% of $57M = $59,850,000).
    expect(run(contract)).toMatchObject({
      status: 'ready',
      statedBonus: 8_550_000,
      tradeYearAllocation: 2_850_000,
      maximumReduction: 5_700_000,
    });
  });

  it('uses prior-Season Salary from another Contract when this one has no row', () => {
    const contract = terms([row('2026-27', 57_000_000)]);
    expect(run(contract)).toMatchObject({
      status: 'needs-input',
      reasons: [
        'The maximum-salary test (CBA2-A04.9) needs the prior season Salary, which is missing.',
      ],
    });
    // max = max(35% of Cap = $57,736,350, 105% of $57M = $59,850,000).
    expect(
      run(contract, { priorSeasonSalaryElsewhere: 57_000_000 })
    ).toMatchObject({
      status: 'ready',
      statedBonus: 8_550_000,
      tradeYearAllocation: 2_850_000,
      maximumReduction: 5_700_000,
    });
  });

  it("keeps this Contract's own prior-Season row over other records", () => {
    const contract = terms([
      row('2025-26', 40_000_000),
      row('2026-27', 13_333_334),
    ]);
    expect(
      run(contract, {
        yearsOfService: 5,
        tradeYearSalary: 41_000_000,
        priorSeasonSalaryElsewhere: 50_000_000,
      })
    ).toMatchObject({ status: 'ready', tradeYearAllocation: 1_000_000 });
  });

  it('needs input when the prior-season Likely Bonus is unknown and a cut applies', () => {
    const contract = terms([
      row('2025-26', 55_000_000, {
        incentives: { likely: null, unlikely: 0, criteriaEvidence: 'unknown' },
      }),
      row('2026-27', 57_000_000),
    ]);
    expect(run(contract).status).toBe('needs-input');
  });

  it('pays nothing when the player came back to his signing team by trade after signing', () => {
    const contract = terms([row('2026-27', 30_000_000)], {
      signingDate: { value: '2025-07-06', precision: 'date', rawValue: null },
    } as never);
    expect(run(contract, { tradeAcquisitionDates: ['2026-11-01'] })).toEqual({
      status: 'none',
      assumptionIds: [],
    });
    // An acquisition before this Contract was signed does not count.
    expect(
      run(contract, { tradeAcquisitionDates: ['2024-02-01'] }).status
    ).toBe('ready');
    expect(run(contract, { tradeAcquisitionDates: null }).status).toBe(
      'needs-input'
    );
  });

  it('needs input when Years of Service sits on a band boundary', () => {
    expect(maximumCase(6).status).toBe('needs-input');
  });

  it('needs input for a labeled contracted-percentage Contract under ten Years of Service', () => {
    const contract = terms([row('2026-27', 20_000_000)], {
      contractType: 'Rookie Scale Extension',
    });
    const result = run(contract, { yearsOfService: 5 });
    expect(result.status).toBe('needs-input');
  });

  it('reports the contracted percentage with the other problems, not after them', () => {
    const contract = terms(
      [
        row('2026-27', 20_000_000),
        row('2027-28', 21_000_000, { option: 'ETO' }),
      ],
      { contractType: 'Rookie Scale Extension' }
    );
    const result = run(contract, { yearsOfService: 5 });
    expect(result.status).toBe('needs-input');
    const reasons = result.status === 'needs-input' ? result.reasons : [];
    expect(reasons).toEqual([
      expect.stringMatching(/Early Termination Option/),
      expect.stringMatching(/contracted Salary-Cap percentage/),
    ]);
  });

  it('does not add the maximum test to other problems on an unlabeled Contract', () => {
    const contract = terms([
      row('2026-27', 40_000_000),
      row('2027-28', 42_000_000, { option: 'ETO' }),
    ]);
    const result = run(contract, { yearsOfService: 5, salaryCap: null });
    const reasons = result.status === 'needs-input' ? result.reasons : [];
    expect(reasons).toEqual([
      expect.stringMatching(/Early Termination Option/),
    ]);
  });

  it('needs input without the Salary Cap when the bonus could pass 25% of it', () => {
    const result = run(terms([row('2026-27', 30_000_000)]), {
      salaryCap: null,
    });
    expect(result.status).toBe('needs-input');
  });
});

describe('contracted Salary-Cap percentage maximum (CBA2-A04.9)', () => {
  it('reads a 2024-25 first Season against the approved 2024-25 Salary Cap', () => {
    // 30% of the owner-approved 2024-25 Salary Cap ($140,588,000).
    expect(officialSalaryCap(2025)).toBe(140_588_000);
    const contract = terms(
      [row('2024-25', 42_176_400), row('2025-26', 45_550_512)],
      { contractType: 'Rookie Scale Extension', startSeason: '2024-25' }
    );
    expect(contractedCapPercent(contract, officialSalaryCap, false)).toBe(0.3);
  });

  // Official Salary Caps recorded for 2025-26 and 2026-27 only.
  const caps: Record<number, number> = { 2026: 154_647_000, 2027: 164_961_000 };
  const salaryCapFor = (year: number) => caps[year] ?? null;
  const extension = (first: number, type = 'Rookie Scale Extension') =>
    terms([row('2025-26', first), row('2026-27', 40_000_000)], {
      contractType: type,
      signingTeam: 'MIN',
    });

  it("uses a qualifying 30% Contract's percentage in place of the 25% band", () => {
    // 30% of the 2025-26 Salary Cap.
    const result = run(extension(46_394_100), {
      yearsOfService: 4,
      salaryCapFor,
    });
    // Maximum 30% of $164,961,000 = $49,488,300 leaves room for the whole bonus.
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') return;
    expect(result.tradeYearAllocation).toBe(result.statedBonus);
    expect(result.assumptionIds).toContain(
      'contracted-cap-percent-from-salary'
    );
    // Under the 25% band the same bonus would be cut.
    const band = run(extension(35_000_000), {
      yearsOfService: 4,
      salaryCapFor,
    });
    expect(band.status).toBe('ready');
    if (band.status !== 'ready') return;
    expect(band.maximumReduction).toBeGreaterThan(0);
  });

  it('treats a Contract that is not a whole cap percentage as having none', () => {
    const result = run(extension(35_000_000), {
      yearsOfService: 4,
      salaryCapFor,
    });
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') return;
    // $35M is below 25% of the 2025-26 Salary Cap, so no maximum percentage
    // was elected. Ordinary maximum: 25% of $164,961,000 = $41,240,250.
    expect(result.tradeYearAllocation).toBe(1_240_250);
  });

  it('uses a negotiated percentage between the bands', () => {
    // 27% of the 2025-26 Salary Cap; maximum 27% of $164,961,000 = $44,539,470.
    const contract = terms(
      [row('2025-26', 41_754_690), row('2026-27', 43_000_000)],
      { contractType: 'Rookie Scale Extension' }
    );
    const result = run(contract, {
      yearsOfService: 4,
      salaryCapFor,
      tradeYearSalary: 43_000_000,
    });
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') return;
    expect(result.tradeYearAllocation).toBe(1_539_470);
  });

  it('counts the Likely Bonus when reading the percentage', () => {
    // $38M base plus a $3,754,690 Likely Bonus is exactly 27% of the
    // 2025-26 Salary Cap.
    const contract = terms(
      [
        row('2025-26', 38_000_000, {
          incentives: {
            likely: 3_754_690,
            unlikely: 0,
            criteriaEvidence: 'unknown',
          },
        }),
        row('2026-27', 43_000_000),
      ],
      { contractType: 'Rookie Scale Extension' }
    );
    const result = run(contract, {
      yearsOfService: 4,
      salaryCapFor,
      tradeYearSalary: 43_000_000,
    });
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') return;
    expect(result.tradeYearAllocation).toBe(1_539_470);
  });

  it('uses a recorded percentage when no official Salary Cap can show it', () => {
    // The first Season's Salary Cap is not recorded, but the contract records
    // 27%: maximum 27% of $164,961,000 = $44,539,470.
    const contract = terms(
      [
        row('2025-26', 42_000_000, { capPercent: 27 }),
        row('2026-27', 43_000_000),
      ],
      { contractType: 'Rookie Scale Extension' }
    );
    const noFirstCap = (year: number) => (year === 2027 ? 164_961_000 : null);
    expect(contractedCapPercent(contract, noFirstCap, false)).toBe(0.27);
    const result = run(contract, {
      yearsOfService: 4,
      salaryCapFor: noFirstCap,
      tradeYearSalary: 43_000_000,
    });
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') return;
    expect(result.tradeYearAllocation).toBe(1_539_470);
    // A recorded term, not read from the Salary.
    expect(result.assumptionIds).not.toContain(
      'contracted-cap-percent-from-salary'
    );
    // No first Season is above 35% (CBA2-A04.9).
    const over = terms(
      [
        row('2025-26', 42_000_000, { capPercent: 36 }),
        row('2026-27', 43_000_000),
      ],
      { contractType: 'Rookie Scale Extension' }
    );
    expect(contractedCapPercent(over, noFirstCap, false)).toBe('unknown');
  });

  it('reads the percentage from the first Season only', () => {
    // $38,650,000 is below 25% of the 2025-26 Salary Cap; the later Season
    // happening to match 25.30% of its cap is not an election.
    const contract = terms(
      [row('2025-26', 38_650_000), row('2026-27', 41_735_133)],
      { contractType: 'Rookie Scale Extension' }
    );
    expect(contractedCapPercent(contract, salaryCapFor, false)).toBeNull();
  });

  it('needs input when the first Season row is missing', () => {
    // Starts in 2024-25, but only later rows are recorded.
    const contract = terms(
      [row('2025-26', 41_754_690), row('2026-27', 43_000_000)],
      { contractType: 'Rookie Scale Extension', startSeason: '2024-25' }
    );
    expect(contractedCapPercent(contract, salaryCapFor, false)).toBe('unknown');
    expect(
      run(contract, {
        yearsOfService: 4,
        salaryCapFor,
        tradeYearSalary: 43_000_000,
      }).status
    ).toBe('needs-input');
  });

  it('needs input for an extension saved in this world', () => {
    expect(
      run(extension(46_394_100), {
        yearsOfService: 4,
        salaryCapFor,
        amendedInWorld: true,
      }).status
    ).toBe('needs-input');
  });

  it('needs input when Salary is at least 25% of the cap but not a whole percentage', () => {
    expect(
      run(extension(40_000_000), { yearsOfService: 4, salaryCapFor }).status
    ).toBe('needs-input');
  });

  it("needs input when the first Season's Salary Cap is not recorded", () => {
    const contract = terms(
      [row('2024-25', 35_147_000), row('2026-27', 40_000_000)],
      { contractType: 'Rookie Scale Extension' }
    );
    expect(run(contract, { yearsOfService: 4, salaryCapFor }).status).toBe(
      'needs-input'
    );
  });

  it('keeps the 30% band for a Designated Rookie Scale Extension at seven Years', () => {
    // 25% of the 2025-26 Salary Cap; seven to nine Years substitute only a
    // Designated Veteran percentage.
    const result = run(
      extension(38_661_750, 'Designated Rookie Scale Extension'),
      { yearsOfService: 7, salaryCapFor }
    );
    expect(result).toMatchObject({ status: 'ready', maximumReduction: 0 });
  });

  // Tatum-shaped: 35% of the 2025-26 Salary Cap, labeled only "Veteran
  // Extension", at nine Years of Service.
  const veteran35 = (tradeYear: number) =>
    terms([row('2025-26', 54_126_450), row('2026-27', tradeYear)], {
      contractType: 'VETERAN EXTENSION',
      signingTeam: 'MIN',
    });

  it('settles an unlabeled 35% Contract when the 30% band and 35% give the same bonus', () => {
    // Band: max(30% of $164,961,000, 105% of $54,126,450) = $56,832,772.
    // Contracted: 35% of $164,961,000 = $57,736,350. Both sit below the
    // $58,456,566 trade-year Salary, so the bonus is cut to zero either way.
    const result = run(veteran35(58_456_566), {
      yearsOfService: 8,
      salaryCapFor,
    });
    expect(result).toMatchObject({ status: 'ready', tradeYearAllocation: 0 });
    if (result.status !== 'ready') return;
    expect(result.maximumReduction).toBe(result.statedBonus);
  });

  it('needs input for an unlabeled 35% Contract when the two maximums differ', () => {
    // At $56,000,000 the band leaves $832,772 of room and 35% leaves $1,736,350.
    expect(
      run(veteran35(56_000_000), { yearsOfService: 8, salaryCapFor })
    ).toMatchObject({
      status: 'needs-input',
      reasons: [
        'This Contract may use a contracted Salary-Cap percentage for its maximum (CBA2-A04.9); that percentage needs input.',
      ],
    });
  });
});

describe('contracted Salary-Cap percentage from a 2022-23 first Season', () => {
  it('reads 25% from the CBA 2022-23 Salary Cap', () => {
    // $30,913,750 is exactly 25% of the $123,655,000 2022-23 Salary Cap.
    const contract = terms([row('2022-23', 30_913_750)], {
      contractType: 'DESIGNATED ROOKIE SCALE EXTENSION',
      isExtension: true,
    });
    expect(
      contractedCapPercent(
        contract,
        (year) => (year === 2023 ? SALARY_CAP_2022_23 : null),
        false
      )
    ).toBe(0.25);
  });
});

describe('priorSeasonSalaryFrom', () => {
  it('reads the prior Season with its Likely Bonus from the first group that has it', () => {
    const likely = row('2025-26', 45_000_000, {
      incentives: {
        likely: 1_000_000,
        unlikely: 0,
        criteriaEvidence: 'unknown',
      },
    });
    expect(
      priorSeasonSalaryFrom(
        [
          [terms([row('2027-28', 50_000_000)])],
          [terms([likely]), terms([row('2024-25', 1)])],
        ],
        2027
      )
    ).toBe(46_000_000);
    expect(
      priorSeasonSalaryFrom(
        [[terms([row('2025-26', 10)])], [terms([row('2025-26', 20)])]],
        2027
      )
    ).toBe(10);
  });

  it('returns null when rows disagree, are malformed, voided or absent', () => {
    expect(
      priorSeasonSalaryFrom(
        [[terms([row('2025-26', 10)]), terms([row('2025-26', 20)])]],
        2027
      )
    ).toBeNull();
    expect(
      priorSeasonSalaryFrom(
        [
          [
            terms([
              row('2025-26', 10, {
                incentives: {
                  likely: null,
                  unlikely: 0,
                  criteriaEvidence: 'unknown',
                },
              }),
            ]),
          ],
        ],
        2027
      )
    ).toBeNull();
    expect(
      priorSeasonSalaryFrom(
        [[terms([row('2025-26', 10, { voidedByExtension: true } as never)])]],
        2027
      )
    ).toBeNull();
    expect(priorSeasonSalaryFrom([[], []], 2027)).toBeNull();
  });
});

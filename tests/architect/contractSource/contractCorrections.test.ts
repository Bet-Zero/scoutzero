import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  applyContractCorrections,
  contractCorrectionState,
  correctionsFor,
  CORRECTABLE_CONTRACT_FIELDS,
  CORRECTABLE_ROW_FIELDS,
  type ContractCorrection,
} from '@/features/architect/utils/contractSource/contractCorrections';
import { withContractCorrections } from '../../../scripts/architect/worldPackageCorrections';

const row = (season: string, salary: number) => ({
  season,
  salary,
  capHit: salary,
  guaranteed: true,
  guaranteedAmount: salary,
});

const contract = (first = 51_033_600, type = 'VETERAN EXTENSION') => ({
  contractType: type,
  isRookieScale: false,
  totalValue: first + 55_116_288,
  salariesByYear: [row('2026-27', first), row('2027-28', 55_116_288)],
});

const correction = (
  extra: Partial<ContractCorrection> = {}
): ContractCorrection => ({
  playerId: 'player_one',
  contractPath: 'contract',
  source: 'owner, 2026-12-12',
  note: 'fixture',
  changes: [
    { season: '2026-27', field: 'salary', from: 51_033_600, to: 49_488_300 },
    { season: '2026-27', field: 'capHit', from: 51_033_600, to: 49_488_300 },
    {
      season: '2026-27',
      field: 'guaranteedAmount',
      from: 51_033_600,
      to: 49_488_300,
    },
  ],
  ...extra,
});

describe('contract corrections', () => {
  it('is pending on the wrong figures, done on the right ones, and a conflict otherwise', () => {
    expect(contractCorrectionState(contract(), correction())).toBe('pending');
    const fixed = applyContractCorrections(
      contract(),
      'player_one',
      'contract',
      [correction()]
    );
    expect(contractCorrectionState(fixed, correction())).toBe('applied');
    expect(contractCorrectionState(contract(50_000_000), correction())).toBe(
      'conflict'
    );
    // A field the correction names but the page lacks is a conflict too.
    expect(
      contractCorrectionState(
        contract(),
        correction({
          changes: [{ season: '2030-31', field: 'salary', from: 1, to: 2 }],
        })
      )
    ).toBe('conflict');
  });

  it('corrects a copy and leaves the input unchanged', () => {
    const page = contract();
    const fixed = applyContractCorrections(page, 'player_one', 'contract', [
      correction(),
    ]) as ReturnType<typeof contract>;
    expect(fixed.salariesByYear[0]).toMatchObject({
      salary: 49_488_300,
      capHit: 49_488_300,
      guaranteedAmount: 49_488_300,
    });
    expect(fixed.salariesByYear[1]).toEqual(page.salariesByYear[1]);
    expect(page.salariesByYear[0].salary).toBe(51_033_600);
    // Another player's or path's corrections do nothing.
    expect(
      applyContractCorrections(page, 'player_two', 'contract', [correction()])
    ).toBe(page);
    expect(
      applyContractCorrections(page, 'player_one', 'futureContract', [
        correction(),
      ])
    ).toBe(page);
    expect(() =>
      applyContractCorrections(contract(50_000_000), 'player_one', 'contract', [
        correction(),
      ])
    ).toThrow(/does not match the contract page/);
  });

  it('keeps a correction to one copy off the other', () => {
    const pages = correction({ appliesTo: 'contract-pages' });
    const books = correction({ appliesTo: 'team-books' });
    const both = correction();
    expect(correctionsFor([pages, books, both], 'contract-pages')).toEqual([
      pages,
      both,
    ]);
    expect(correctionsFor([pages, books, both], 'team-books')).toEqual([
      books,
      both,
    ]);
  });
});

describe('a recorded Salary-Cap percentage', () => {
  const percent = correction({
    appliesTo: 'contract-pages',
    changes: [
      { season: '2026-27', field: 'capPercent', from: null, to: 25 },
    ],
  });

  it('is pending while the page has none, then applied', () => {
    expect(CORRECTABLE_ROW_FIELDS).toContain('capPercent');
    expect(contractCorrectionState(contract(), percent)).toBe('pending');
    const fixed = applyContractCorrections(contract(), 'player_one', 'contract', [
      percent,
    ]) as ReturnType<typeof contract>;
    expect(fixed.salariesByYear[0]).toMatchObject({ capPercent: 25 });
    expect('capPercent' in fixed.salariesByYear[1]).toBe(false);
    expect(contractCorrectionState(fixed, percent)).toBe('applied');
    // A Season the page lacks is still a conflict.
    expect(
      contractCorrectionState(
        contract(),
        correction({
          changes: [
            { season: '2030-31', field: 'capPercent', from: null, to: 25 },
          ],
        })
      )
    ).toBe('conflict');
  });

  it('never reaches the team books', () => {
    expect(correctionsFor([percent], 'contract-pages')).toEqual([percent]);
    expect(() =>
      correctionsFor([{ ...percent, appliesTo: undefined }], 'team-books')
    ).toThrow(/contract pages only/);
  });
});

describe('contract corrections in the team books', () => {
  const team = (
    players: { id: string; contract: unknown }[],
    totals: Record<string, number>
  ) => ({
    players,
    roster: players,
    activeContracts: players.map((player) => ({ ...player })),
    totals,
    baseline: {
      roster: players.map((player) => player.id),
      totals: { ...totals },
    },
  });
  const totals = {
    capHit: 202_442_622,
    totalSalary: 202_442_622,
    capSpace: -37_481_622,
    firstApron: 209_015_000,
    firstApronRoom: 6_572_378,
    secondApron: 221_686_000,
    secondApronRoom: 19_243_378,
    luxuryTaxLine: 200_428_000,
    guaranteedSalary: 51_033_600 + 10_000_000,
    rosterCount: 2,
    twoWayContracts: 0,
  };
  const financial = (overrides: Partial<typeof totals> = {}) => ({
    seasonId: '2026-27',
    teams: {
      LAL: team(
        [
          { id: 'player_one', contract: contract() },
          {
            id: 'player_two',
            contract: {
              contractType: 'VETERAN CONTRACT',
              salariesByYear: [row('2026-27', 10_000_000)],
            },
          },
        ],
        { ...totals, ...overrides }
      ),
    },
  });

  it('corrects every copy and moves the totals by the cap-hit change', () => {
    const result = withContractCorrections(financial(), [correction()]);
    const lal = (
      result.financial.teams as Record<string, ReturnType<typeof team>>
    ).LAL;
    for (const list of [lal.players, lal.roster, lal.activeContracts])
      expect(
        (list[0].contract as ReturnType<typeof contract>).salariesByYear[0]
          .salary
      ).toBe(49_488_300);
    for (const book of [lal.totals, lal.baseline.totals])
      expect(book).toMatchObject({
        capHit: 200_897_322,
        totalSalary: 200_897_322,
        capSpace: -35_936_322,
        firstApronRoom: 8_117_678,
        secondApronRoom: 20_788_678,
        guaranteedSalary: 49_488_300 + 10_000_000,
      });
    expect(result.changes).toEqual([
      {
        team: 'LAL',
        playerId: 'player_one',
        capHitChange: -1_545_300,
        guaranteeChange: -1_545_300,
      },
    ]);
    // Applied again, nothing changes.
    expect(
      withContractCorrections(result.financial, [correction()]).changes
    ).toEqual([]);
  });

  it('keeps a guaranteed total that is not the roster sum', () => {
    const result = withContractCorrections(financial({ guaranteedSalary: 1 }), [
      correction(),
    ]);
    expect(
      (result.financial.teams as Record<string, ReturnType<typeof team>>).LAL
        .totals.guaranteedSalary
    ).toBe(1);
  });

  it('moves the roster and Two-Way counts when a Contract becomes Two-Way', () => {
    const twoWay: ContractCorrection = {
      ...correction(),
      playerId: 'player_two',
      changes: [
        { field: 'contractType', from: 'VETERAN CONTRACT', to: 'TWO-WAY' },
      ],
    };
    const lal = (
      withContractCorrections(financial(), [twoWay]).financial.teams as Record<
        string,
        ReturnType<typeof team>
      >
    ).LAL;
    expect(lal.totals).toMatchObject({
      rosterCount: 1,
      twoWayContracts: 1,
      capHit: totals.capHit,
    });
  });

  it('stops when a correction crosses the tax line, or names no rostered contract', () => {
    expect(() =>
      withContractCorrections(financial({ capHit: 201_000_000 }), [
        correction(),
      ])
    ).toThrow(/luxuryTaxLine/);
    expect(() =>
      withContractCorrections(financial(), [correction({ playerId: 'nobody' })])
    ).toThrow(/matches no rostered contract/);
  });

  it('stops when the copies of a contract in the books disagree', () => {
    const input = financial();
    const lal = (input.teams as Record<string, ReturnType<typeof team>>).LAL;
    const fixed = applyContractCorrections(
      lal.players[0].contract,
      'player_one',
      'contract',
      [correction()]
    );
    lal.activeContracts = [
      { ...lal.activeContracts[0], contract: fixed },
      lal.activeContracts[1],
    ];
    expect(() => withContractCorrections(input, [correction()])).toThrow(
      /books disagree/
    );
  });

  it('ignores a correction to the contract records only', () => {
    const input = financial();
    expect(
      withContractCorrections(input, [
        correction({ appliesTo: 'contract-pages' }),
      ]).financial
    ).toBe(input);
  });
});

describe('the recorded contract corrections file', () => {
  const file = JSON.parse(
    readFileSync(
      'scripts/architect/data/contract-corrections-2026-11-14.json',
      'utf8'
    )
  ) as { throughDate: string; corrections: ContractCorrection[] };

  it('names only fields a correction may change, each changed once', () => {
    expect(file.throughDate).toBe('2026-11-14');
    for (const entry of file.corrections) {
      expect(entry.changes.length).toBeGreaterThan(0);
      const keys = entry.changes.map(
        (change) => `${change.season ?? ''}:${change.field}`
      );
      expect(new Set(keys).size).toBe(keys.length);
      for (const change of entry.changes) {
        const allowed: readonly string[] =
          change.season === undefined
            ? CORRECTABLE_CONTRACT_FIELDS
            : CORRECTABLE_ROW_FIELDS;
        expect(allowed).toContain(change.field);
        expect(change.from).not.toEqual(change.to);
      }
    }
  });

  it('moves a trade bonus from the original Contract to its Extension', () => {
    const move = (path: 'contract' | 'futureContract', from: number | null) =>
      ({
        playerId: 'player_one',
        contractPath: path,
        source: 'owner, 2026-12-12',
        note: 'fixture',
        changes: [
          { field: 'tradeKicker', from, to: from === null ? 15 : null },
        ],
      }) satisfies ContractCorrection;
    const page = { ...contract(), tradeKicker: 15 };
    const extension = { ...contract(), tradeKicker: null };
    expect(
      applyContractCorrections(page, 'player_one', 'contract', [
        move('contract', 15),
      ]).tradeKicker
    ).toBeNull();
    expect(
      applyContractCorrections(extension, 'player_one', 'futureContract', [
        move('futureContract', null),
      ]).tradeKicker
    ).toBe(15);
    // The page already moved it: nothing left to do.
    expect(
      contractCorrectionState(
        { ...extension, tradeKicker: 15 },
        move('futureContract', null)
      )
    ).toBe('applied');
  });

  it("keeps Luka Doncic's corrected figures consistent", () => {
    const luka = file.corrections.find(
      (entry) => entry.playerId === 'luka_doncic'
    )!;
    const to = (field: string, season?: string) =>
      luka.changes.find(
        (change) => change.field === field && change.season === season
      )!.to as number;
    const salaries = ['2026-27', '2027-28', '2028-29'].map((season) =>
      to('salary', season)
    );
    // 30% of the official $164,961,000 2026-27 Salary Cap, then 8% raises.
    expect(salaries[0]).toBe(Math.round(164_961_000 * 0.3));
    expect(salaries[1] - salaries[0]).toBe(Math.round(salaries[0] * 0.08));
    expect(salaries[2] - salaries[1]).toBe(Math.round(salaries[0] * 0.08));
    expect(to('totalValue')).toBe(salaries[0] + salaries[1] + salaries[2]);
    expect(to('averageAnnualValue')).toBe(Math.round(to('totalValue') / 3));
  });
});

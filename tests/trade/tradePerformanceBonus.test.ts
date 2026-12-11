import { describe, expect, it } from 'vitest';
import {
  contractUnlikelyBonusFor,
  moveTradePerformanceBonuses,
  tradePerformanceBonusFor,
} from '@/features/architect/utils/tradeMachine/utils/tradePerformanceBonus';

const DAY = '2026-12-08';
const START = `${DAY}T00:00:00.000Z`;
const EARLIER = '2026-11-14T00:00:00.000Z';

const line = (
  id: string,
  amount: number,
  extra: Record<string, unknown> = {}
) => ({
  id,
  ledger: 'apron-team-salary' as const,
  label: `row ${id}`,
  amount,
  effectiveFrom: EARLIER,
  canonLeafIds: ['CBA2-C07.2'],
  source: { authority: 'team-state' as const, reference: `ref ${id}` },
  ...extra,
});

const books = (team: string, lines: ReturnType<typeof line>[]) => ({
  version: 1 as const,
  salaryCapYear: 2027,
  apronAdjustments: {
    status: 'ready' as const,
    lineItems: [
      line(`apron-team-salary:simulation:${team}:performance-bonus:none`, 0),
      ...lines,
    ],
  },
  taxSalary: { status: 'ready' as const, lineItems: [] },
});

const OKC = books('OKC', [
  line('apron-team-salary:simulation:OKC:performance-bonus:luguentz_dort', 1_000_000),
  line('apron-team-salary:simulation:OKC:performance-bonus:other', 500_000),
]);
const BKN = books('BKN', []);

describe('Unlikely Bonus attribution (CBA2-C06.3, CBA2-C07.2)', () => {
  it('reads the contract amount for the Salary Cap Year', () => {
    const player = {
      contract: {
        salariesByYear: [
          { season: '2025-26', incentives: { likely: 1_000_000, unlikely: 0 } },
          { season: '2026-27', incentives: { likely: 0, unlikely: 1_000_000 } },
        ],
      },
    };
    expect(contractUnlikelyBonusFor(player, 2027)).toBe(1_000_000);
    expect(contractUnlikelyBonusFor(player, 2026)).toBe(0);
    expect(contractUnlikelyBonusFor({}, 2027)).toBe(0);
    expect(
      contractUnlikelyBonusFor(
        { contract: { salariesByYear: [{ season: '2026-27', incentives: { unlikely: 1.5 } }] } },
        2027
      )
    ).toBeNull();
  });

  it('finds the row tied to the player when it matches the contract', () => {
    expect(tradePerformanceBonusFor(OKC, 'luguentz_dort', DAY, 1_000_000)).toMatchObject({
      status: 'ready',
      amount: 1_000_000,
    });
    expect(tradePerformanceBonusFor(OKC, 'no_bonus', DAY, 0)).toMatchObject({
      status: 'ready',
      amount: 0,
    });
  });

  it('blocks a bonus the books do not tie to the player, or with no exact date', () => {
    expect(tradePerformanceBonusFor(OKC, 'luguentz_dort', DAY, 900_000).status).toBe('blocked');
    expect(tradePerformanceBonusFor(BKN, 'new_signing', DAY, 250_000).status).toBe('blocked');
    expect(tradePerformanceBonusFor(OKC, 'luguentz_dort', null, 1_000_000).status).toBe(
      'blocked'
    );
  });

  it('leaves teams without governed Apron inputs alone', () => {
    expect(tradePerformanceBonusFor(undefined, 'p', DAY, 1_000_000)).toMatchObject({
      status: 'ready',
      amount: 0,
    });
  });
});

describe('Unlikely Bonus transfer', () => {
  const move = (
    movements: Array<{ playerId: string; fromTeam: string; toTeam: string }>,
    teams: Record<string, unknown> = { OKC, BKN }
  ) =>
    moveTradePerformanceBonuses({
      booksByTeam: new Map(Object.entries(teams)),
      movements,
      asOfDate: DAY,
      transactionId: 'trade-1',
    });

  it('end-dates the sender row and adds a tied row to the receiver', () => {
    const result = move([{ playerId: 'luguentz_dort', fromTeam: 'OKC', toTeam: 'BKN' }]);
    if (!result.ok) throw new Error(result.error);
    const okcLines = result.books.get('OKC')!.apronAdjustments;
    const bknLines = result.books.get('BKN')!.apronAdjustments;
    if (okcLines.status !== 'ready' || bknLines.status !== 'ready') throw new Error('not ready');
    expect(
      okcLines.lineItems.find((l) => l.id.endsWith('performance-bonus:luguentz_dort'))
    ).toMatchObject({ effectiveUntil: START });
    expect(okcLines.lineItems.find((l) => l.id.endsWith(':other'))?.effectiveUntil).toBeUndefined();
    const received = bknLines.lineItems.find((l) => l.id.includes(':performance-bonus:trade:'));
    expect(received).toMatchObject({
      amount: 1_000_000,
      effectiveFrom: START,
      canonLeafIds: ['CBA2-C07.2'],
    });
    // The receiver row is tied to the player, so it can move again later.
    expect(
      tradePerformanceBonusFor(result.books.get('BKN'), 'luguentz_dort', '2026-12-20', 1_000_000)
    ).toMatchObject({ status: 'ready', amount: 1_000_000 });
  });

  it('changes nothing for players without a bonus row', () => {
    const result = move([{ playerId: 'nobody', fromTeam: 'OKC', toTeam: 'BKN' }]);
    expect(result).toEqual({ ok: true, books: new Map() });
  });

  it('refuses a move into a team without governed books', () => {
    const result = move(
      [{ playerId: 'luguentz_dort', fromTeam: 'OKC', toTeam: 'LEG' }],
      { OKC, LEG: { apronAdjustments: { status: 'needs-input' } } }
    );
    expect(result.ok).toBe(false);
  });
});

describe('Unlikely Bonus in projected Apron Team Salary', () => {
  it('moves the bonus with the player in validation, outside trade Salary', async () => {
    const { validateTrade } = await import(
      '@/features/architect/utils/tradeMachine/engine/tradeValidator'
    );
    const capProjections = (await import('@/features/architect/utils/capProjections')).default;
    const player = (id: string, teamCode: string, salary: number, unlikely = 0) => ({
      id,
      player_id: id,
      name: id,
      teamCode,
      salary,
      matchOutgoing: salary,
      matchIncoming: salary,
      contract: {
        salariesByYear: [
          {
            season: '2026-27',
            salary,
            capHit: salary,
            guaranteed: true,
            incentives: { likely: 0, unlikely },
          },
        ],
      },
    });
    const dort = player('luguentz_dort', 'OKC', 17_722_222, 1_000_000);
    const other = player('bkn_player', 'BKN', 18_000_000);
    const result = validateTrade({
      teams: [
        {
          team: {
            teamCode: 'OKC',
            teamName: 'OKC',
            teamTotalSalary: 180_000_000,
            apronTeamSalary: 180_000_000,
            players: [dort],
            salaryBookInputs: OKC,
          },
          sends: [{ ...dort, tradeTo: 'BKN' }],
        },
        {
          team: {
            teamCode: 'BKN',
            teamName: 'BKN',
            teamTotalSalary: 150_000_000,
            apronTeamSalary: 150_000_000,
            players: [other],
            salaryBookInputs: BKN,
          },
          sends: [{ ...other, tradeTo: 'OKC' }],
        },
      ],
      capProjections,
      currentYear: 2027,
      tradeCtx: { asOfDate: DAY, tradeDate: DAY },
    } as unknown as Parameters<typeof validateTrade>[0]);
    const team = (code: string) =>
      (
        result.teamResults as Array<{
          teamCode?: string;
          projectedSalary?: number;
          salaryOut?: number;
        }>
      ).find((entry) => entry.teamCode === code);
    expect(team('OKC')?.salaryOut).toBe(17_722_222);
    expect(team('OKC')?.projectedSalary).toBe(180_000_000 - 17_722_222 + 18_000_000 - 1_000_000);
    expect(team('BKN')?.projectedSalary).toBe(150_000_000 - 18_000_000 + 17_722_222 + 1_000_000);
  });
});

describe('Unlikely Bonus transfer without a world date', () => {
  it('only refuses when the moved player has a bonus row', () => {
    const run = (playerId: string) =>
      moveTradePerformanceBonuses({
        booksByTeam: new Map<string, unknown>([
          ['OKC', OKC],
          ['BKN', BKN],
        ]),
        movements: [{ playerId, fromTeam: 'OKC', toTeam: 'BKN' }],
        asOfDate: undefined,
        transactionId: 'trade-2',
      });
    expect(run('nobody')).toEqual({ ok: true, books: new Map() });
    expect(run('luguentz_dort').ok).toBe(false);
  });
});

describe('Unlikely Bonus coverage after the last bonus leaves', () => {
  it('adds a zero C07.2 row when the moved row started on the trade day', () => {
    const sameDay = books('PHX', [
      line('apron-team-salary:simulation:PHX:performance-bonus:solo', 750_000, {
        effectiveFrom: START,
      }),
    ]);
    // The baseline has bonuses, so it carries no ":none" row.
    sameDay.apronAdjustments.lineItems = sameDay.apronAdjustments.lineItems.filter(
      (l) => !l.id.endsWith(':none')
    );
    const result = moveTradePerformanceBonuses({
      booksByTeam: new Map<string, unknown>([
        ['PHX', sameDay],
        ['BKN', BKN],
      ]),
      movements: [{ playerId: 'solo', fromTeam: 'PHX', toTeam: 'BKN' }],
      asOfDate: DAY,
      transactionId: 'trade-3',
    });
    if (!result.ok) throw new Error(result.error);
    const lines = result.books.get('PHX')!.apronAdjustments;
    if (lines.status !== 'ready') throw new Error('not ready');
    expect(lines.lineItems).toEqual([
      expect.objectContaining({
        id: 'apron-team-salary:PHX:performance-bonus:none:trade-3',
        amount: 0,
        canonLeafIds: ['CBA2-C07.2'],
        effectiveFrom: START,
      }),
    ]);
  });
});

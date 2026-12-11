import { describe, expect, it } from 'vitest';

import { buildPostTradeTeamsSnapshot } from '@/features/architect/utils/tradeContext/tradeContext';
import { computeTradeDraftKey } from '@/features/architect/tradeMachine/utils/computeTradeDraftKey';
import { pruneRemovedTradeBonusWaivers } from '@/features/architect/hooks/useTradeMachine.helpers';
import { parseTradeBonusWaivers } from '@/features/architect/utils/tradeMachine/utils/tradeBonusWaiver';

type SnapshotParams = Parameters<typeof buildPostTradeTeamsSnapshot>[0];

/** The fields of a ready salary basis the waiver reads. */
const basis = {
  status: 'ready',
  salaryCapYear: 2027,
  currentSalary: 10_000_000,
  outgoingSalary: 10_000_000,
  incomingSalary: 11_000_000,
  canonLeafIds: ['CBA2-A04.3'],
  assumptionIds: ['trade-bonus-not-waived'],
  tradeBonus: {
    percent: 15,
    calculationBasis: 10_000_000,
    statedBonus: 1_500_000,
    allocations: [
      { season: '2026-27', amount: 1_000_000 },
      { season: '2027-28', amount: 500_000 },
    ],
    tradeYearAllocation: 1_000_000,
    maximumReduction: 0,
    allocationWeights: [
      { season: '2026-27', weight: 2 },
      { season: '2027-28', weight: 1 },
    ],
    tradeYearRoom: null,
  },
};

const player = (id: string, extra: Record<string, unknown> = {}) => ({
  name: `Player ${id}`,
  player_id: id,
  governedTradeSalaryBasis: basis,
  ...extra,
});

const team = (code: string, players: Record<string, unknown>[]) => ({
  id: code,
  teamCode: code,
  teamName: `Team ${code}`,
  roster: players.map((p) => p.player_id),
  players,
  draftPicks: [],
  entitlementIds: [],
  tradeExceptions: [],
  exceptions: { tpe: [] },
  activeContracts: [],
});

function snapshot(tradeBonusWaivers: unknown) {
  const sent = player('p1');
  return buildPostTradeTeamsSnapshot({
    payload: {
      teams: [
        {
          teamCode: 'BOS',
          team: { id: 'BOS' },
          sends: [sent],
          picksOut: [],
          entitlementsOut: [],
          tradeBonusWaivers,
        },
        {
          teamCode: 'NYK',
          team: { id: 'NYK' },
          sends: [],
          picksOut: [],
          entitlementsOut: [],
        },
      ],
    } as unknown as SnapshotParams['payload'],
    currentState: {
      teams: [
        { teamCode: 'BOS', team: team('BOS', [sent]) },
        { teamCode: 'NYK', team: team('NYK', []) },
      ],
    } as unknown as SnapshotParams['currentState'],
    seasonId: '2026-27',
    timestamp: Date.parse('2026-12-15T12:00:00Z'),
  });
}

const sentBasis = (result: ReturnType<typeof snapshot>) =>
  result.validationTeams[0].sends[0]
    .governedTradeSalaryBasis as typeof basis & {
    tradeBonus: typeof basis.tradeBonus & { waivedAmount?: number };
  };

describe('trade-bonus waiver in the trade check (CBA2-A04.5)', () => {
  it('lowers the Salary the receiving team takes on', () => {
    const result = snapshot([{ playerId: 'p1', waivedAmount: 600_000 }]);
    const waived = sentBasis(result);
    // 900,000 left, split 2:1.
    expect(waived.tradeBonus.allocations).toEqual([
      { season: '2026-27', amount: 600_000 },
      { season: '2027-28', amount: 300_000 },
    ]);
    expect(waived.tradeBonus.waivedAmount).toBe(600_000);
    expect(waived.incomingSalary).toBe(10_600_000);
    expect(waived.outgoingSalary).toBe(10_000_000);
  });

  it('pays the bonus in full without a waiver', () => {
    expect(sentBasis(snapshot(undefined)).incomingSalary).toBe(11_000_000);
    expect(sentBasis(snapshot([])).incomingSalary).toBe(11_000_000);
  });

  it('stops a trade whose waiver cannot apply', () => {
    expect(() =>
      snapshot([{ playerId: 'someone-else', waivedAmount: 1 }])
    ).toThrow(/does not send/);
    expect(() =>
      snapshot([{ playerId: 'p1', waivedAmount: 2_000_000 }])
    ).toThrow(/more than/);
    expect(() => snapshot([{ playerId: 'p1', waivedAmount: -5 }])).toThrow(
      /malformed/
    );
    expect(() =>
      snapshot([
        { playerId: 'p1', waivedAmount: 1 },
        { playerId: 'p1', waivedAmount: 2 },
      ])
    ).toThrow(/malformed/);
  });
});

describe('trade-bonus waiver state', () => {
  it('parses an empty or missing list as no waivers', () => {
    expect(parseTradeBonusWaivers(undefined)).toEqual([]);
    expect(parseTradeBonusWaivers(null)).toEqual([]);
    expect(parseTradeBonusWaivers([{ playerId: 'p1' }])).toBeNull();
  });

  it('makes a changed waiver a different trade draft', () => {
    const slot = (waivedAmount?: number) => ({
      team: { id: 'BOS' },
      sends: [{ id: 'p1' }],
      ...(waivedAmount
        ? { tradeBonusWaivers: [{ playerId: 'p1', waivedAmount }] }
        : {}),
    });
    const key = (waivedAmount?: number) =>
      computeTradeDraftKey({ yearKey: 2027, teams: [slot(waivedAmount)] });
    expect(key()).not.toBe(key(100));
    expect(key(100)).not.toBe(key(200));
    expect(key(100)).toBe(key(100));
  });

  it('drops a waiver once its player leaves the trade', () => {
    const slots = [
      {
        sends: [{ player_id: 'p1' }],
        tradeBonusWaivers: [
          { playerId: 'p1', waivedAmount: 5 },
          { playerId: 'p2', waivedAmount: 7 },
        ],
      },
    ];
    expect(pruneRemovedTradeBonusWaivers(slots)[0].tradeBonusWaivers).toEqual([
      { playerId: 'p1', waivedAmount: 5 },
    ]);
    const settled = pruneRemovedTradeBonusWaivers(
      pruneRemovedTradeBonusWaivers(slots)
    );
    expect(pruneRemovedTradeBonusWaivers(settled)).toBe(settled);
  });
});

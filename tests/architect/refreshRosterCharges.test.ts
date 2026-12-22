import { describe, expect, it } from 'vitest';
import { parsePlayer } from '../../player-scrape/contracts/scripts/parse_player';
import {
  activeSigningChecks,
  changedTeamCharges,
  reconcilePlayerCharge,
  reconcileRosterCharges,
} from '../../scripts/architect/refreshRosterCharges';
import { newMovesSince } from '../../scripts/architect/nbaNewMoves';

const check = {
  date: '2026-12-20',
  team: 'IND',
  reportedTeam: 'LAC',
  evidence: 'Both NBA rosters checked',
};
const facts = {
  sample_guard: {
    nbaId: 42,
    regularSeasons: ['2022-23', '2023-24', '2024-25', '2025-26'],
    rosterCheck: check,
  },
};
const moves = newMovesSince(
  [
    {
      PLAYER_ID: 42,
      TEAM_ID: 1610612754,
      Transaction_Type: 'Signing',
      TRANSACTION_DATE: check.date,
      TRANSACTION_DESCRIPTION:
        'Indiana Pacers signed guard Sample Guard to a Rest-of-Season Contract.',
    },
  ],
  '2026-12-01'
);
const url = 'https://example.org/players/sample-guard';
const season = '2026-27';
const charge = {
  salary: 1_705_149,
  guaranteed: 1_705_149,
  capHit: 1_590_716,
  twoWay: false,
};
function page(teamCode: string, rows: (typeof charge)[]) {
  const activeSalary = rows.reduce((sum, row) => sum + row.capHit, 0);
  const guaranteedSalary = rows.reduce((sum, row) => sum + row.guaranteed, 0);
  const capHit = activeSalary + 140771;
  return {
    teamCode,
    season,
    roster: rows.map((charge) => ({ sourceUrl: url, charge })),
    capHolds: [],
    totals: {
      activeSalary,
      capHit,
      guaranteedSalary,
      deadCapTotal: 140771,
      capHoldsTotal: 0,
      totalSalary: capHit,
      capSpace: 164961000 - capHit,
      firstApronRoom: 209015000 - capHit,
      secondApronRoom: 221686000 - capHit,
      luxuryTaxLine: 200428000,
      firstApronLine: 209015000,
      secondApronLine: 221686000,
    },
  } as unknown as Awaited<
    ReturnType<
      typeof import('../../team-scrape/team-data/scripts/parse_team').parseTeamHtml
    >
  >;
}
describe('refresh roster charges', () => {
  it('keeps rookie Two-Way pay separate from both the cap and standard roster', async () => {
    const doc = await parsePlayer(
      '<h5>Current Contract</h5><div><h6 class="sw_playerContract__title">Rookie Contract</h6>Signing Team: BKN Signing Method: Two-Way Signing Date: August 7, 2026</div>',
      {
        teamCode: 'BKN',
        playerId: 'test',
        sourceUrl: url,
        asOf: new Date('2026-12-22'),
      }
    );
    expect(doc.contract).toMatchObject({
      contractType: 'TWO-WAY',
      isRookieScale: false,
    });
    const p = page('BKN', [
      { salary: 444785, guaranteed: 0, capHit: 444785, twoWay: true },
    ]);
    const contract = {
      ...doc.contract,
      salariesByYear: [{ season, salary: 444785, capHit: 444785 }],
    };
    reconcileRosterCharges(new Map([['BKN', p]]), []);
    reconcilePlayerCharge(p.roster[0], { contract }, season);
    expect(p.totals).toMatchObject({
      totalSalary: 140771,
      activeSalary: 0,
      twoWayCount: 1,
      rosterCount: 0,
    });
    expect(contract.salariesByYear[0]).toMatchObject({
      salary: 444785,
      capHit: 0,
    });
    expect(() =>
      reconcilePlayerCharge(
        p.roster[0],
        { contract: { ...contract, contractType: 'VETERAN CONTRACT' } },
        season
      )
    ).toThrow('classification');
  });
  it('reconciles only a checked signing and retains prior dead money on the reporting team', () => {
    const teams = new Set(['IND']);
    const checks = activeSigningChecks(facts, moves, teams);
    expect(teams.has('LAC')).toBe(true);
    const from = page('LAC', [charge]),
      to = page('IND', []);
    const verified = reconcileRosterCharges(
      new Map([
        ['LAC', from],
        ['IND', to],
      ]),
      checks
    );
    // C05.2, C13.23: 113 of 174 days at the two-YOS minimum, not four-YOS pay.
    expect(to.totals.capHit).toBe(140771 + Math.round((2449421 * 113) / 174));
    expect(from.totals.capHit).toBe(140771);
    expect(from.roster).toHaveLength(0);
    const contract = {
      signingTeam: 'LAC',
      signedUsing: 'Minimum Salary Exception',
      signingDate: check.date,
      salariesByYear: [
        { season, salary: 1705149, guaranteedAmount: 1705149, capHit: 1590716 },
      ],
    };
    reconcilePlayerCharge(
      to.roster[0],
      { teamCode: 'IND', playerId: 'sample_guard', contract },
      season,
      verified.get(url)
    );
    expect(contract.signingTeam).toBe('IND');
    expect(() =>
      reconcilePlayerCharge(
        to.roster[0],
        {
          teamCode: 'IND',
          playerId: 'sample_guard',
          contract: { ...contract, signingDate: '2026-12-21' },
        },
        season,
        verified.get(url)
      )
    ).toThrow('Inconsistent signing');
    expect(() =>
      reconcileRosterCharges(
        new Map([
          ['IND', page('IND', [{ ...charge, capHit: 1 }])],
          ['LAC', page('LAC', [])],
        ]),
        checks
      )
    ).toThrow('minimum');
    expect(
      activeSigningChecks(
        facts,
        [...moves, { ...moves[0], date: '2026-12-21', kind: 'waived' }],
        teams
      )
    ).toEqual([]);
    expect(() => activeSigningChecks(facts, [], teams)).toThrow('corroborate');
    expect(() =>
      activeSigningChecks(facts, [...moves, ...moves], teams)
    ).toThrow('corroborate');
  });
  it('rejects a fourth Two-Way even when no salary is counted', () => {
    const p = page(
      'TOR',
      Array(4).fill({ ...charge, twoWay: true, capHit: 0 })
    );
    expect(() => reconcileRosterCharges(new Map([['TOR', p]]), [])).toThrow(
      'more than three'
    );
  });
  it('refuses mismatched page totals and a non-minimum even with roster evidence', () => {
    const checks = activeSigningChecks(facts, moves, new Set(['IND']));
    const p = page('LAC', [charge]);
    p.totals.totalSalary!++;
    expect(() => reconcileRosterCharges(new Map([['LAC', p]]), [])).toThrow(
      'reconcile'
    );
    expect(() =>
      reconcileRosterCharges(
        new Map([
          ['LAC', page('LAC', [{ ...charge, capHit: 1 }])],
          ['IND', page('IND', [])],
        ]),
        checks
      )
    ).toThrow('minimum');
  });
});

describe('later changes on a team page', () => {
  const id = 'sample_guard';
  const team = {
    players: [{ id }],
    totals: { guaranteedSalary: charge.guaranteed },
    deadCap: [
      {
        amountByYear: [
          { season, amount: 140771 },
          { season: '2027-28', amount: 12 },
        ],
      },
    ],
  };
  const retained = new Map([
    [
      id,
      {
        source: { playerPageUrl: url },
        contract: {
          signingDate: 'December 20, 2026',
          contractType: 'VETERAN CONTRACT',
          salariesByYear: [
            {
              season,
              salary: charge.salary,
              capHit: charge.capHit,
              guaranteedAmount: charge.guaranteed,
            },
          ],
        },
      },
    ],
  ]);
  it('keeps matching reports even when a reviewed correction changed the book', () => {
    const adjusted = {
      ...team,
      totals: { guaranteedSalary: 123 },
      players: [
        { id, contract: { salariesByYear: [{ season, salary: 123 }] } },
      ],
    };
    expect(changedTeamCharges(page('IND', [charge]), adjusted, retained)).toBe(
      false
    );
  });
  it.each(['salary', 'capHit', 'guaranteed'] as const)(
    'detects a late %s correction with the same roster',
    (field) => {
      const revised = { ...charge, [field]: charge[field] + 1 };
      expect(changedTeamCharges(page('IND', [revised]), team, retained)).toBe(
        true
      );
    }
  );
  it('picks up the earned pay of a short contract already off the roster', () => {
    const old = { ...team, deadCap: [] };
    expect(changedTeamCharges(page('IND', [charge]), old, retained)).toBe(true);
  });
  it('does not accept a player change on a charge-only recheck', () => {
    const p = page('IND', [charge]);
    p.roster[0].sourceUrl += '-other';
    expect(() => changedTeamCharges(p, team, retained)).toThrow(
      /unmatched roster/
    );
    expect(() => changedTeamCharges(p, team, new Map())).toThrow(
      /ambiguous retained/
    );
  });
  it('requires the NBA Ten-Day signing, recorded date and former team charge before removing a player', () => {
    const p = page('IND', []);
    p.deadCap = [
      { sourceUrl: url, amountByYear: [{ season, amount: 140771 }] },
    ] as typeof p.deadCap;
    const signed = { ...moves[0], contract: '10-day' as const };
    const check = (move: typeof signed) =>
      changedTeamCharges(p, team, retained, new Map([[id, move]]));
    expect(() => changedTeamCharges(p, team, retained)).toThrow(
      /unexplained roster departure/
    );
    expect(() => check({ ...signed, team: 'BOS' })).toThrow(/unexplained/);
    expect(() => check({ ...signed, date: '2026-12-21' })).toThrow(
      /unexplained/
    );
    expect(check(signed)).toBe(true);
    p.deadCap = [];
    expect(() => check(signed)).toThrow(/unexplained/);
  });
});

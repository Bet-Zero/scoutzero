import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  STARTING_WORLD_ID,
  buildStartingRights,
  serviceSeasons,
  type HoldRightsPlayer,
} from '../../scripts/architect/startingRights.ts';
import { withWorldRightsLedger } from '../../functions/src/architect/startingWorldDocuments.ts';
import { projectRightsStateAsOf } from '../../src/features/architect/utils/rightsHistory/index.ts';

const source = (id: string) => ({
  sourceId: id,
  sourceVersion: 1,
  authority: 'official' as const,
  artifact: 'test',
  field: id,
  effectiveFrom: '2026-07-01',
  effectiveThrough: '2027-06-30',
  recordStatus: 'current' as const,
  supersedesSourceVersion: null,
});
const credited = (player: HoldRightsPlayer) =>
  serviceSeasons(player, 2027, source).map((row) =>
    row.serviceStatus === 'credited' ? `${row.salaryCapYear}:${row.creditedTeamId}:${row.continuityRoute}` : `${row.salaryCapYear}:-`
  );

test('rights follow trades back, including two trades in one offseason', () => {
  assert.deepEqual(
    credited({
      playerId: 'olynyk',
      holdTeam: 'SAS',
      nbaId: 1,
      teamSeasons: { '2023-24': ['UTA', 'TOR'], '2024-25': ['TOR', 'NOP'], '2025-26': ['SAS'] },
      transactions: [
        { date: '2024-02-08', kind: 'traded', fromTeam: 'UTA', team: 'TOR' },
        { date: '2025-02-06', kind: 'traded', fromTeam: 'TOR', team: 'NOP' },
        { date: '2025-07-06', kind: 'traded', fromTeam: 'NOP', team: 'WAS' },
        { date: '2025-07-09', kind: 'traded', fromTeam: 'WAS', team: 'SAS' },
      ],
    }),
    ['2026:SAS:same-team', '2025:NOP:trade-assignment', '2024:TOR:trade-assignment']
  );
});

test('re-signing with the same team keeps the chain; signing from another team ends it', () => {
  // Signed with PHI mid-2023-24 after another team; re-signed with PHI in 2024.
  assert.deepEqual(
    credited({
      playerId: 'lowry',
      holdTeam: 'PHI',
      nbaId: 2,
      teamSeasons: { '2023-24': ['MIA', 'PHI'], '2024-25': ['PHI'], '2025-26': ['PHI'] },
      transactions: [
        { date: '2024-02-13', kind: 'signed', team: 'PHI' },
        { date: '2024-07-12', kind: 'signed', team: 'PHI' },
      ],
    }),
    ['2026:PHI:same-team', '2025:PHI:same-team', '2024:PHI:same-team']
  );
  // Signed with SAS in 2024-25 coming from OKC: 2023-24 is not credited.
  assert.deepEqual(
    credited({
      playerId: 'biyombo',
      holdTeam: 'SAS',
      nbaId: 3,
      teamSeasons: { '2023-24': ['MEM', 'OKC'], '2024-25': ['SAS'], '2025-26': ['SAS'] },
      transactions: [{ date: '2025-02-09', kind: 'signed', team: 'SAS' }],
    }),
    ['2026:SAS:same-team', '2025:SAS:same-team', '2024:-']
  );
});

test('a waiver followed by a fresh same-team signing restarts Bird service', () => {
  const earlier: HoldRightsPlayer = {
    playerId: 'returning',
    holdTeam: 'TOR',
    nbaId: 9,
    teamSeasons: { '2023-24': ['TOR'], '2024-25': ['TOR'], '2025-26': ['TOR'] },
    transactions: [
      {date: '2025-10-18', kind: 'signed', team: 'TOR'},
      {date: '2025-10-16', kind: 'waived', team: 'TOR'},
      {date: '2026-04-11', kind: 'converted-to-standard', team: 'TOR'},
    ],
  };
  assert.deepEqual(credited(earlier), ['2026:TOR:same-team', '2025:-', '2024:-']);
  assert.deepEqual(credited({...earlier, transactions: [
    {date: '2024-10-16', kind: 'waived', team: 'TOR'},
    {date: '2024-10-18', kind: 'claimed', team: 'TOR'},
    {date: '2025-10-18', kind: 're-signed', team: 'TOR'},
  ]}), ['2026:TOR:same-team', '2025:TOR:same-team', '2024:-']);
});

const terms = (overrides: Record<string, unknown>) => ({
  contractType: 'VETERAN CONTRACT',
  contractLength: 1,
  signedUsing: 'Minimum Salary Exception',
  isRookieScale: false,
  freeAgency: { type: 'UFA' },
  salaries: [{ season: '2025-26', salary: 3_634_153 }],
  ...overrides,
});
const june5 = {
  records: [
    { playerId: 'vet', contractId: 'c-vet', contractVersion: 1, resultingState: { terms: terms({}) } },
    { playerId: 'rfa', contractId: 'c-rfa', contractVersion: 1, resultingState: { terms: terms({ freeAgency: { type: 'RFA' } }) } },
    { playerId: 'twoway', contractId: 'c-2w', contractVersion: 1, resultingState: { terms: terms({ contractType: 'TWO-WAY' }) } },
    { playerId: 'longer', contractId: 'c-l', contractVersion: 1, resultingState: { terms: terms({ salaries: [{ season: '2026-27', salary: 1 }] }) } },
  ],
};
const player = (playerId: string): HoldRightsPlayer => ({
  playerId,
  holdTeam: 'HOU',
  nbaId: 9,
  regularSeasonCount: 18,
  teamSeasons: { '2023-24': ['HOU'], '2024-25': ['HOU'], '2025-26': ['HOU'] },
  transactions: [],
});
const financial = {
  seasonId: '2026-27',
  teams: {
    HOU: {
      capHolds: ['vet', 'rfa', 'twoway', 'longer', 'unknown'].map((playerId) => ({
        playerId,
        season: '2026-27',
        amount: 1,
      })),
    },
  },
};

test('builds a governed hold for a one-season minimum veteran; skips what it cannot govern', () => {
  const built = buildStartingRights({
    financial,
    holdRights: { throughDate: '2026-11-14', throughSeason: '2025-26', players: ['vet', 'rfa', 'twoway', 'longer'].map(player) },
    june5Release: june5,
    yearsOfService: new Map(),
    salaryCap: 164_961_000,
  });
  assert.deepEqual(built.established, [{ team: 'HOU', playerId: 'vet', birdType: 'Full Bird' }]);
  assert.deepEqual(
    built.skipped.map((entry) => `${entry.playerId}: ${entry.reason}`),
    [
      'rfa: restricted free agent: amount needs Qualifying Offer authority (CBA2-C01.7)',
      'twoway: last contract was a Two-Way contract',
      'longer: last contract ends 2026-27, not 2025-26',
      'unknown: no collected facts',
    ]
  );
  const ledger = built.ledgers.HOU;
  assert.equal(ledger.worldId, STARTING_WORLD_ID);
  // The assumed $0 bonuses are marked as assumptions.
  const assumed = ledger.events[0].eventKind === 'rights-established'
    ? ledger.events[0].amountRecords.filter((record) => record.source.authority === 'projected').map((record) => record.kind)
    : [];
  assert.deepEqual(assumed, ['prior-signing-bonus-allocation', 'earned-performance-bonuses']);

  // World creation names the ledger's World; the hold then projects exactly:
  // a one-season minimum contract's amount is the lesser of the applicable
  // minimum (10+ years) and the two-years-of-service minimum.
  const team = withWorldRightsLedger({ rightsLedger: ledger }, 'world-1') as { rightsLedger: typeof ledger };
  assert.equal(team.rightsLedger.worldId, 'world-1');
  assert.ok(team.rightsLedger.events.every((event) => event.worldId === 'world-1'));
  const projected = projectRightsStateAsOf({
    ledger: team.rightsLedger,
    worldId: 'world-1',
    teamId: 'HOU',
    playerId: 'vet',
    asOfDate: '2026-11-14',
    salaryCapYear: 2027,
  });
  assert.equal(projected.status, 'available', projected.reasons.join(' '));
  assert.equal(projected.birdType, 'Full Bird');
  assert.equal(projected.freeAgentAmount, 2_449_421);
  // A ledger that already names a World is left alone.
  assert.equal(withWorldRightsLedger(team as never, 'world-2'), team);
});

// Confirm the actual retained June contracts still match the later outcomes.
// The current minimum schedule gives $2,185,116 at one year of service and
// caps a prior-minimum hold at the two-year figure of $2,449,421 (C01.5).
const data = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const retained = data('server/assets/contract-source-releases/salaryswish-retained-2026-06-05-v1.json');
const collected = data('scripts/architect/data/nba-hold-rights-2026-11-14.json');
const service = data('scripts/architect/data/nba-years-of-service-2026-11-14.json');

function expiryInput(playerId: string, amount: number) {
  const fact: HoldRightsPlayer = structuredClone(
    collected.players.find((row: HoldRightsPlayer) => row.playerId === playerId)
  );
  const years = service.players.find((row: {playerId: string}) => row.playerId === playerId);
  const hold = {playerId, season: '2026-27', amount, isSigned: false, type: 'FA Cap Hold'};
  const team = {capHolds: [hold], roster: [] as (string | {player_id: string})[]};
  return {
    financial: {seasonId: '2026-27', asOf: '2026-12-22', teams: {[fact.holdTeam]: team}},
    june5Release: {records: structuredClone(
      retained.records.filter((row: {playerId: string}) => row.playerId === playerId)
    )},
    holdRights: {throughDate: collected.throughDate, throughSeason: collected.throughSeason, players: [fact]},
    yearsOfService: new Map<string, number>([[playerId, years.yearsOfService]]),
    salaryCap: 164_961_000,
  };
}

test('confirmed unrestricted expiries use the last actual minimum season and current service', () => {
  for (const [team, playerId, salary, expected, birdType] of [
    ['ATL', 'keaton_wallace', 2_296_274, 2_449_421, 'Early Bird'],
    ['TOR', 'aj_lawson', 27_343, 2_449_421, 'Non-Bird'],
    ['BOS', 'max_shulga', 212_145, 2_185_116, 'Non-Bird'],
    ['SAC', 'killian_hayes', 444_658, 2_449_421, 'Non-Bird'],
  ] as const) {
    const args = expiryInput(playerId, expected);
    const unchanged = structuredClone(args);
    const result = buildStartingRights(args);
    assert.deepEqual(args, unchanged);
    assert.deepEqual(result.skipped, []);
    const ledger = result.ledgers[team];
    const event = ledger.events[0];
    assert.ok(event.eventKind === 'rights-established');
    assert.equal(event.priorContract.source.field, 'reviewedExpiry');
    assert.equal(event.freeAgentStatus, 'UFA');
    assert.equal(event.recordedAt.slice(0, 10), '2026-12-22');
    assert.equal(event.amountRecords.find((row) => row.kind === 'prior-regular-salary')?.amount, salary);
    const projected = projectRightsStateAsOf({
      ledger, teamId: team, playerId, worldId: STARTING_WORLD_ID,
      asOfDate: '2026-12-22', salaryCapYear: 2027,
    });
    assert.equal(projected.status, 'available', projected.reasons.join(' '));
    assert.equal(projected.freeAgentAmount, expected);
    assert.equal(projected.birdType, birdType);

    delete args.holdRights.players[0].reviewedExpiry;
    assert.equal(buildStartingRights(args).established.length, 0, 'a matching price is insufficient');
  }
});

test('incomplete or contradictory evidence cannot resolve a hold', () => {
  type Input = ReturnType<typeof expiryInput>;
  const changes: Record<string, (input: Input) => void> = {
    'earlier snapshot': ({financial}) => { financial.asOf = '2026-11-14'; },
    'different contract': ({holdRights}) => { holdRights.players[0].reviewedExpiry!.finalSalary++; },
    'wrong team': ({june5Release}) => { june5Release.records[0].teamId = 'ATL'; },
    'later signing': ({holdRights}) => {
      holdRights.players[0].transactions!.push({kind: 'signed', date: '2026-11-01', team: 'TOR'});
    },
    'two histories': ({june5Release}) => { june5Release.records.push(june5Release.records[0]); },
    'active elsewhere': ({financial}) => {
      financial.teams.TOR = {roster: [{player_id: 'max_shulga'}], capHolds: []};
    },
    'string roster elsewhere': ({financial}) => {
      financial.teams.TOR = {roster: ['max_shulga'], capHolds: []};
    },
    'out-of-order signing': ({holdRights}) => {
      holdRights.players[0].transactions!.unshift({kind: 'signed', date: '2026-11-01', team: 'TOR'});
    },
    'inactive hold': ({financial}) => { Object.assign(financial.teams.BOS.capHolds[0], {active: false}); },
    'wrong hold amount': ({financial}) => { financial.teams.BOS.capHolds[0].amount++; },
    'restricted hold': ({financial}) => { financial.teams.BOS.capHolds[0].type = 'RFA'; },
    'not a minimum': ({june5Release}) => {
      june5Release.records[0].resultingState.terms.signedUsing = 'Room Exception';
    },
    'decline date missing': ({holdRights}) => {
      delete holdRights.players[0].reviewedExpiry!.teamOptionDeclineReportedOn;
    },
    'option exercised': ({june5Release}) => {
      june5Release.records[0].resultingState.terms.salaries[1].optionUsed = true;
    },
    'guaranteed second year': ({june5Release}) => {
      june5Release.records[0].resultingState.terms.salaries[1].guaranteedAmount = 1;
    },
    'no service': ({yearsOfService}) => { yearsOfService.clear(); },
  };
  for (const [reason, change] of Object.entries(changes)) {
    const args = expiryInput('max_shulga', 2_185_116);
    change(args);
    assert.equal(buildStartingRights(args).established.length, 0, reason);
  }
  const rfa = expiryInput('keaton_wallace', 2_449_421);
  rfa.holdRights.players[0].reviewedExpiry!.status = 'UFA (Decl. Opt.)';
  assert.equal(buildStartingRights(rfa).established.length, 0);
  const twoWay = expiryInput('wendell_moore_jr', 2_185_116);
  assert.equal(buildStartingRights(twoWay).established.length, 0);
});

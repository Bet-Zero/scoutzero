import assert from 'node:assert/strict';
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

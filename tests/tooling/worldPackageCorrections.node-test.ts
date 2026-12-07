import assert from 'node:assert/strict';
import test from 'node:test';
import {
  correctWorldFinancialPackage,
  playersWithLastSeasonContract,
  withoutStaleCapHolds,
  withRosteredYearsOfService,
} from '../../scripts/architect/worldPackageCorrections.ts';

const mle = (totalAmount: number) => ({
  type: 'Non-Taxpayer',
  totalAmount,
  usedAmount: 0,
  remainingAmount: totalAmount,
});

const pkg = () => ({
  seasonId: '2026-27',
  teams: {
    BKN: {
      exceptions: { mle: mle(9_366_000), tpe: [] },
      baseline: { exceptions: { mle: mle(9_366_000), tpe: [] } },
      activeContracts: [
        { player_id: 'rookie', yearsOfService: null },
        { player_id: 'vet', yearsOfService: 7 },
      ],
    },
    BOS: {
      exceptions: { mle: mle(15_044_000) },
      activeContracts: [{ player_id: 'same', yearsOfService: 4 }],
    },
  },
});

const records = [
  { playerId: 'rookie', yearsOfService: 0, status: 'drafted-this-season' },
  { playerId: 'vet', yearsOfService: null, status: 'salary-site-below-nba-floor' },
  { playerId: 'same', yearsOfService: 4, status: 'nba-and-salary-site-agree' },
];

test('rostered years of service come from the file, with each change listed', () => {
  const { financial, changes } = withRosteredYearsOfService(pkg(), records);
  const teams = financial.teams as Record<string, { activeContracts: { yearsOfService: unknown }[] }>;
  assert.deepEqual(
    teams.BKN.activeContracts.map((c) => c.yearsOfService),
    [0, null]
  );
  assert.equal(teams.BOS.activeContracts[0].yearsOfService, 4);
  assert.deepEqual(
    changes.map((c) => `${c.playerId}:${String(c.from)}->${String(c.to)}`),
    ['rookie:null->0', 'vet:7->null']
  );
});

test('a rostered player missing from the file stops the build', () => {
  assert.throws(
    () => withRosteredYearsOfService(pkg(), records.slice(1)),
    /rookie is not in the years-of-service file/
  );
});

test('both corrections: Mid-Level slot by amount (live and baseline) and years of service', () => {
  const { financial, mleMoved, yearsOfServiceChanges } = correctWorldFinancialPackage(
    pkg(),
    records
  );
  const teams = financial.teams as Record<string, Record<string, any>>;
  assert.equal(teams.BKN.exceptions.mle, undefined);
  assert.equal(teams.BKN.exceptions.room.type, 'Room');
  assert.equal(teams.BKN.baseline.exceptions.room.type, 'Room');
  assert.equal(teams.BOS.exceptions.mle.type, 'Non-Taxpayer');
  assert.deepEqual(mleMoved.map((m) => `${m.team}:${m.slot}`), ['BKN:room']);
  assert.equal(yearsOfServiceChanges.length, 2);
});

test('current-Season cap holds without a contract last Season are dropped; total salary (not cap space) adjusted', () => {
  const hold = (playerId: string, season: string, amount: number) => ({ playerId, season, amount });
  const financial = {
    seasonId: '2026-27',
    teams: {
      ATL: {
        capHolds: [hold('recent', '2026-27', 10), hold('retired', '2026-27', 3), hold('retired', '2027-28', 7)],
        totals: { totalSalary: 100, capSpace: -5 },
        baseline: { capHolds: [hold('retired', '2026-27', 3)], totals: { totalSalary: 100, capSpace: -5 } },
      },
    },
  };
  const june5 = {
    records: [
      { playerId: 'recent', resultingState: { terms: { salaries: [{ season: '2025-26' }] } } },
      { playerId: 'retired', resultingState: { terms: { salaries: [{ season: '2015-16' }] } } },
    ],
  };
  const last = playersWithLastSeasonContract(june5, '2026-27');
  assert.deepEqual([...last], ['recent']);
  const { financial: next, dropped } = withoutStaleCapHolds(financial, last);
  const atl = (next.teams as Record<string, any>).ATL;
  // A later Season's hold for the same player stays.
  assert.deepEqual(atl.capHolds.map((h: any) => `${h.playerId}:${h.season}`), ['recent:2026-27', 'retired:2027-28']);
  assert.deepEqual(atl.totals, { totalSalary: 97, capSpace: -5 });
  assert.deepEqual(atl.baseline.capHolds, []);
  assert.deepEqual(atl.baseline.totals, { totalSalary: 97, capSpace: -5 });
  assert.deepEqual(dropped, [{ team: 'ATL', playerId: 'retired', amount: 3 }]);
  assert.throws(() => playersWithLastSeasonContract({ records: [] }, '2026-27'), /no 2025-26 contracts/);
});

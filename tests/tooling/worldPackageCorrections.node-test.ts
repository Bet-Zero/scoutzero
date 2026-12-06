import assert from 'node:assert/strict';
import test from 'node:test';
import {
  correctWorldFinancialPackage,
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

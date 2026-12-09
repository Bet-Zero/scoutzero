import assert from 'node:assert/strict';
import test from 'node:test';
import { nbaStatsSource } from '../../scripts/architect/startingDataRefresh.ts';

test('after the first stats.nba.com failure, no more calls are made in the run', async () => {
  const stats = nbaStatsSource();
  let calls = 0;
  const failing = async () => {
    calls += 1;
    throw new Error('timeout');
  };
  assert.equal(await stats.attempt(failing), null);
  assert.equal(stats.down, true);
  assert.equal(await stats.attempt(async () => 'never'), null);
  assert.equal(calls, 1);
});

test('lookups answer while the service is up, and committed facts are kept', async () => {
  const stats = nbaStatsSource({ gabe_vincent: { nbaId: 1629216, regularSeasons: ['2025-26'] } });
  assert.equal(await stats.attempt(async () => 7), 7);
  assert.equal(stats.down, false);
  assert.deepEqual(stats.facts.gabe_vincent?.regularSeasons, ['2025-26']);
});

test('committed facts that complete a player missing NBA history make a run refresh; complete ones do not', async () => {
  const { playersFactsCanComplete } = await import('../../scripts/architect/startingDataRefresh.ts');
  const financial = {
    teams: { ATL: { players: [{ id: 'has_history' }, { id: 'outage_hit' }, { id: 'no_facts' }] } },
    contractRelease: { artifact: JSON.stringify({ supplements: { playerHistories: [{ playerId: 'has_history' }] } }) },
  };
  const full = { nbaId: 1, regularSeasons: [], awards: [], teamSeasons: {} };
  assert.deepEqual(playersFactsCanComplete(financial, { has_history: full, outage_hit: full }), ['outage_hit']);
  // Facts without teams by season cannot complete him.
  assert.deepEqual(playersFactsCanComplete(financial, { outage_hit: { nbaId: 1, awards: [] } }), []);
});

test('with stats.nba.com down, a new player is still identified from his move-feed row, whatever the name case', async () => {
  const { yearsOfServiceForNewPlayers } = await import('../../scripts/architect/startingDataRefresh.ts');
  const stats = nbaStatsSource();
  await stats.attempt(async () => {
    throw new Error('timeout');
  });
  const [record] = await yearsOfServiceForNewPlayers({
    financial: { teams: { WAS: { players: [{ id: 'john_ukomadu', displayName: 'JOHN UKOMADU', bio: {} }] } } },
    known: new Set(),
    knownNbaIds: {},
    throughSeason: '2025-26',
    rows: [
      {
        Transaction_Type: 'Signing',
        TRANSACTION_DATE: '2026-12-08T00:00:00',
        TRANSACTION_DESCRIPTION: 'Washington Wizards signed forward John Ukomadu to a Two-Way Contract.',
        TEAM_ID: 1610612764,
        PLAYER_ID: 1642578,
      },
    ],
    stats,
  });
  assert.equal(record.nbaId, 1642578);
});

test('two different NBA IDs under one name in the move feed give no match', async () => {
  const { yearsOfServiceForNewPlayers } = await import('../../scripts/architect/startingDataRefresh.ts');
  const stats = nbaStatsSource();
  await stats.attempt(async () => {
    throw new Error('timeout');
  });
  const signing = (id: number) => ({
    Transaction_Type: 'Signing',
    TRANSACTION_DATE: '2026-12-08T00:00:00',
    TRANSACTION_DESCRIPTION: 'Utah Jazz signed guard Jalen Smith to a Two-Way Contract.',
    TEAM_ID: 1610612762,
    PLAYER_ID: id,
  });
  const [record] = await yearsOfServiceForNewPlayers({
    financial: { teams: { UTA: { players: [{ id: 'jalen_smith_2', displayName: 'JALEN SMITH', bio: {} }] } } },
    known: new Set(),
    knownNbaIds: {},
    throughSeason: '2025-26',
    rows: [signing(1), signing(2)],
    stats,
  });
  assert.equal(record.nbaId, null);
});

test('facts the history builder would ignore never make a run refresh (no nightly republish)', async () => {
  const { playersFactsCanComplete } = await import('../../scripts/architect/startingDataRefresh.ts');
  const financial = {
    teams: { ATL: { players: [{ id: 'in_history_file' }, { id: 'other_id' }, { id: 'due' }] } },
    contractRelease: { artifact: JSON.stringify({ supplements: { playerHistories: [] } }) },
  };
  const full = (nbaId: number) => ({ nbaId, regularSeasons: [], awards: [], teamSeasons: {} });
  assert.deepEqual(
    playersFactsCanComplete(
      financial,
      { in_history_file: full(1), other_id: full(2), due: full(3) },
      { historyFilePlayers: new Set(['in_history_file']), nbaIdOf: new Map([['other_id', 99], ['due', 3]]) }
    ),
    ['due']
  );
});

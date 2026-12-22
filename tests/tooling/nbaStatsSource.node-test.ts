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

test('with no new moves a run stops, unless a push asks it to rebuild', async () => {
  const { refreshFromMoves } = await import('../../scripts/architect/startingDataRefresh.ts');
  // A full feed of moves dated well before the data, so none is new.
  const rows = Array.from({ length: 1000 }, (_, index) => ({
    TRANSACTION_DATE: '2025-07-01T00:00:00',
    Transaction_Type: 'Signing',
    TRANSACTION_DESCRIPTION: `Old move ${index}`,
    TEAM_ID: 0,
    PLAYER_ID: index + 1,
  }));
  const financial = {
    asOf: '2026-12-12T04:00:00.000Z',
    seasonId: '2026-27',
    teams: {},
    // Dated after the run, so a run that goes on stops at the team rebuild's first check.
    contractRelease: {
      artifact: JSON.stringify({ effectiveAt: '2099-01-01T00:00:00.000Z', observations: [], supplements: { playerHistories: [] } }),
    },
  };
  const fetched: string[] = [];
  const args = {
    financial,
    draftBytes: Buffer.from(JSON.stringify({ asOf: '2026-12-12T04:00:00.000Z', assumptions: [] })),
    feedText: JSON.stringify({ NBA_Player_Movement: { rows } }),
    asOf: '2026-12-12T09:00:00.000Z',
    fetchPage: async (url: string) => {
      fetched.push(url);
      return '';
    },
    yearsOfServiceFile: { throughSeason: '2025-26', players: [] },
    contractHistoryFile: { throughSeason: '2025-26', players: [] } as never,
    nbaIdsCache: {},
    june5Observations: [],
  };
  assert.equal(await refreshFromMoves(args), null);
  await assert.rejects(refreshFromMoves({ ...args, rebuild: true }), /The refresh must be later than the current data/);
  assert.deepEqual(fetched, []);
});

test('new-player service counts use games and complete transaction windows, including camp waivers', async () => {
  const { yearsOfServiceForNewPlayers } = await import('../../scripts/architect/startingDataRefresh.ts');
  const throughSeason = '2016-17';
  const gameDays = {
    firstGameDays: { '2015-16': '2015-10-27', '2016-17': '2016-10-25' },
    lastGameDays: { '2015-16': '2016-04-13', '2016-17': '2017-04-12' },
  };
  const move = (id: number, date: string, kind = 'Signing') => ({
    Transaction_Type: kind,
    TRANSACTION_DATE: date + 'T00:00:00',
    TRANSACTION_DESCRIPTION: 'NBA transaction',
    TEAM_ID: 1610612764,
    PLAYER_ID: id,
  });
  const rows = [
    move(99, '2015-07-01'),
    move(99, '2016-03-10'),
    move(1, '2016-10-24', 'Waive'),
    move(1, '2017-12-19'),
    move(2, '2016-10-25', 'Waive'),
    move(3, '2017-04-12'),
    move(4, '2017-04-12'),
  ];
  const stats = nbaStatsSource(Object.fromEntries(
    [1, 2, 3, 4, 5, 6].map((nbaId) => [String(nbaId), {
      nbaId, regularSeasons: nbaId === 4 ? ['2016-17'] : nbaId === 6 ? ['2014-15'] : [],
    }])
  ));
  const args = {
    financial: { teams: { WAS: { players: [1, 2, 3, 4, 5, 6].map(id => ({ id: String(id) })) } } },
    known: new Set<string>(), knownNbaIds: {}, throughSeason, throughDate: '2017-12-19',
    gameDays, rows, stats,
  };
  const records = await yearsOfServiceForNewPlayers(args);
  assert.deepEqual(records.map(r => r.yearsOfService), [0, null, null, 1, null, null]);
  assert.equal(records[0].status, 'nba-every-possible-season');
  for (const incomplete of [
    { rows: rows.slice(1) },
    { throughDate: '2017-04-11' },
    { rows: rows.filter(row => row.TRANSACTION_DATE < '2017-04-01') },
    { rows: rows.filter(row => row.TRANSACTION_DATE < '2016-10-25' || row.TRANSACTION_DATE > '2017-04-13') },
    { rows: rows.filter(row => !row.TRANSACTION_DATE.startsWith('2016-03-10')) },
    { gameDays: { ...gameDays, lastGameDays: { '2016-17': '2017-04-12' } } },
    { gameDays: { ...gameDays, firstGameDays: { ...gameDays.firstGameDays, '2016-17': '2016-02-31' } } },
  ]) {
    const [record] = await yearsOfServiceForNewPlayers({ ...args, ...incomplete });
    assert.equal(record.yearsOfService, null);
  }
});

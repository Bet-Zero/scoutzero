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

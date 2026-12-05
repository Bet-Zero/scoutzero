import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decideYearsOfService,
  matchNbaId,
  nameKey,
} from '../../scripts/architect/nbaYearsOfService.ts';

test('one rule for every player: agree, or 10+, else null with the reason', () => {
  assert.deepEqual(decideYearsOfService({ nbaSeasons: 8, salarySiteCount: 8 }), {
    yearsOfService: 8,
    status: 'nba-and-salary-site-agree',
  });
  // The June 5 value cut the second digit: Chris Paul read as 3.
  assert.deepEqual(decideYearsOfService({ nbaSeasons: 21, salarySiteCount: 3 }), {
    yearsOfService: 21,
    status: 'nba-10-plus',
  });
  // Seasons on a roster without games: the counts differ, so no guess.
  assert.deepEqual(decideYearsOfService({ nbaSeasons: 7, salarySiteCount: 9 }), {
    yearsOfService: null,
    status: 'sources-disagree',
  });
  assert.deepEqual(decideYearsOfService({ nbaSeasons: 1, salarySiteCount: null }), {
    yearsOfService: null,
    status: 'no-salary-site-count',
  });
  assert.deepEqual(
    decideYearsOfService({ nbaSeasons: null, salarySiteCount: 4, status: 'not-in-nba-index' }),
    { yearsOfService: null, status: 'not-in-nba-index' }
  );
});

test('NBA IDs: a known ID wins, a unique name matches, ambiguity returns null', () => {
  const index = [
    { nbaId: 1, name: 'Bruce Brown', fromYear: 2018, toYear: 2025 },
    { nbaId: 2, name: 'Tony Mitchell', fromYear: 2013, toYear: 2013 },
    { nbaId: 3, name: 'Tony Mitchell', fromYear: 2013, toYear: 2013 },
    { nbaId: 4, name: 'Nikola Jokić', fromYear: 2015, toYear: 2026 },
  ];
  assert.equal(matchNbaId({ displayName: 'Bruce Brown' }, index, 99), 99);
  assert.equal(matchNbaId({ displayName: 'Bruce Brown Jr.' }, index), 1);
  assert.equal(matchNbaId({ displayName: 'Nikola Jokic' }, index), 4);
  assert.equal(matchNbaId({ displayName: 'Tony Mitchell', draftYear: '2013' }, index), null);
  assert.equal(matchNbaId({ displayName: 'Nobody Here' }, index), null);
  assert.equal(nameKey("D'Angelo Russell"), 'd angelo russell');
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decideYearsOfService,
  matchNbaId,
  nameKey,
} from '../../scripts/architect/nbaYearsOfService.ts';

test('one rule for every player', () => {
  assert.deepEqual(decideYearsOfService({ nbaSeasons: 8, salarySiteCount: 8 }), {
    yearsOfService: 8,
    status: 'nba-and-salary-site-agree',
  });
  // The June 5 value cut the second digit: Chris Paul read as 3.
  assert.deepEqual(decideYearsOfService({ nbaSeasons: 21, salarySiteCount: 3 }), {
    yearsOfService: 21,
    status: 'nba-10-plus',
  });
  // Seasons on a roster without games: the NBA list is a floor, and the
  // salary site counts them (Lonzo Ball: 7 played, 9 years).
  assert.deepEqual(decideYearsOfService({ nbaSeasons: 7, salarySiteCount: 9 }), {
    yearsOfService: 9,
    status: 'salary-site-above-nba-floor',
  });
  // A veteran's injured seasons count too: Damian Lillard played 13, has 14.
  assert.deepEqual(decideYearsOfService({ nbaSeasons: 13, salarySiteCount: 14 }), {
    yearsOfService: 14,
    status: 'salary-site-above-nba-floor',
  });
  // A count below the NBA floor cannot be right: no guess.
  assert.deepEqual(decideYearsOfService({ nbaSeasons: 8, salarySiteCount: 7 }), {
    yearsOfService: null,
    status: 'salary-site-below-nba-floor',
  });
  // A player drafted this season with no NBA seasons has none.
  assert.deepEqual(
    decideYearsOfService({ nbaSeasons: 0, salarySiteCount: null, draftedThisSeason: true }),
    { yearsOfService: 0, status: 'drafted-this-season' }
  );
  // A two-way-only career without a salary-site count waits for a rules call.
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
  assert.equal(nameKey('JAE\u2019SEAN TATE'), nameKey("Jae'Sean Tate"));
  assert.equal(nameKey('Ernest Udeh, Jr.'), nameKey('Ernest Udeh Jr.'));
});

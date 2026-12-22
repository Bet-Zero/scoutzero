import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decideYearsOfService,
  matchNbaId,
  retainedSalaryCount,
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
  // Without the NBA's contract history, a career with no salary-site count
  // stays open: a season under contract without games may count.
  assert.deepEqual(decideYearsOfService({ nbaSeasons: 1, salarySiteCount: null }), {
    yearsOfService: null,
    status: 'no-salary-site-count',
  });
  assert.deepEqual(
    decideYearsOfService({ nbaSeasons: 1, salarySiteCount: null, possibleSeasons: 2 }),
    { yearsOfService: null, status: 'no-salary-site-count' }
  );
  // Two-way seasons count (owner, 2026-12-05). Games in every season he could
  // have been on a roster make the NBA count exact: a two-way-only rookie...
  assert.deepEqual(
    decideYearsOfService({ nbaSeasons: 1, salarySiteCount: null, possibleSeasons: 1 }),
    { yearsOfService: 1, status: 'nba-every-possible-season' }
  );
  // ...an undrafted rookie whose first contract came after last season...
  assert.deepEqual(
    decideYearsOfService({ nbaSeasons: 0, salarySiteCount: null, possibleSeasons: 0 }),
    { yearsOfService: 0, status: 'nba-every-possible-season' }
  );
  // ...and Gary Trent Jr.: games in all 8 seasons since 2018, the salary site's 7 is short.
  assert.deepEqual(
    decideYearsOfService({ nbaSeasons: 8, salarySiteCount: 7, possibleSeasons: 8 }),
    { yearsOfService: 8, status: 'nba-every-possible-season' }
  );
  assert.deepEqual(
    decideYearsOfService({ nbaSeasons: null, salarySiteCount: 4, status: 'not-in-nba-index' }),
    { yearsOfService: null, status: 'not-in-nba-index' }
  );
});

test('a checked count without a game survives a same-season free-agent rebuild only', () => {
  const row = {
    nbaId: 12, group: 'free-agent', salarySiteCount: 1, salarySiteCheckedAt: '2026-12-22',
  };
  const reuse = (changes = {}, id = 12, season = '2025-26') =>
    retainedSalaryCount({ ...row, ...changes }, id, '2025-26', season);
  assert.deepEqual(reuse(), { salarySiteCount: 1, salarySiteCheckedAt: '2026-12-22' });
  assert.equal(reuse({ salarySiteCount: 0 })?.salarySiteCount, 0);
  assert.equal(reuse({ salarySiteCheckedAt: undefined }), null);
  assert.equal(reuse({ salarySiteCount: null }), null);
  assert.equal(reuse({ group: 'rostered' }), null);
  assert.equal(reuse({}, 99), null);
  assert.equal(reuse({}, 12, '2026-27'), null);
  assert.equal(decideYearsOfService({ nbaSeasons: 2, salarySiteCount: reuse()!.salarySiteCount }).yearsOfService, null);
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

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import type { MovementRow } from '../../scripts/architect/nbaContractHistory.ts';
import { movesReport, newMovesSince, reportedKeys, teamsTouchedBy } from '../../scripts/architect/nbaNewMoves.ts';

const PHX = 1610612756;
const NOP = 1610612740;
const SAC = 1610612758;
const row = (over: Partial<MovementRow>): MovementRow => ({
  Transaction_Type: 'Signing',
  TRANSACTION_DATE: '2026-11-23T00:00:00',
  TRANSACTION_DESCRIPTION: 'Sacramento Kings signed guard Gabe Vincent to a Rest-of-Season Contract.',
  TEAM_ID: SAC,
  PLAYER_ID: 1628370,
  ...over,
});
const rows: MovementRow[] = [
  row({ TRANSACTION_DATE: '2026-11-13T00:00:00', PLAYER_ID: 1 }),
  row({}),
  row({
    Transaction_Type: 'Trade',
    TRANSACTION_DATE: '2026-12-03T00:00:00',
    TRANSACTION_DESCRIPTION: 'Phoenix Suns received draft consideration from New Orleans Pelicans.',
    TEAM_ID: PHX,
    PLAYER_ID: 0,
    Additional_Sort: NOP,
  }),
  row({
    Transaction_Type: 'Waive',
    TRANSACTION_DATE: '2026-12-07T00:00:00',
    TRANSACTION_DESCRIPTION: 'Sacramento Kings waived forward Mason Plumlee.',
    PLAYER_ID: 203486,
  }),
];
const digest = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);

test('includes the data date itself: a move later that day is not in data built that morning', () => {
  const sameDay = newMovesSince([row({ TRANSACTION_DATE: '2026-11-14T00:00:00' })], '2026-11-14');
  assert.equal(sameDay.length, 1);
});

test('a trade touches both teams', () => {
  assert.deepEqual(teamsTouchedBy(newMovesSince(rows, '2026-11-14')), ['NOP', 'PHX', 'SAC']);
});

test('lists only moves from the data date on, newest first, and flags picks', () => {
  const moves = newMovesSince(rows, '2026-11-14');
  assert.deepEqual(
    moves.map((move) => [move.date, move.type, move.team, move.includesPicks]),
    [
      ['2026-12-07', 'Waive', 'SAC', false],
      ['2026-12-03', 'Trade', 'PHX', true],
      ['2026-11-23', 'Signing', 'SAC', false],
    ]
  );
  assert.throws(() => newMovesSince(rows, 'Nov 14'));
});

test('reports each move once across nights', () => {
  const moves = newMovesSince(rows, '2026-11-14');
  const first = movesReport({ moves, since: '2026-11-14', alreadyReported: new Set(), digest });
  assert.ok(first);
  assert.match(first, /\*\*3 new NBA moves\*\*/);
  assert.match(first, /draft consideration.*includes picks/);
  // The next night, the same moves plus one new signing: only the new one.
  const later = newMovesSince(
    [...rows, row({ TRANSACTION_DATE: '2026-12-08T00:00:00', PLAYER_ID: 99, TRANSACTION_DESCRIPTION: 'Sacramento Kings signed center X to a 10-Day Contract.' })],
    '2026-11-14'
  );
  const second = movesReport({ moves: later, since: '2026-11-14', alreadyReported: reportedKeys([first]), digest });
  assert.ok(second);
  assert.match(second, /\*\*1 new NBA move\*\*/);
  assert.match(second, /center X/);
  assert.doesNotMatch(second, /Plumlee/);
  assert.match(second, /4 moves in total/);
  // Nothing new: no report.
  assert.equal(
    movesReport({ moves: later, since: '2026-11-14', alreadyReported: reportedKeys([first, second]), digest }),
    null
  );
});

test('roster check: a stale page (move not shown yet) is caught; a current one passes', async () => {
  const { unreflectedMoves } = await import('../../scripts/architect/nbaNewMoves.ts');
  const PHX_ID = 1610612756;
  const NOP_ID = 1610612740;
  const moves = newMovesSince(
    [
      row({ Transaction_Type: 'Trade', TRANSACTION_DATE: '2026-12-03T00:00:00', TRANSACTION_DESCRIPTION: 'Phoenix Suns received guard Dejounte Murray from New Orleans Pelicans.', TEAM_ID: PHX_ID, PLAYER_ID: 1, Additional_Sort: NOP_ID }),
      row({ Transaction_Type: 'Waive', TRANSACTION_DATE: '2026-12-07T00:00:00', TRANSACTION_DESCRIPTION: 'Sacramento Kings waived forward Mason Plumlee.', PLAYER_ID: 2 }),
      row({ TRANSACTION_DATE: '2026-11-27T00:00:00', TRANSACTION_DESCRIPTION: 'Sacramento Kings signed center Ten Day to a 10-Day Contract.', PLAYER_ID: 3 }),
      row({ Transaction_Type: 'Trade', TRANSACTION_DATE: '2026-12-03T00:00:00', TRANSACTION_DESCRIPTION: 'Phoenix Suns received draft consideration from New Orleans Pelicans.', TEAM_ID: PHX_ID, PLAYER_ID: 0, Additional_Sort: NOP_ID }),
    ],
    '2026-11-14'
  );
  const ids = new Map([[1, 'dejounte_murray'], [2, 'mason_plumlee'], [3, 'ten_day']]);
  const p = (playerId: string) => ({ playerId, name: playerId });
  // The salary site has not caught up: Murray still on New Orleans, Plumlee still on Sacramento.
  const stale = unreflectedMoves({ moves, rosters: { PHX: [], NOP: [p('dejounte_murray')], SAC: [p('mason_plumlee')] }, idByNbaId: ids, today: '2026-12-08' });
  assert.deepEqual(stale.map((problem) => [problem.move.description.slice(0, 40), problem.reason]).sort(), [
    ['Phoenix Suns received guard Dejounte Mur', 'not-reflected'],
    ['Sacramento Kings waived forward Mason Pl', 'not-reflected'],
  ]);
  // Caught up: both shown. The 10-day deal has ended, and the pick row has no player.
  assert.deepEqual(unreflectedMoves({ moves, rosters: { PHX: [p('dejounte_murray')], NOP: [], SAC: [] }, idByNbaId: ids, today: '2026-12-08' }), []);
  // A 10-day deal still running must show.
  assert.equal(unreflectedMoves({ moves, rosters: { PHX: [p('dejounte_murray')], NOP: [], SAC: [] }, idByNbaId: ids, today: '2026-12-01' }).length, 1);
  // A player nobody can identify is never passed silently.
  const unknown = unreflectedMoves({ moves, rosters: { PHX: [], NOP: [], SAC: [] }, idByNbaId: new Map(), today: '2026-12-08' });
  assert.ok(unknown.some((problem) => problem.reason === 'not-identified'));
});

test('roster check: a player whose last move is an ended 10-day deal needs nothing, even unidentified', async () => {
  const { unreflectedMoves } = await import('../../scripts/architect/nbaNewMoves.ts');
  const moves = newMovesSince(
    [
      row({ Transaction_Type: 'Waive', TRANSACTION_DATE: '2026-11-10T00:00:00', TRANSACTION_DESCRIPTION: 'Los Angeles Lakers waived center Lawson Lovering.', TEAM_ID: 1610612747, PLAYER_ID: 4 }),
      row({ TRANSACTION_DATE: '2026-11-27T00:00:00', TRANSACTION_DESCRIPTION: 'Memphis Grizzlies signed center Lawson Lovering to a 10-Day Contract.', TEAM_ID: 1610612763, PLAYER_ID: 4 }),
    ],
    '2026-11-07'
  );
  assert.deepEqual(unreflectedMoves({ moves, rosters: { LAL: [], MEM: [] }, idByNbaId: new Map(), today: '2026-12-08' }), []);
  // While the deal runs, he must be identified and on the roster.
  assert.equal(unreflectedMoves({ moves, rosters: { LAL: [], MEM: [] }, idByNbaId: new Map(), today: '2026-12-01' })[0]?.reason, 'not-identified');
});

test('roster check: signed and waived the same day passes with him on or off the roster', async () => {
  const { unreflectedMoves } = await import('../../scripts/architect/nbaNewMoves.ts');
  const moves = newMovesSince(
    [
      row({ TRANSACTION_DATE: '2026-12-05T00:00:00', TRANSACTION_DESCRIPTION: 'Sacramento Kings signed guard Camp Deal.', PLAYER_ID: 5 }),
      row({ Transaction_Type: 'Waive', TRANSACTION_DATE: '2026-12-05T00:00:00', TRANSACTION_DESCRIPTION: 'Sacramento Kings waived guard Camp Deal.', PLAYER_ID: 5 }),
    ],
    '2026-12-01'
  );
  const ids = new Map([[5, 'camp_deal']]);
  const p = (playerId: string) => ({ playerId, name: playerId });
  // The feed has no time of day: either roster state matches one of that day's moves.
  assert.deepEqual(unreflectedMoves({ moves, rosters: { SAC: [] }, idByNbaId: ids, today: '2026-12-08' }), []);
  assert.deepEqual(unreflectedMoves({ moves, rosters: { SAC: [p('camp_deal')] }, idByNbaId: ids, today: '2026-12-08' }), []);
});

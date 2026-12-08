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

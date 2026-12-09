import assert from 'node:assert/strict';
import test from 'node:test';
import type { MovementRow } from '../../scripts/architect/nbaContractHistory.ts';
import { newMovesSince } from '../../scripts/architect/nbaNewMoves.ts';
import { waivedFreeAgents } from '../../scripts/architect/startingDataRefresh.ts';
import { mergePool } from '../../scripts/architect/startingSnapshotPublisher.ts';

const SAC = 1610612758;
const row = (over: Partial<MovementRow>): MovementRow => ({
  Transaction_Type: 'Waive',
  TRANSACTION_DATE: '2026-12-07T00:00:00',
  TRANSACTION_DESCRIPTION: 'Sacramento Kings waived forward Mason Plumlee.',
  TEAM_ID: SAC,
  PLAYER_ID: 1,
  ...over,
});

test('a player who left a rebuilt team joins the pool only when his latest NBA move is a waiver', () => {
  const moves = newMovesSince(
    [
      row({}),
      // Waived, then signed elsewhere: on a roster, so not a free agent.
      row({ PLAYER_ID: 2, TRANSACTION_DESCRIPTION: 'Sacramento Kings waived guard Re Signed.' }),
      row({ Transaction_Type: 'Signing', TRANSACTION_DATE: '2026-12-08T00:00:00', PLAYER_ID: 2, TEAM_ID: 1610612762, TRANSACTION_DESCRIPTION: 'Utah Jazz signed guard Re Signed.' }),
    ],
    '2026-12-01'
  );
  const result = waivedFreeAgents({
    left: [
      { playerId: 'mason_plumlee', team: 'SAC' },
      { playerId: 're_signed', team: 'SAC' },
      { playerId: 'no_waiver', team: 'SAC' },
    ],
    rosters: { UTA: [{ playerId: 're_signed', name: 'RE SIGNED' }] },
    moves,
    nbaIdOf: new Map([['mason_plumlee', 1], ['re_signed', 2], ['no_waiver', 3]]),
    names: new Map([['mason_plumlee', 'Mason Plumlee']]),
  });
  assert.deepEqual(result.added, [{ playerId: 'mason_plumlee', displayName: 'Mason Plumlee', lastTeam: 'SAC' }]);
  // Left with no waiver on record (retired, overseas, unknown): reported, not added.
  assert.deepEqual(result.notAdded, ['no_waiver']);
});

test('the pool carries forward: one entry per player, none on a roster', () => {
  const pool = mergePool(
    [
      { playerId: 'a', displayName: 'A' },
      { playerId: 'b', displayName: 'B', lastTeam: 'SAC' },
      { playerId: 'a', displayName: 'A again' },
      { playerId: 'signed', displayName: 'Signed' },
    ],
    new Set(['signed'])
  );
  assert.deepEqual(pool.map((player) => [player.playerId, player.displayName]), [['a', 'A'], ['b', 'B']]);
});

test('a later entry updates the team he left, profile and years of service; the first name stays', () => {
  const [holiday] = mergePool(
    [
      // Committed list: no team, June 5 bio.
      { playerId: 'aaron_holiday', displayName: 'Aaron Holiday' },
      // Signed, then waived by Utah in a refresh.
      { playerId: 'aaron_holiday', displayName: 'AARON HOLIDAY', lastTeam: 'UTA', yearsOfService: 8, profile: { teamCode: 'UTA' } },
    ],
    new Set()
  );
  assert.deepEqual(holiday, { playerId: 'aaron_holiday', displayName: 'Aaron Holiday', lastTeam: 'UTA', yearsOfService: 8, profile: { teamCode: 'UTA' } });
});

test('signed and waived the same day is not a clear waiver: reported, not added', () => {
  const moves = newMovesSince(
    [
      row({ PLAYER_ID: 7, TRANSACTION_DATE: '2026-12-05T00:00:00', TRANSACTION_DESCRIPTION: 'Sacramento Kings waived guard Camp Deal.' }),
      row({ Transaction_Type: 'Signing', PLAYER_ID: 7, TRANSACTION_DATE: '2026-12-05T00:00:00', TRANSACTION_DESCRIPTION: 'Sacramento Kings signed guard Camp Deal.' }),
    ],
    '2026-12-01'
  );
  const result = waivedFreeAgents({
    left: [{ playerId: 'camp_deal', team: 'SAC' }],
    rosters: {},
    moves,
    nbaIdOf: new Map([['camp_deal', 7]]),
    names: new Map(),
  });
  assert.deepEqual(result, { added: [], notAdded: ['camp_deal'] });
});

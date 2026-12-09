import assert from 'node:assert/strict';
import test from 'node:test';
import { placeholderStaleHolds, STALE_HOLD_PREFIX } from '../../scripts/architect/startingDataRefresh.ts';
import { assertNoPlaceholderHolds } from '../../scripts/architect/startingSnapshotPublisher.ts';
import { withoutStaleCapHolds } from '../../scripts/architect/worldPackageCorrections.ts';
import { buildMaintenanceTeam } from '../../team-scrape/shared/firestore_staging/scripts/stage_team.ts';

const season = '2026-27';
const asOf = '2026-12-08';
const index = { known_player: { fullName: 'Known Player' } };
const hold = (displayName: string, over: Record<string, unknown> = {}) => ({
  displayName,
  capHoldAmount: 2_000_000,
  season,
  type: 'Non-Bird',
  ...over,
});
const page = (capHolds: unknown[], roster: unknown[] = []) => ({ team: 'ATL', season, roster, deadCap: [], capHolds });

test('an unidentified current-Season hold gets a placeholder; a known one does not', () => {
  const holds = placeholderStaleHolds({
    raw: page([hold('Known Player'), hold('Nobody Weknow')]),
    index,
    season,
    asOf,
    current: { capHolds: [] },
  });
  assert.deepEqual(holds, [{ playerId: `${STALE_HOLD_PREFIX}nobody_weknow`, playerName: 'Nobody Weknow' }]);
});

test('an unidentified hold for another Season stops the run', () => {
  assert.throws(
    () =>
      placeholderStaleHolds({
        raw: page([hold('Nobody Weknow', { season: '2027-28' })]),
        index,
        season,
        asOf,
        current: { capHolds: [] },
      }),
    /Unresolved team player identity in capHold/
  );
});

test('an unidentified roster player still stops the rebuild', () => {
  const raw = page([], [{ displayName: 'Nobody Weknow' }]);
  assert.throws(() => buildMaintenanceTeam(raw as never, index as never, season, asOf, { capHolds: [] }), /Unresolved team player identity in roster/);
});

test('the placeholder survives the rebuild, then the stale-hold rule removes it and lowers Team Salary', () => {
  const raw = page([hold('Known Player'), hold('Nobody Weknow')]);
  const placeholders = placeholderStaleHolds({ raw, index, season, asOf, current: { capHolds: [] } });
  const built = buildMaintenanceTeam(raw as never, index as never, season, asOf, { capHolds: placeholders }) as {
    capHolds: { playerId: string; amount: number; season: string }[];
  };
  assert.deepEqual(built.capHolds.map((entry) => entry.playerId).sort(), ['known_player', `${STALE_HOLD_PREFIX}nobody_weknow`]);

  const financial = {
    seasonId: season,
    teams: { ATL: { capHolds: built.capHolds, totals: { totalSalary: 100_000_000 } } },
  };
  // A placeholder left in a package stops the publish.
  assert.throws(() => assertNoPlaceholderHolds(financial), /Placeholder cap-hold IDs left/);
  // known_player had a contract last Season; the placeholder's player did not.
  const { financial: corrected, dropped } = withoutStaleCapHolds(financial, new Set(['known_player']));
  assert.deepEqual(dropped, [{ team: 'ATL', playerId: `${STALE_HOLD_PREFIX}nobody_weknow`, amount: 2_000_000 }]);
  const team = (corrected.teams as Record<string, { totals: { totalSalary: number }; capHolds: unknown[] }>).ATL;
  assert.equal(team.totals.totalSalary, 98_000_000);
  assert.equal(team.capHolds.length, 1);
  assertNoPlaceholderHolds(corrected);
});

test('an unidentified hold that looks like a known player (another spelling) stops the run', () => {
  assert.throws(
    () =>
      placeholderStaleHolds({
        raw: page([hold('Player, Zack')]),
        index: { known_player: { fullName: 'Zach Player Jr.' } },
        season,
        asOf,
        current: { capHolds: [] },
      }),
    /looks like known player known_player/
  );
});

test('a placeholder left in the baseline holds also stops the publish', () => {
  const financial = {
    seasonId: season,
    teams: { ATL: { capHolds: [], baseline: { capHolds: [{ playerId: `${STALE_HOLD_PREFIX}x` }] } } },
  };
  assert.throws(() => assertNoPlaceholderHolds(financial), /Placeholder cap-hold IDs left/);
});

test('the release after a refresh holds records for exactly the rostered players', async () => {
  const { assertReleaseMatchesRosters } = await import('../../scripts/architect/startingDataRefresh.ts');
  const before = [
    { playerId: 'waived_player', contractId: 'sac:2026-27' },
    { playerId: 'traded_player', contractId: 'nop:2025-26' },
    { playerId: 'untouched_player', contractId: 'bos:2024-25' },
  ];
  const rostered = new Set(['traded_player', 'untouched_player']);
  const rebuiltPlayers = new Set(['traded_player']);
  // The waived player drops out; the traded player's record may change.
  assertReleaseMatchesRosters({ before, after: [{ playerId: 'traded_player', contractId: 'phx:2025-26' }, before[2]], rostered, rebuiltPlayers });
  // A waived player still holding a record (his free-agent page read as his oldest deal) stops the run.
  assert.throws(
    () => assertReleaseMatchesRosters({ before, after: [{ playerId: 'waived_player', contractId: 'bkn:2013-14' }, ...before.slice(1)], rostered, rebuiltPlayers }),
    /players on no roster: waived_player/
  );
  // An untouched player's record may not change, and a rostered player needs one.
  assert.throws(
    () => assertReleaseMatchesRosters({ before, after: [before[1], { playerId: 'untouched_player', contractId: 'x' }], rostered, rebuiltPlayers }),
    /not on a rebuilt roster: untouched_player/
  );
  assert.throws(() => assertReleaseMatchesRosters({ before, after: [before[1]], rostered, rebuiltPlayers }), /no contract record: untouched_player/);
});

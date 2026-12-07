/**
 * Collects, from the NBA's records, the facts behind each current-Season cap
 * hold in a Sandbox start: the player's teams in each of the last three
 * Seasons and his transactions over them (trades and waiver claims carry
 * Bird rights to the new team). The same source and helpers as the contract
 * history step (nbaContractHistory.ts).
 *
 *   NODE_USE_ENV_PROXY=1 npx tsx scripts/architect/buildNbaHoldRights.cli.ts \
 *     [--movement saved-feed.json] <start.json> <years-of-service.json> \
 *     <through-date> <through-season> <output.json>
 *
 * NBA IDs come from the years-of-service file, else a unique name match in
 * the NBA's player index. A player with no NBA ID is kept with null facts.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import {
  NBA_PLAYER_MOVEMENT_URL,
  fetchTeamSeasons,
  transactionsByPlayer,
  type MovementRow,
} from './nbaContractHistory';
import { NBA_HEADERS, loadNbaIndex, matchNbaId } from './nbaYearsOfService';

const args = process.argv.slice(2);
const flagAt = args.indexOf('--movement');
const movementPath = flagAt >= 0 ? args.splice(flagAt, 2)[1] : null;
const [startPath, yearsPath, throughDate, throughSeason, outputPath] = args;
if (
  !startPath ||
  !yearsPath ||
  !/^\d{4}-\d{2}-\d{2}$/.test(throughDate ?? '') ||
  !/^\d{4}-\d{2}$/.test(throughSeason ?? '') ||
  !outputPath
) {
  console.error(
    'Usage: buildNbaHoldRights.cli.ts [--movement saved-feed.json] <start.json> <years-of-service.json> <through-date> <through-season> <output.json>'
  );
  process.exit(2);
}

type Json = Record<string, unknown>;
const start = JSON.parse(readFileSync(startPath, 'utf8')) as {
  financial: { seasonId: string; teams: Record<string, { capHolds?: Json[] }> };
};
const years = JSON.parse(readFileSync(yearsPath, 'utf8')) as {
  players: { playerId: string; nbaId: number | null }[];
};
const knownIds = new Map(years.players.map((player) => [player.playerId, player.nbaId]));

const seasonOf = (startYear: number) => `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`;
const lastStart = Number(throughSeason.slice(0, 4));
const seasons = [lastStart - 2, lastStart - 1, lastStart].map(seasonOf);
const firstDate = `${lastStart - 2}-07-01`;

const subjects = Object.entries(start.financial.teams).flatMap(([team, data]) =>
  (data.capHolds ?? [])
    .filter((hold) => hold.season === start.financial.seasonId)
    .map((hold) => ({
      playerId: String(hold.playerId),
      displayName: String(hold.playerName ?? hold.playerId),
      holdTeam: team,
    }))
);

const feedBytes = movementPath
  ? readFileSync(movementPath)
  : Buffer.from(
      await (
        await fetch(NBA_PLAYER_MOVEMENT_URL, { headers: NBA_HEADERS, signal: AbortSignal.timeout(90_000) })
      ).arrayBuffer()
    );
const rows = (JSON.parse(feedBytes.toString('utf8')) as { NBA_Player_Movement: { rows: MovementRow[] } })
  .NBA_Player_Movement.rows;
const byPlayer = transactionsByPlayer(rows, throughDate);
const index = subjects.some((subject) => !knownIds.get(subject.playerId))
  ? await loadNbaIndex(throughSeason)
  : [];

const players = [];
for (const subject of subjects) {
  const nbaId = matchNbaId({ displayName: subject.displayName }, index, knownIds.get(subject.playerId));
  let teamSeasons: Record<string, string[]> | null = null;
  let regularSeasonCount: number | null = null;
  if (nbaId) {
    const all = await fetchTeamSeasons(nbaId, throughSeason);
    teamSeasons = Object.fromEntries(seasons.map((season) => [season, all[season] ?? []]));
    // Regular seasons played: a floor on years of service.
    regularSeasonCount = Object.keys(all).length;
    await new Promise((resolve) => setTimeout(resolve, 700));
  }
  players.push({
    ...subject,
    nbaId,
    regularSeasonCount,
    teamSeasons,
    transactions: nbaId
      ? (byPlayer.get(nbaId) ?? []).filter((transaction) => transaction.date >= firstDate)
      : null,
  });
}

const output = {
  schemaVersion: 1,
  description:
    'Each current-Season cap hold player: NBA teams in each of the last three Seasons, regular seasons played, and transactions over the three Seasons (NBA stats playercareerstats and player-movement feed).',
  throughDate,
  throughSeason,
  checkedAt: new Date().toISOString().slice(0, 10),
  movementFeedSha256: `sha256:${createHash('sha256').update(feedBytes).digest('hex')}`,
  players: players.sort((a, b) => a.playerId.localeCompare(b.playerId)),
};
writeFileSync(outputPath, `${JSON.stringify(output, null, 2)}\n`);
console.log(JSON.stringify({ players: players.length, withoutNbaId: players.filter((p) => !p.nbaId).map((p) => p.playerId) }));

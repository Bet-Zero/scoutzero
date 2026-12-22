/**
 * Builds the years-of-service file for a Sandbox start: every rostered player
 * and every free agent, from the NBA's records, by one rule
 * (nbaYearsOfService.ts).
 *
 *   NODE_USE_ENV_PROXY=1 npx tsx scripts/architect/buildNbaYearsOfService.cli.ts \
 *     [--reuse previous.json] <start.json> <free-agents.json> <june5-release.json> <through-season> <output.json>
 *
 * <through-season> is the last completed season, e.g. 2025-26 for a 2026-27
 * start. Salary-site cross-check: a rostered player's count from the start
 * (bio.experience); a free agent's June 5, 2026 count plus 1 if he played
 * <through-season>. Known NBA IDs in player-scrape/shared/nba_ids_cache.json
 * are used before name matching. The run takes about 15 minutes; with
 * --reuse <previous-output.json> it reuses that run's NBA lookups and only
 * fetches players it lacks (add --refresh to fetch everyone again).
 *
 * Contracts come from the NBA's player-movement feed and each season's
 * regular-season days from its game log (nbaContractHistory.ts): a player
 * whose NBA games cover every season he could have been on a roster gets the
 * NBA count. --movement <saved-feed.json> reads a saved copy of the feed;
 * keep that copy private. Transactions after <through-date> (default: the
 * start's effective date) are left out.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import {
  NBA_PLAYER_MOVEMENT_URL,
  fetchSeasonWindows,
  possibleSeasonCount,
  transactionsByPlayer,
  type MovementRow,
} from './nbaContractHistory';
import {
  NBA_HEADERS,
  decideYearsOfService,
  fetchRegularSeasons,
  loadNbaIndex,
  matchNbaId,
  retainedSalaryCount,
} from './nbaYearsOfService';

const args = process.argv.slice(2);
const flag = (name: string) => {
  const at = args.indexOf(name);
  if (at < 0) return undefined;
  const [, value] = args.splice(at, 2);
  return value;
};
const reusePath = flag('--reuse');
const movementPath = flag('--movement');
const throughDateFlag = flag('--through-date');
const [startPath, freeAgentsPath, june5Path, throughSeason, outputPath] = args;
if (!startPath || !freeAgentsPath || !june5Path || !/^\d{4}-\d{2}$/.test(throughSeason ?? '') || !outputPath) {
  console.error(
    'Usage: buildNbaYearsOfService.cli.ts [--reuse previous.json] <start.json> <free-agents.json> <june5-release.json> <through-season> <output.json>'
  );
  process.exit(2);
}

type Json = Record<string, unknown>;
const start = JSON.parse(readFileSync(startPath, 'utf8')) as Json;
const freeAgentList = JSON.parse(readFileSync(freeAgentsPath, 'utf8')) as {
  players: { playerId: string; displayName: string }[];
};
const june5 = JSON.parse(readFileSync(june5Path, 'utf8')) as {
  observations: { playerId: string; artifactContent: string }[];
};
const cachePath = 'player-scrape/shared/nba_ids_cache.json';
const knownIds: Record<string, string> = existsSync(cachePath)
  ? JSON.parse(readFileSync(cachePath, 'utf8'))
  : {};

type Previous = {
  playerId: string;
  nbaId: number | null;
  seasons?: string[];
  group?: string;
  salarySiteCount?: number | null;
  salarySiteCheckedAt?: string;
};
const previousFile =
  reusePath && existsSync(reusePath)
    ? (JSON.parse(readFileSync(reusePath, 'utf8')) as { throughSeason?: string; players: Previous[] })
    : null;
// A previous run's season lists stop at its own throughSeason. Reuse them
// only when they reach the season asked for; otherwise every player is
// fetched again so newly completed seasons are counted. Its NBA IDs are
// still reused.
const reuseSeasons =
  typeof previousFile?.throughSeason === 'string' && previousFile.throughSeason >= throughSeason;
if (previousFile && !reuseSeasons) {
  console.error(
    `--reuse file covers through ${String(previousFile.throughSeason)}; fetching seasons again for ${throughSeason}`
  );
}
const previous = new Map<string, Previous>(
  (previousFile?.players ?? [])
    .filter((record) => record.nbaId)
    .map((record) => [record.playerId, record])
);
const draftSeasonYear = Number(throughSeason.slice(0, 4)) + 1;

const throughDate = throughDateFlag ?? String(start.effectiveAt ?? '').slice(0, 10);
if (!/^\d{4}-\d{2}-\d{2}$/.test(throughDate)) throw new Error('No --through-date and no start effectiveAt');
const feedText = movementPath
  ? readFileSync(movementPath, 'utf8')
  : await (
      await fetch(NBA_PLAYER_MOVEMENT_URL, { headers: NBA_HEADERS, signal: AbortSignal.timeout(90_000) })
    ).text();
const transactions = transactionsByPlayer(
  (JSON.parse(feedText) as { NBA_Player_Movement: { rows: MovementRow[] } }).NBA_Player_Movement.rows,
  throughDate
);
// The feed starts July 1, 2015, so contracts are known from 2015-16 on.
const windows = await fetchSeasonWindows('2015-16', throughSeason);

const intOrNull = (value: unknown) =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;

type Subject = {
  playerId: string;
  displayName: string;
  group: 'rostered' | 'free-agent';
  draftYear: string | null;
  salarySiteCount: (seasons: string[]) => number | null;
};

const subjects: Subject[] = [];
const teams = (start.financial as Json).teams as Record<string, Json>;
for (const team of Object.values(teams)) {
  for (const player of (team.players as Json[]) ?? []) {
    const bio = (player.bio ?? {}) as Json;
    const count = intOrNull(bio.experience);
    subjects.push({
      playerId: String(player.id),
      displayName: String(player.displayName ?? player.name ?? player.id),
      group: 'rostered',
      draftYear: bio.draftYear == null ? null : String(bio.draftYear),
      salarySiteCount: () => count,
    });
  }
}
const june5Bio = new Map(
  june5.observations.map((observation) => [
    observation.playerId,
    ((JSON.parse(observation.artifactContent) as Json).bio ?? {}) as Json,
  ])
);
for (const agent of freeAgentList.players) {
  const bio = june5Bio.get(agent.playerId) ?? {};
  const base = intOrNull(bio.experience);
  subjects.push({
    playerId: agent.playerId,
    displayName: agent.displayName,
    group: 'free-agent',
    draftYear: bio.draftYear == null ? null : String(bio.draftYear),
    salarySiteCount: (seasons) =>
      base === null ? null : base + (seasons.includes(throughSeason) ? 1 : 0),
  });
}

let indexCache: Awaited<ReturnType<typeof loadNbaIndex>> | null = null;
const nbaIndex = async () => (indexCache ??= await loadNbaIndex(throughSeason));
const records = [];
for (const [i, subject] of subjects.entries()) {
  const known = Number(knownIds[subject.playerId]) || null;
  const reused = previous.get(subject.playerId);
  const nbaId =
    known ?? reused?.nbaId ?? matchNbaId(subject, await nbaIndex(), null);
  let seasons: string[] | null = null;
  let lookupFailed = false;
  if (nbaId && reuseSeasons && reused?.nbaId === nbaId && Array.isArray(reused.seasons)) {
    seasons = reused.seasons.filter((season) => season <= throughSeason);
  } else if (nbaId) {
    try {
      seasons = (await fetchRegularSeasons(nbaId)).filter((season) => season <= throughSeason);
    } catch {
      lookupFailed = true;
    }
    await new Promise((resolve) => setTimeout(resolve, 700));
  }
  const supplied = seasons ? subject.salarySiteCount(seasons) : null;
  const retained = seasons && supplied === null && subject.group === 'free-agent'
    ? retainedSalaryCount(reused, nbaId, previousFile?.throughSeason, throughSeason)
    : null;
  const salarySiteCount = supplied ?? retained?.salarySiteCount ?? null;
  const possibleSeasons = nbaId && seasons
    ? possibleSeasonCount(transactions.get(nbaId) ?? [], seasons, windows)
    : null;
  const decision = decideYearsOfService({
    nbaSeasons: seasons ? seasons.length : null,
    salarySiteCount,
    draftedThisSeason: Number(String(subject.draftYear ?? '').slice(0, 4)) === draftSeasonYear,
    possibleSeasons,
    status: !nbaId ? 'not-in-nba-index' : lookupFailed ? 'nba-lookup-failed' : undefined,
  });
  records.push({
    playerId: subject.playerId,
    displayName: subject.displayName,
    group: subject.group,
    nbaId,
    nbaRegularSeasons: seasons ? seasons.length : null,
    seasons,
    salarySiteCount,
    possibleSeasons,
    ...decision,
    ...(retained ? { salarySiteCheckedAt: retained.salarySiteCheckedAt } : {}),
  });
  if ((i + 1) % 50 === 0) console.error(`${i + 1}/${subjects.length}`);
}

const byStatus: Record<string, number> = {};
for (const record of records) byStatus[record.status] = (byStatus[record.status] ?? 0) + 1;
writeFileSync(
  outputPath,
  `${JSON.stringify(
    {
      schemaVersion: 1,
      startId: start.startId,
      throughSeason,
      throughDate,
      checkedAt: new Date().toISOString().slice(0, 10),
      method:
        "NBA regular seasons played (stats.nba.com playercareerstats) through the given season are a floor; the salary site's count is used when at or above it, the NBA count only at 10+, 0 for this season's draftees with no seasons, the NBA count when it covers every season he could have been on a roster (contracts from the NBA's player-movement feed through the given date, two-way seasons included); otherwise null with the reason (scripts/architect/nbaYearsOfService.ts).",
      players: records.sort((a, b) => a.playerId.localeCompare(b.playerId)),
    },
    null,
    2
  )}\n`
);
console.log(JSON.stringify({ players: records.length, byStatus }));

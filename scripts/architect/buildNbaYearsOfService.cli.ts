/**
 * Builds the years-of-service file for a Sandbox start: every rostered player
 * and every free agent, from the NBA's records, by one rule
 * (nbaYearsOfService.ts).
 *
 *   NODE_USE_ENV_PROXY=1 npx tsx scripts/architect/buildNbaYearsOfService.cli.ts \
 *     <start.json> <free-agents.json> <june5-release.json> <through-season> <output.json>
 *
 * <through-season> is the last completed season, e.g. 2025-26 for a 2026-27
 * start. Salary-site cross-check: a rostered player's count from the start
 * (bio.experience); a free agent's June 5, 2026 count plus 1 if he played
 * <through-season>. Known NBA IDs in player-scrape/shared/nba_ids_cache.json
 * are used before name matching. The run takes about 15 minutes.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import {
  decideYearsOfService,
  fetchRegularSeasons,
  loadNbaIndex,
  matchNbaId,
} from './nbaYearsOfService';

const [startPath, freeAgentsPath, june5Path, throughSeason, outputPath] = process.argv.slice(2);
if (!startPath || !freeAgentsPath || !june5Path || !/^\d{4}-\d{2}$/.test(throughSeason ?? '') || !outputPath) {
  console.error(
    'Usage: buildNbaYearsOfService.cli.ts <start.json> <free-agents.json> <june5-release.json> <through-season> <output.json>'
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

const index = await loadNbaIndex(throughSeason);
const records = [];
for (const [i, subject] of subjects.entries()) {
  const known = Number(knownIds[subject.playerId]) || null;
  const nbaId = matchNbaId(subject, index, known);
  let seasons: string[] | null = null;
  let lookupFailed = false;
  if (nbaId) {
    try {
      seasons = (await fetchRegularSeasons(nbaId)).filter((season) => season <= throughSeason);
    } catch {
      lookupFailed = true;
    }
    await new Promise((resolve) => setTimeout(resolve, 700));
  }
  const salarySiteCount = seasons ? subject.salarySiteCount(seasons) : null;
  const decision = decideYearsOfService({
    nbaSeasons: seasons ? seasons.length : null,
    salarySiteCount,
    status: !nbaId ? 'not-in-nba-index' : lookupFailed ? 'nba-lookup-failed' : undefined,
  });
  records.push({
    playerId: subject.playerId,
    displayName: subject.displayName,
    group: subject.group,
    nbaId,
    nbaRegularSeasons: seasons ? seasons.length : null,
    firstSeason: seasons?.[0] ?? null,
    lastSeason: seasons?.at(-1) ?? null,
    salarySiteCount,
    ...decision,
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
      checkedAt: new Date().toISOString().slice(0, 10),
      method:
        "NBA regular seasons played (stats.nba.com playercareerstats) through the given season, cross-checked against the salary site's count; set where they agree or at 10+, else null with the reason (scripts/architect/nbaYearsOfService.ts).",
      players: records.sort((a, b) => a.playerId.localeCompare(b.playerId)),
    },
    null,
    2
  )}\n`
);
console.log(JSON.stringify({ players: records.length, byStatus }));

/**
 * Collects contract and extension history for every rostered player in a
 * Sandbox start from the NBA's records (nbaContractHistory.ts), next to the
 * years-of-service step and from the same source.
 *
 *   NODE_USE_ENV_PROXY=1 npx tsx scripts/architect/buildNbaContractHistory.cli.ts \
 *     [--movement saved-feed.json] <start.json> <years-of-service.json> \
 *     <through-date> <through-season> <output.json>
 *
 * NBA IDs come from the years-of-service file. Transactions after
 * <through-date> and awards or seasons after <through-season> are left out,
 * so the file describes the league on the start's date. Each rostered
 * contract is cross-checked: the salary site's signing date should match an
 * NBA signing, and an extension should be one the NBA names as such.
 *
 * --movement reads a saved copy of the NBA feed instead of downloading it.
 * Keep that copy private (outside Git): it is an NBA source copy.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import {
  NBA_MOVEMENT_COVERAGE_START,
  NBA_PLAYER_MOVEMENT_URL,
  fetchExtensionAwards,
  fetchTeamSeasons,
  matchingSigning,
  transactionsByPlayer,
  type MovementRow,
} from './nbaContractHistory';
import { NBA_HEADERS } from './nbaYearsOfService';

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
    'Usage: buildNbaContractHistory.cli.ts [--movement saved-feed.json] <start.json> <years-of-service.json> <through-date> <through-season> <output.json>'
  );
  process.exit(2);
}

type Json = Record<string, unknown>;
const start = JSON.parse(readFileSync(startPath, 'utf8')) as Json;
const years = JSON.parse(readFileSync(yearsPath, 'utf8')) as {
  players: { playerId: string; displayName: string; group: string; nbaId: number | null }[];
};

const feedBytes = movementPath
  ? readFileSync(movementPath)
  : Buffer.from(
      await (
        await fetch(NBA_PLAYER_MOVEMENT_URL, {
          headers: NBA_HEADERS,
          signal: AbortSignal.timeout(90_000),
        })
      ).arrayBuffer()
    );
const feed = JSON.parse(feedBytes.toString('utf8')) as {
  NBA_Player_Movement: { rows: MovementRow[] };
};
const rows = feed.NBA_Player_Movement.rows;
const byPlayer = transactionsByPlayer(rows, throughDate);

// Rostered contracts, for the cross-check.
type ContractRecord = {
  playerId: string;
  contractId: string;
  resultingState: { terms: { isExtension?: boolean; isRookieScale?: boolean; signingDate?: { value?: string } | null } };
};
const contractsByPlayer = new Map<string, ContractRecord[]>();
for (const record of (start.contracts as { records: ContractRecord[] }).records) {
  contractsByPlayer.set(record.playerId, [...(contractsByPlayer.get(record.playerId) ?? []), record]);
}

// Extensions are for players under contract: free agents are left out.
const subjects = years.players.filter((player) => player.group === 'rostered');
const failures: string[] = [];
let done = 0;
const collect = async (player: (typeof subjects)[number]) => {
  const transactions = player.nbaId ? byPlayer.get(player.nbaId) ?? [] : [];
  let awards = null;
  let teamSeasons = null;
  if (player.nbaId) {
    try {
      awards = await fetchExtensionAwards(player.nbaId, throughSeason);
      teamSeasons = await fetchTeamSeasons(player.nbaId, throughSeason);
    } catch {
      failures.push(player.playerId);
    }
    await new Promise((resolve) => setTimeout(resolve, 700));
  }
  const contracts = (contractsByPlayer.get(player.playerId) ?? []).map((record) => {
    const terms = record.resultingState.terms;
    const signingDate = terms.signingDate?.value ?? null;
    const signing = matchingSigning(transactions, signingDate);
    const nbaExtension =
      signing?.contract === 'veteran-extension' || signing?.contract === 'rookie-scale-extension';
    return {
      contractId: record.contractId,
      signingDate,
      salarySiteExtension: Boolean(terms.isExtension),
      nbaSigning: signing ? { date: signing.date, team: signing.team, contract: signing.contract } : null,
      check: !signingDate
        ? 'no-signing-date'
        : !signing
          ? 'no-nba-signing'
          : Boolean(terms.isExtension) === nbaExtension
            ? 'agree'
            : 'kind-differs',
    };
  });
  done += 1;
  if (done % 50 === 0) console.error(`${done}/${subjects.length}`);
  return {
    playerId: player.playerId,
    displayName: player.displayName,
    nbaId: player.nbaId,
    transactions,
    awards,
    teamSeasons,
    contracts,
  };
};
// A few lookups at a time; stats.nba.com slows down sharply above that.
const players: Awaited<ReturnType<typeof collect>>[] = [];
for (let at = 0; at < subjects.length; at += 4) {
  players.push(...(await Promise.all(subjects.slice(at, at + 4).map(collect))));
}

const checks: Record<string, number> = {};
for (const player of players)
  for (const contract of player.contracts) checks[contract.check] = (checks[contract.check] ?? 0) + 1;

writeFileSync(
  outputPath,
  `${JSON.stringify(
    {
      schemaVersion: 1,
      startId: start.startId,
      throughDate,
      throughSeason,
      checkedAt: new Date().toISOString().slice(0, 10),
      transactionsCoverStart: NBA_MOVEMENT_COVERAGE_START,
      movementFeedSha256: `sha256:${createHash('sha256').update(feedBytes).digest('hex')}`,
      method:
        "NBA player-movement feed (signings with the contract kind the NBA names, trades, waivers, claims, conversions) through the given date; MVP, DPOY and All-NBA (stats.nba.com playerawards) and teams by season (playercareerstats) through the given season. Each rostered contract's salary-site signing date is matched to an NBA signing within three days (scripts/architect/nbaContractHistory.ts).",
      players: players.sort((a, b) => a.playerId.localeCompare(b.playerId)),
    },
    null,
    2
  )}\n`
);
console.log(JSON.stringify({ players: players.length, lookupFailures: failures, contractChecks: checks }));

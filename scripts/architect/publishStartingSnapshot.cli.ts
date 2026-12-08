/**
 * Publishes the next Architect starting snapshot to Firestore
 * (startingSnapshotPublisher.ts), or moves the current reference back.
 *
 *   npx tsx scripts/architect/publishStartingSnapshot.cli.ts \
 *     --target=emulator|production [--dry-run] [--refresh] [--data-date=2026-11-14] \
 *     [--bootstrap-financial=<sha256> --bootstrap-draft=<sha256>] \
 *     [--move-to=<snapshotId>]
 *
 * emulator: the local demo emulator (FIRESTORE_EMULATOR_HOST=127.0.0.1:<port>).
 * production: Google Application Default Credentials for scoutzero-bf1ae (the
 * starting-snapshots GitHub job). The bootstrap pins are read only before the
 * first snapshot exists; the job passes the deployment's current pins.
 *
 * --refresh: before the checks, rebuild the teams the NBA's moves touched
 * since the current data's date from the salary site's pages
 * (startingDataRefresh.ts). Nothing is published when there are no moves.
 */
import { readFileSync } from 'node:fs';
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { moveCurrentStartingSnapshot } from '../../functions/src/architect/startingSnapshots';
import { publishNextStartingSnapshot } from './startingSnapshotPublisher';
import { LEAGUE_SEASON_PATH } from './contractExtensionEvidence';
import { createHash } from 'node:crypto';
import { NBA_PLAYER_MOVEMENT_URL, type MovementRow } from './nbaContractHistory';
import { NBA_HEADERS } from './nbaYearsOfService';
import { newMovesSince, teamsTouchedBy } from './nbaNewMoves';
import {
  redateDraftPackage,
  refreshContractHistory,
  refreshTeams,
  yearsOfServiceForNewPlayers,
} from './startingDataRefresh';
import type { SnapshotRefresh } from './startingSnapshotPublisher';

const args = process.argv.slice(2);
const option = (name: string) =>
  args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const target = option('target');
const dataDate = option('data-date') ?? '2026-11-14';
const SHA = /^[0-9a-f]{64}$/;
const PRODUCTION = 'scoutzero-bf1ae';
const EMULATOR = 'demo-architect-review';
const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST ?? '';

if (
  (target !== 'emulator' && target !== 'production') ||
  (target === 'emulator' && !/^127\.0\.0\.1:\d+$/.test(emulatorHost)) ||
  (target === 'production' && emulatorHost) ||
  !/^\d{4}-\d{2}-\d{2}$/.test(dataDate)
) {
  console.error(
    'Usage: publishStartingSnapshot.cli.ts --target=emulator|production [--dry-run] [--data-date=YYYY-MM-DD] [--bootstrap-financial=<sha> --bootstrap-draft=<sha>] [--move-to=<snapshotId>]'
  );
  process.exit(2);
}

const projectId = target === 'production' ? PRODUCTION : EMULATOR;
const app = initializeApp(
  { projectId, ...(target === 'production' ? { credential: applicationDefault() } : {}) },
  'starting-snapshots'
);
const db = getFirestore(app);
const now = () => new Date().toISOString();

const moveTo = option('move-to');
const dryRun = args.includes('--dry-run');
if (moveTo) {
  // A dry run checks the snapshot it would move to and writes nothing.
  const moved = await moveCurrentStartingSnapshot(db, moveTo, now, { checkOnly: dryRun });
  console.log(JSON.stringify({ target, dryRun, [dryRun ? 'wouldBecomeCurrent' : 'current']: moved }, null, 2));
  process.exit(0);
}

const bootstrapFinancial = option('bootstrap-financial');
const bootstrapDraft = option('bootstrap-draft');
if ((bootstrapFinancial || bootstrapDraft) && !(SHA.test(bootstrapFinancial ?? '') && SHA.test(bootstrapDraft ?? ''))) {
  console.error('Both bootstrap pins must be SHA-256 hex digests.');
  process.exit(2);
}
const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const june5Path = 'server/assets/contract-source-releases/salaryswish-retained-2026-06-05-v1.json';

// The data refresh: pages are collected one at a time with a pause, and any
// refusal or unexpected page stops the run (nothing is published).
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const fetchPage = async (url: string) => {
  await new Promise((resolve) => setTimeout(resolve, 3000));
  const response = await fetch(url, { headers: { 'User-Agent': BROWSER_UA }, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`Salary site ${url}: HTTP ${response.status}; stopping (no retry).`);
  return response.text();
};
const refresh: SnapshotRefresh | undefined = args.includes('--refresh')
  ? async ({ financial, draftBytes }) => {
      const since = String(financial.asOf).slice(0, 10);
      const response = await fetch(NBA_PLAYER_MOVEMENT_URL, { headers: NBA_HEADERS, signal: AbortSignal.timeout(90_000) });
      if (!response.ok) throw new Error(`NBA movement feed: HTTP ${response.status}`);
      const text = await response.text();
      const rows = (JSON.parse(text) as { NBA_Player_Movement?: { rows?: MovementRow[] } }).NBA_Player_Movement?.rows;
      if (!Array.isArray(rows) || rows.length < 1000) throw new Error('The NBA movement feed came back empty or truncated.');
      const moves = newMovesSince(rows, since);
      if (!moves.length) return null;
      const asOf = now();
      const teams = teamsTouchedBy(moves);
      const feedSha = createHash('sha256').update(text).digest('hex');
      const result = await refreshTeams({
        financial,
        priorObservations: (json(june5Path) as { observations: never[] }).observations,
        teams,
        asOf,
        fetchPage,
        unchangedEvidence: `NBA player-movement feed sha256:${feedSha} lists no move for this team from ${since} through ${asOf.slice(0, 10)}`,
      });
      const yosFile = json(`scripts/architect/data/nba-years-of-service-${dataDate}.json`) as {
        throughSeason: string;
        players: { playerId: string }[];
      };
      const newYearsOfService = await yearsOfServiceForNewPlayers({
        financial: result.financial,
        known: new Set(yosFile.players.map((record) => record.playerId)),
        knownNbaIds: json('player-scrape/shared/nba_ids_cache.json'),
        throughSeason: yosFile.throughSeason,
        rows,
      });
      const nbaIds = new Map<string, number | null>([
        ...(yosFile.players as { playerId: string; nbaId?: number | null }[]).map(
          (record) => [record.playerId, record.nbaId ?? null] as const
        ),
        ...newYearsOfService.map((record) => [record.playerId, record.nbaId] as const),
      ]);
      const contractHistory = await refreshContractHistory({
        history: json(`scripts/architect/data/nba-contract-history-${dataDate}.json`),
        financial: result.financial,
        rows,
        throughDate: asOf.slice(0, 10),
        nbaIds,
      });
      return {
        contractHistory,
        yearsOfService: newYearsOfService,
        financial: result.financial,
        draftBytes: redateDraftPackage(draftBytes, asOf),
        summary: {
          since,
          moves: moves.length,
          teams: result.reports,
          newPlayersYearsOfService: newYearsOfService,
          picksNeedingDetails: moves.filter((move) => move.includesPicks).map((move) => `${move.date} ${move.description}`),
        },
      };
    }
  : undefined;

const result = await publishNextStartingSnapshot({
  refresh,
  db,
  data: {
    yearsOfService: json(`scripts/architect/data/nba-years-of-service-${dataDate}.json`),
    freeAgents: json(`scripts/architect/data/sandbox-free-agents-${dataDate}.json`),
    june5Release: json(june5Path),
    contractHistory: json(`scripts/architect/data/nba-contract-history-${dataDate}.json`),
    leagueSeason: json(LEAGUE_SEASON_PATH),
    optionDecisions: json(`scripts/architect/data/option-decisions-${dataDate}.json`),
    holdRights: json(`scripts/architect/data/nba-hold-rights-${dataDate}.json`),
  },
  bootstrap: bootstrapFinancial
    ? { financialSha256: bootstrapFinancial, draftSha256: bootstrapDraft! }
    : undefined,
  publishedBy: process.env.GITHUB_ACTIONS === 'true'
    ? `github-actions run ${process.env.GITHUB_RUN_ID ?? '?'} at ${process.env.GITHUB_SHA ?? '?'}`
    : `local ${target}`,
  now,
  dryRun,
});
console.log(JSON.stringify({ target, ...result }, null, 2));
process.exit(0);

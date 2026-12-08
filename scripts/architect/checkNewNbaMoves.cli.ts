/**
 * Lists the NBA's moves since the current starting data's date (nbaNewMoves.ts).
 *
 *   NODE_USE_ENV_PROXY=1 npx tsx scripts/architect/checkNewNbaMoves.cli.ts \
 *     (--since=YYYY-MM-DD | --target=production) \
 *     [--previous=<comments.json>] [--out=<report.md>]
 *
 * --target=production reads the date of the current starting snapshot from
 * the site's public Sandbox endpoint (no credentials). --previous is a JSON
 * array of earlier report texts; moves they list are not reported again.
 * Writes the report to --out (or stdout) only when there are new moves, and
 * prints a one-line JSON summary either way. Changes no data.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { NBA_PLAYER_MOVEMENT_URL, type MovementRow } from './nbaContractHistory';
import { NBA_HEADERS } from './nbaYearsOfService';
import { movesReport, newMovesSince, reportedKeys } from './nbaNewMoves';

const args = process.argv.slice(2);
const option = (name: string) =>
  args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);

/** The site's public Sandbox endpoint names the current snapshot (server/sandboxStart.ts). */
const SITE_START = 'https://scoutzero.vercel.app/api/architect/sandbox-start';

async function dataDate(): Promise<string> {
  const since = option('since');
  if (since) return since;
  if (option('target') !== 'production') {
    console.error('Usage: checkNewNbaMoves.cli.ts (--since=YYYY-MM-DD | --target=production) [--previous=<file>] [--out=<file>]');
    process.exit(2);
  }
  const response = await fetch(SITE_START, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`Current snapshot: HTTP ${response.status}`);
  const current = (await response.json()) as { snapshotId?: unknown };
  // Snapshot IDs start with the data date (startingSnapshotPublisher.ts).
  const id = typeof current.snapshotId === 'string' ? current.snapshotId : '';
  if (!/^\d{4}-\d{2}-\d{2}-[0-9a-f]{8,64}$/.test(id)) throw new Error('The site named no current snapshot.');
  return id.slice(0, 10);
}

const since = await dataDate();
const response = await fetch(NBA_PLAYER_MOVEMENT_URL, {
  headers: NBA_HEADERS,
  signal: AbortSignal.timeout(90_000),
});
if (!response.ok) throw new Error(`NBA movement feed: HTTP ${response.status}`);
const feed = (await response.json()) as { NBA_Player_Movement?: { rows?: MovementRow[] } };
const rows = feed.NBA_Player_Movement?.rows;
if (!Array.isArray(rows) || rows.length < 1000) {
  throw new Error('The NBA movement feed came back empty or truncated.');
}

const previousFile = option('previous');
const previous: string[] = previousFile ? JSON.parse(readFileSync(previousFile, 'utf8')) : [];
const digest = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);
const moves = newMovesSince(rows, since);
const report = movesReport({ moves, since, alreadyReported: reportedKeys(previous), digest });

const out = option('out');
if (report) {
  if (out) writeFileSync(out, `${report}\n`);
  else console.log(report);
}
console.log(
  JSON.stringify({
    since,
    movesSince: moves.length,
    newlyReported: report ? moves.filter((move) => !reportedKeys(previous).has(digest(move.key))).length : 0,
    includesPicks: moves.some((move) => move.includesPicks),
  })
);

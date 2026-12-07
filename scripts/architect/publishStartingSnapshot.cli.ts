/**
 * Publishes the next Architect starting snapshot to Firestore
 * (startingSnapshotPublisher.ts), or moves the current reference back.
 *
 *   npx tsx scripts/architect/publishStartingSnapshot.cli.ts \
 *     --target=emulator|production [--dry-run] [--data-date=2026-11-14] \
 *     [--bootstrap-financial=<sha256> --bootstrap-draft=<sha256>] \
 *     [--move-to=<snapshotId>]
 *
 * emulator: the local demo emulator (FIRESTORE_EMULATOR_HOST=127.0.0.1:<port>).
 * production: Google Application Default Credentials for scoutzero-bf1ae (the
 * starting-snapshots GitHub job). The bootstrap pins are read only before the
 * first snapshot exists; the job passes the deployment's current pins.
 */
import { readFileSync } from 'node:fs';
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { moveCurrentStartingSnapshot } from '../../functions/src/architect/startingSnapshots';
import { publishNextStartingSnapshot } from './startingSnapshotPublisher';
import { LEAGUE_SEASON_PATH } from './contractExtensionEvidence';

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
const result = await publishNextStartingSnapshot({
  db,
  data: {
    yearsOfService: json(`scripts/architect/data/nba-years-of-service-${dataDate}.json`),
    freeAgents: json(`scripts/architect/data/sandbox-free-agents-${dataDate}.json`),
    june5Release: json('server/assets/contract-source-releases/salaryswish-retained-2026-06-05-v1.json'),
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

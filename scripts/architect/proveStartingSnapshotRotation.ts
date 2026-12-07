/**
 * Local proof (demo emulator only): publishing a second starting snapshot
 * changes what new Worlds and fresh Sandboxes start from, and changes nothing
 * in a World created from the first.
 *
 *   FIRESTORE_EMULATOR_HOST=127.0.0.1:<port> npx tsx scripts/architect/proveStartingSnapshotRotation.ts
 *
 * Needs a current snapshot in the emulator (publishStartingSnapshot.cli.ts
 * --target=emulator). The second snapshot is a test edit, made only in the
 * emulator: one player's years of service is changed by +1.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { initializeApp } from 'firebase-admin/app';
import type { DocumentReference, Firestore } from 'firebase-admin/firestore';
import { getFirestore } from 'firebase-admin/firestore';
import { createArchitectWorldHandler } from '../../server/architectWorld';
import { createSandboxStartHandler } from '../../server/sandboxStart';
import { readCurrentStartingSnapshot } from '../../functions/src/architect/startingSnapshots';
import { publishNextStartingSnapshot } from './startingSnapshotPublisher';
import { LEAGUE_SEASON_PATH } from './contractExtensionEvidence';

const host = process.env.FIRESTORE_EMULATOR_HOST ?? '';
if (!/^127\.0\.0\.1:\d+$/.test(host)) throw new Error('Run against the local demo emulator only.');
const projectId = 'demo-architect-review';
const db = getFirestore(initializeApp({ projectId }, 'rotation-proof'));
const PLAYER = 'gary_trent_jr';
const env = {
  SCOUTZERO_WORLD_HTTP_ENABLED: 'true',
  SCOUTZERO_WORLD_LOCAL_PROOF: 'true',
  GCLOUD_PROJECT: projectId,
  FIRESTORE_EMULATOR_HOST: host,
  FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
  SCOUTZERO_WORLD_ORIGIN: 'http://127.0.0.1:5173',
  SCOUTZERO_SIMULATION_LIVE: 'true',
  SCOUTZERO_SIMULATION_PACKAGE_SOURCE: 'firestore',
} as NodeJS.ProcessEnv; // no package pins: they come from the current snapshot

const handler = createArchitectWorldHandler(
  {
    db,
    verifyToken: async () =>
      ({
        uid: 'proof-owner',
        aud: projectId,
        iss: `https://securetoken.google.com/${projectId}`,
        firebase: { sign_in_provider: 'google.com', identities: { 'google.com': ['1'] } },
      }) as never,
  },
  env
);

async function createWorld(worldId: string) {
  const res: any = { statusCode: 0, body: '', setHeader() {}, end(b: string) { this.body = b; } };
  await handler(
    {
      method: 'POST',
      headers: {
        host: '127.0.0.1:5173',
        origin: 'http://127.0.0.1:5173',
        'content-type': 'application/json',
        authorization: 'Bearer proof',
      },
      body: JSON.stringify({ worldId, worldName: worldId, description: '', userId: 'proof-owner' }),
    } as never,
    res
  );
  if (res.statusCode !== 200) throw new Error(`World ${worldId}: ${res.statusCode} ${res.body}`);
}

/** Every document under a World, as path -> data, and a digest of all of it. */
async function worldContents(worldId: string) {
  const out: Record<string, unknown> = {};
  const walk = async (ref: DocumentReference) => {
    const snap = await ref.get();
    if (snap.exists) out[ref.path] = snap.data();
    for (const collection of await ref.listCollections())
      for (const doc of await collection.listDocuments()) await walk(doc);
  };
  await walk(db.collection('architect_worlds').doc(worldId));
  const text = JSON.stringify(out, (_k, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v
  );
  return { out, documents: Object.keys(out).length, digest: createHash('sha256').update(text).digest('hex') };
}

function yearsOfServiceIn(contents: Record<string, unknown>): unknown[] {
  const found: unknown[] = [];
  const walk = (value: unknown) => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') {
      const v = value as Record<string, unknown>;
      if ((v.player_id === PLAYER || v.playerId === PLAYER || v.id === PLAYER) && 'yearsOfService' in v)
        found.push(v.yearsOfService);
      Object.values(v).forEach(walk);
    }
  };
  walk(contents);
  return [...new Set(found.map((x) => JSON.stringify(x)))].map((x) => JSON.parse(x));
}

async function sandboxCurrent(database: Firestore) {
  const res: any = { statusCode: 0, body: '', setHeader() {}, end(b: string) { this.body = b; } };
  await createSandboxStartHandler(database)({ method: 'GET', url: '/api/architect/sandbox-start' } as never, res);
  return JSON.parse(res.body);
}

const first = await readCurrentStartingSnapshot(db);
if (!first) throw new Error('Publish a first snapshot to the emulator before this proof.');
const suffix = Date.now().toString(36);
await createWorld(`proof-a-${suffix}`);
const worldA = await worldContents(`proof-a-${suffix}`);
const sandboxA = await sandboxCurrent(db);

// The second snapshot: one test edit, published through the normal path.
const json = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
const years = json('scripts/architect/data/nba-years-of-service-2026-11-14.json');
const edited = years.players.find((p: { playerId: string }) => p.playerId === PLAYER);
edited.yearsOfService = (edited.yearsOfService ?? 0) + 1;
const second = await publishNextStartingSnapshot({
  db,
  data: {
    yearsOfService: years,
    freeAgents: json('scripts/architect/data/sandbox-free-agents-2026-11-14.json'),
    june5Release: json('server/assets/contract-source-releases/salaryswish-retained-2026-06-05-v1.json'),
    contractHistory: json('scripts/architect/data/nba-contract-history-2026-11-14.json'),
    leagueSeason: json(LEAGUE_SEASON_PATH),
    optionDecisions: json(`scripts/architect/data/option-decisions-2026-11-14.json`),
    holdRights: json(`scripts/architect/data/nba-hold-rights-2026-11-14.json`),
  },
  publishedBy: 'rotation proof (emulator)',
  now: () => new Date().toISOString(),
});

await createWorld(`proof-b-${suffix}`);
const worldB = await worldContents(`proof-b-${suffix}`);
const worldAAfter = await worldContents(`proof-a-${suffix}`);
const sandboxB = await sandboxCurrent(db);
const meta = (w: typeof worldA, id: string) =>
  (w.out[`architect_worlds/${id}`] as Record<string, any>).simulationFinancialBaseline;

const result = {
  firstSnapshot: first.snapshotId,
  secondSnapshot: second.snapshotId,
  worldA: {
    startedFrom: meta(worldA, `proof-a-${suffix}`).sha256,
    [`${PLAYER} years of service`]: yearsOfServiceIn(worldA.out),
    documents: worldA.documents,
  },
  worldB: {
    startedFrom: meta(worldB, `proof-b-${suffix}`).sha256,
    [`${PLAYER} years of service`]: yearsOfServiceIn(worldB.out),
  },
  worldAUnchangedAfterSecondPublish: worldA.digest === worldAAfter.digest,
  sandbox: { before: sandboxA.startId, after: sandboxB.startId },
};
console.log(JSON.stringify(result, null, 2));
const ok =
  result.worldAUnchangedAfterSecondPublish &&
  result.worldA.startedFrom === first.financialSha256 &&
  result.worldB.startedFrom === second.financialSha256 &&
  result.worldA.startedFrom !== result.worldB.startedFrom &&
  sandboxB.startId !== sandboxA.startId &&
  sandboxB.snapshotId === second.snapshotId;
console.log(ok ? 'PROOF PASSED' : 'PROOF FAILED');
process.exit(ok ? 0 : 1);

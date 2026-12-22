/**
 * Architect's dated starting snapshots, published straight to Firestore.
 *
 * A snapshot is immutable: its private World packages (financial and draft,
 * content-addressed in `architect_privateSimulationPackages`), its public
 * Sandbox start (gzip parts) and a record naming them. One `current`
 * reference says which snapshot new Worlds and fresh Sandboxes start from.
 * Publishing writes the new snapshot, then moves the reference; nothing that
 * an earlier snapshot wrote is changed or deleted. Saved Worlds copy their
 * starting state when created, so a later snapshot never changes them.
 *
 * Rolling back is moving the reference to an earlier snapshot.
 */
import { createHash } from 'node:crypto';
import { brotliCompressSync, constants, gunzipSync, gzipSync } from 'node:zlib';
import type { Firestore } from 'firebase-admin/firestore';
import { PRIVATE_PACKAGES_COLLECTION } from './simulationPackageSource.js';

export const STARTING_SNAPSHOTS_COLLECTION = 'architect_startingSnapshots';
export const CURRENT_SNAPSHOT_ID = 'current';
export const PUBLIC_START_PARTS = 'publicStartParts';

const SHA256 = /^[0-9a-f]{64}$/;
const SNAPSHOT_ID = /^\d{4}-\d{2}-\d{2}-[0-9a-f]{8,64}$/;
const START_ID = /^scoutzero-start-[0-9a-z-]{8,80}$/;
const MAX_PACKAGE_COMPRESSED = 1_000_000;
const PART_BYTES = 700_000;
const MAX_PARTS = 8;

const sha256 = (bytes: string | Buffer) =>
  createHash('sha256').update(bytes).digest('hex');

export type CurrentStartingSnapshot = {
  snapshotId: string;
  financialSha256: string;
  draftSha256: string;
  startId: string;
  /** "sha256:<hex>" of the public start text, as the Sandbox pins it. */
  startSha256: string;
  previousSnapshotId: string | null;
};

export type PublicStartPin = Pick<
  CurrentStartingSnapshot, 'snapshotId' | 'startId' | 'startSha256'
>;

export type StartingSnapshotRecord = CurrentStartingSnapshot & {
  asOf: string;
  seasonId: string;
  publicStartParts: number;
  publicStartBytes: number;
  checks: Record<string, unknown>;
  publishedBy: string;
  publishedAt: string;
};

function isCurrent(value: unknown): value is CurrentStartingSnapshot {
  const v = value as Record<string, unknown> | null;
  return (
    !!v &&
    typeof v.snapshotId === 'string' &&
    SNAPSHOT_ID.test(v.snapshotId) &&
    typeof v.financialSha256 === 'string' &&
    SHA256.test(v.financialSha256) &&
    typeof v.draftSha256 === 'string' &&
    SHA256.test(v.draftSha256) &&
    typeof v.startId === 'string' &&
    START_ID.test(v.startId) &&
    typeof v.startSha256 === 'string' &&
    /^sha256:[0-9a-f]{64}$/.test(v.startSha256) &&
    (v.previousSnapshotId === null || typeof v.previousSnapshotId === 'string')
  );
}

const pointerFields = (value: CurrentStartingSnapshot): CurrentStartingSnapshot => ({
  snapshotId: value.snapshotId,
  financialSha256: value.financialSha256,
  draftSha256: value.draftSha256,
  startId: value.startId,
  startSha256: value.startSha256,
  previousSnapshotId: value.previousSnapshotId,
});

/** The snapshot new Worlds and fresh Sandboxes use, or null before the first publish. */
export async function readCurrentStartingSnapshot(
  db: Firestore
): Promise<CurrentStartingSnapshot | null> {
  const snapshot = await db
    .collection(STARTING_SNAPSHOTS_COLLECTION)
    .doc(CURRENT_SNAPSHOT_ID)
    .get();
  if (!snapshot.exists) return null;
  const data = snapshot.data();
  if (!isCurrent(data)) throw new Error('The current starting snapshot reference is malformed.');
  return pointerFields(data);
}

/**
 * The package pins for a new World: the current snapshot's, or the deployment's
 * configured pins before any snapshot has been published.
 */
export async function resolveSimulationPins(
  db: Firestore,
  env: NodeJS.ProcessEnv
): Promise<{
  financialSha256: string;
  draftSha256: string;
  snapshotId: string | null;
  publicStart?: PublicStartPin;
}> {
  const current = await readCurrentStartingSnapshot(db);
  if (current)
    return {
      financialSha256: current.financialSha256,
      draftSha256: current.draftSha256,
      snapshotId: current.snapshotId,
      publicStart: {
        snapshotId: current.snapshotId,
        startId: current.startId,
        startSha256: current.startSha256,
      },
    };
  const financialSha256 = env.SCOUTZERO_SIMULATION_FINANCIAL_SHA256 ?? '';
  const draftSha256 = env.SCOUTZERO_SIMULATION_DRAFT_SHA256 ?? '';
  if (!SHA256.test(financialSha256) || !SHA256.test(draftSha256))
    throw new Error('No starting snapshot is published or configured.');
  return { financialSha256, draftSha256, snapshotId: null };
}

/** The public Sandbox start text of a snapshot, verified against its pin. */
export async function readPublicStart(
  db: Firestore,
  current: Pick<CurrentStartingSnapshot, 'snapshotId' | 'startSha256'>
): Promise<string> {
  const record = await db
    .collection(STARTING_SNAPSHOTS_COLLECTION)
    .doc(current.snapshotId)
    .get();
  const parts = Number(record.data()?.publicStartParts);
  if (!record.exists || !Number.isInteger(parts) || parts < 1 || parts > MAX_PARTS)
    throw new Error('The starting snapshot record is missing or malformed.');
  const chunks: Buffer[] = [];
  for (let index = 0; index < parts; index += 1) {
    const part = await record.ref.collection(PUBLIC_START_PARTS).doc(String(index)).get();
    const bytes = part.data()?.gzip;
    if (!Buffer.isBuffer(bytes)) throw new Error('A public start part is missing.');
    chunks.push(bytes);
  }
  const text = gunzipSync(Buffer.concat(chunks), { maxOutputLength: 64 * 1024 * 1024 }).toString('utf8');
  if (`sha256:${sha256(text)}` !== current.startSha256)
    throw new Error('The public start does not match its snapshot.');
  return text;
}

export type PublishStartingSnapshotInput = {
  snapshotId: string;
  asOf: string;
  seasonId: string;
  financialBytes: Buffer;
  draftBytes: Buffer;
  startId: string;
  publicStartText: string;
  checks: Record<string, unknown>;
  publishedBy: string;
  now: () => string;
  /** Move the reference only if it still names this snapshot (null: none yet). */
  expectedCurrentSnapshotId?: string | null;
};

async function putPackage(db: Firestore, kind: 'financial' | 'draft', bytes: Buffer) {
  const digest = sha256(bytes);
  const ref = db.collection(PRIVATE_PACKAGES_COLLECTION).doc(`${kind}-${digest}`);
  const existing = await ref.get();
  if (existing.exists) {
    // Content-addressed: an existing document must hold exactly these bytes.
    const stored = existing.data()?.brotli;
    const { brotliDecompressSync } = await import('node:zlib');
    if (
      !Buffer.isBuffer(stored) ||
      sha256(brotliDecompressSync(stored, { maxOutputLength: 32 * 1024 * 1024 })) !== digest
    )
      throw new Error(`The stored ${kind} package ${digest} does not match its name.`);
    return { digest, created: false };
  }
  const brotli = brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } });
  if (brotli.length > MAX_PACKAGE_COMPRESSED)
    throw new Error(`The compressed ${kind} package exceeds the Firestore limit.`);
  await ref.create({ brotli });
  return { digest, created: true };
}

/**
 * Writes a snapshot (packages, public start, record) and moves the current
 * reference to it. Re-running with the same snapshot is safe: existing
 * documents are verified, never overwritten.
 */
export async function publishStartingSnapshot(
  db: Firestore,
  input: PublishStartingSnapshotInput
): Promise<{ snapshot: StartingSnapshotRecord; packagesCreated: number; referenceMoved: boolean }> {
  if (!SNAPSHOT_ID.test(input.snapshotId)) throw new Error('Invalid snapshot ID.');
  if (!START_ID.test(input.startId)) throw new Error('Invalid public start ID.');
  const financial = await putPackage(db, 'financial', input.financialBytes);
  const draft = await putPackage(db, 'draft', input.draftBytes);

  const gzip = gzipSync(Buffer.from(input.publicStartText, 'utf8'), { level: 9 });
  const parts: Buffer[] = [];
  for (let at = 0; at < gzip.length; at += PART_BYTES) parts.push(gzip.subarray(at, at + PART_BYTES));
  if (parts.length > MAX_PARTS) throw new Error('The public start is too large.');

  const recordRef = db.collection(STARTING_SNAPSHOTS_COLLECTION).doc(input.snapshotId);
  const currentRef = db.collection(STARTING_SNAPSHOTS_COLLECTION).doc(CURRENT_SNAPSHOT_ID);
  const previous = await readCurrentStartingSnapshot(db);
  const record: StartingSnapshotRecord = {
    snapshotId: input.snapshotId,
    financialSha256: financial.digest,
    draftSha256: draft.digest,
    startId: input.startId,
    startSha256: `sha256:${sha256(input.publicStartText)}`,
    previousSnapshotId: previous?.snapshotId === input.snapshotId
      ? previous.previousSnapshotId
      : previous?.snapshotId ?? null,
    asOf: input.asOf,
    seasonId: input.seasonId,
    publicStartParts: parts.length,
    publicStartBytes: Buffer.byteLength(input.publicStartText),
    checks: input.checks,
    publishedBy: input.publishedBy,
    publishedAt: input.now(),
  };

  const existing = await recordRef.get();
  if (existing.exists) {
    const data = existing.data() ?? {};
    if (
      data.financialSha256 !== record.financialSha256 ||
      data.draftSha256 !== record.draftSha256 ||
      data.startSha256 !== record.startSha256
    )
      throw new Error(`Snapshot ${input.snapshotId} already exists with different contents.`);
    Object.assign(record, data);
  } else {
    const batch = db.batch();
    parts.forEach((part, index) =>
      batch.create(recordRef.collection(PUBLIC_START_PARTS).doc(String(index)), { gzip: part })
    );
    // The record last in the batch: it exists only with all its parts.
    batch.create(recordRef, record);
    await batch.commit();
  }

  const referenceMoved = await db.runTransaction(async (tx) => {
    const current = await tx.get(currentRef);
    const currentId = current.exists ? (current.data()?.snapshotId as string) : null;
    if (
      input.expectedCurrentSnapshotId !== undefined &&
      currentId !== input.expectedCurrentSnapshotId &&
      currentId !== input.snapshotId
    )
      throw new Error(
        `The current snapshot changed to ${String(currentId)} during publication; nothing was moved.`
      );
    if (currentId === input.snapshotId) return false;
    tx.set(currentRef, { ...pointerFields(record), updatedAt: input.now() });
    return true;
  });
  return {
    snapshot: record,
    packagesCreated: Number(financial.created) + Number(draft.created),
    referenceMoved,
  };
}

/**
 * Points the current reference back at an earlier, intact snapshot. With
 * `checkOnly`, verifies the snapshot and writes nothing.
 */
export async function moveCurrentStartingSnapshot(
  db: Firestore,
  snapshotId: string,
  now: () => string,
  options: { checkOnly?: boolean } = {}
): Promise<CurrentStartingSnapshot> {
  const record = await db.collection(STARTING_SNAPSHOTS_COLLECTION).doc(snapshotId).get();
  if (!record.exists || !isCurrent(record.data()))
    throw new Error(`Snapshot ${snapshotId} does not exist.`);
  const target = pointerFields(record.data() as CurrentStartingSnapshot);
  for (const kind of ['financial', 'draft'] as const) {
    const pkg = await db
      .collection(PRIVATE_PACKAGES_COLLECTION)
      .doc(`${kind}-${kind === 'financial' ? target.financialSha256 : target.draftSha256}`)
      .get();
    if (!pkg.exists) throw new Error(`Snapshot ${snapshotId} is missing its ${kind} package.`);
  }
  await readPublicStart(db, target);
  if (options.checkOnly) return target;
  await db
    .collection(STARTING_SNAPSHOTS_COLLECTION)
    .doc(CURRENT_SNAPSHOT_ID)
    .set({ ...target, updatedAt: now() });
  return target;
}

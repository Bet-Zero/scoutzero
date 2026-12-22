import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  CURRENT_SNAPSHOT_ID,
  STARTING_SNAPSHOTS_COLLECTION,
  moveCurrentStartingSnapshot,
  publishStartingSnapshot,
  readCurrentStartingSnapshot,
  readPublicStart,
  resolveSimulationPins,
} from '../../functions/src/architect/startingSnapshots';

/** Just enough Firestore for the snapshot module: docs, create, set, batch, transaction. */
// Like Firestore, stored bytes come back as Buffers; nested values are copied.
const copy = (data: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(data).map(([k, v]) => [k, Buffer.isBuffer(v) ? Buffer.from(v) : structuredClone(v)])
  );

function memoryDb() {
  const docs = new Map<string, Record<string, unknown>>();
  const ref = (path: string): any => ({
    path,
    get: async () => snap(path),
    create: async (data: Record<string, unknown>) => {
      if (docs.has(path)) throw new Error(`exists: ${path}`);
      docs.set(path, copy(data));
    },
    set: async (data: Record<string, unknown>) => void docs.set(path, copy(data)),
    collection: (name: string) => collection(`${path}/${name}`),
  });
  const snap = (path: string) => ({
    exists: docs.has(path),
    data: () => (docs.has(path) ? copy(docs.get(path)!) : undefined),
    ref: ref(path),
  });
  const collection = (path: string) => ({ doc: (id: string) => ref(`${path}/${id}`) });
  const db: any = {
    docs,
    collection,
    batch: () => {
      const ops: (() => void)[] = [];
      return {
        create: (r: any, data: Record<string, unknown>) =>
          ops.push(() => {
            if (docs.has(r.path)) throw new Error(`exists: ${r.path}`);
            docs.set(r.path, copy(data));
          }),
        commit: async () => ops.forEach((op) => op()),
      };
    },
    runTransaction: async (fn: (tx: any) => Promise<unknown>) =>
      fn({ get: async (r: any) => snap(r.path), set: (r: any, d: any) => docs.set(r.path, copy(d)) }),
  };
  return db;
}

const now = () => '2026-12-06T00:00:00.000Z';
const hex = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');

function snapshotInput(label: string, over: Record<string, unknown> = {}) {
  const financialBytes = Buffer.from(JSON.stringify({ financial: label }));
  const draftBytes = Buffer.from(JSON.stringify({ draft: 'same' }));
  const publicStartText = JSON.stringify({ start: label, filler: 'x'.repeat(2_000_000) });
  return {
    snapshotId: `2026-11-14-${hex(financialBytes).slice(0, 8)}`,
    asOf: '2026-11-14T09:28:06.158Z',
    seasonId: '2026-27',
    financialBytes,
    draftBytes,
    startId: `scoutzero-start-2026-11-14-${hex(financialBytes).slice(0, 8)}`,
    publicStartText,
    checks: { parity: 'ok' },
    publishedBy: 'test',
    now,
    ...over,
  };
}

describe('starting snapshots', () => {
  it('falls back to the configured pins before the first snapshot', async () => {
    const db = memoryDb();
    expect(await readCurrentStartingSnapshot(db)).toBeNull();
    await expect(resolveSimulationPins(db, {})).rejects.toThrow(/No starting snapshot/);
    expect(
      await resolveSimulationPins(db, {
        SCOUTZERO_SIMULATION_FINANCIAL_SHA256: 'a'.repeat(64),
        SCOUTZERO_SIMULATION_DRAFT_SHA256: 'b'.repeat(64),
      })
    ).toEqual({ financialSha256: 'a'.repeat(64), draftSha256: 'b'.repeat(64), snapshotId: null });
  });

  it('publishes a second snapshot without changing the first, and moves the reference', async () => {
    const db = memoryDb();
    const first = snapshotInput('A');
    const a = await publishStartingSnapshot(db, { ...first, expectedCurrentSnapshotId: null });
    expect(a.referenceMoved).toBe(true);
    expect(a.packagesCreated).toBe(2);
    const frozen = new Map(db.docs);

    const second = snapshotInput('B');
    const b = await publishStartingSnapshot(db, {
      ...second,
      expectedCurrentSnapshotId: first.snapshotId,
    });
    expect(b.packagesCreated).toBe(1); // the unchanged draft package is reused
    expect(b.snapshot.previousSnapshotId).toBe(first.snapshotId);

    // Nothing the first snapshot wrote changed.
    for (const [path, data] of frozen) {
      if (path.endsWith(`/${CURRENT_SNAPSHOT_ID}`)) continue;
      expect(db.docs.get(path), path).toEqual(data);
    }
    const current = await readCurrentStartingSnapshot(db);
    expect(current?.snapshotId).toBe(second.snapshotId);
    const pins = await resolveSimulationPins(db, {});
    expect(pins.financialSha256).toBe(hex(second.financialBytes));
    expect(pins.publicStart).toEqual({
      snapshotId: second.snapshotId,
      startId: b.snapshot.startId,
      startSha256: b.snapshot.startSha256,
    });
    // The public start is stored in parts and reassembled exactly.
    expect(b.snapshot.publicStartParts).toBeGreaterThanOrEqual(1);
    expect(await readPublicStart(db, current!)).toBe(second.publicStartText);
    expect(await readPublicStart(db, a.snapshot)).toBe(first.publicStartText);
  });

  it('is safe to re-run, refuses a changed snapshot and a concurrent move', async () => {
    const db = memoryDb();
    const first = snapshotInput('A');
    await publishStartingSnapshot(db, first);
    const again = await publishStartingSnapshot(db, first);
    expect(again).toMatchObject({ packagesCreated: 0, referenceMoved: false });
    await expect(
      publishStartingSnapshot(db, { ...first, publicStartText: '{"changed":true}' })
    ).rejects.toThrow(/already exists with different contents/);
    await expect(
      publishStartingSnapshot(db, { ...snapshotInput('B'), expectedCurrentSnapshotId: null })
    ).rejects.toThrow(/changed .* during publication/);
  });

  it('refuses a stored package whose bytes do not match its name', async () => {
    const db = memoryDb();
    const input = snapshotInput('A');
    db.docs.set(
      `architect_privateSimulationPackages/financial-${hex(input.financialBytes)}`,
      { brotli: Buffer.from('not it') }
    );
    await expect(publishStartingSnapshot(db, input)).rejects.toThrow();
    expect(db.docs.has(`${STARTING_SNAPSHOTS_COLLECTION}/${CURRENT_SNAPSHOT_ID}`)).toBe(false);
  });

  it('rolls back by moving the reference to an earlier snapshot', async () => {
    const db = memoryDb();
    const first = snapshotInput('A');
    await publishStartingSnapshot(db, first);
    await publishStartingSnapshot(db, snapshotInput('B'));
    const second = (await readCurrentStartingSnapshot(db))!.snapshotId;
    // A check-only roll back verifies the target and moves nothing.
    expect((await moveCurrentStartingSnapshot(db, first.snapshotId, now, { checkOnly: true })).snapshotId).toBe(
      first.snapshotId
    );
    expect((await readCurrentStartingSnapshot(db))?.snapshotId).toBe(second);
    await moveCurrentStartingSnapshot(db, first.snapshotId, now);
    expect((await readCurrentStartingSnapshot(db))?.snapshotId).toBe(first.snapshotId);
    await expect(moveCurrentStartingSnapshot(db, '2026-01-01-deadbeef', now)).rejects.toThrow(
      /does not exist/
    );
  });
});

describe('the Sandbox start endpoint and loader', () => {
  const call = async (handler: any, url: string, method = 'GET') => {
    const headers: Record<string, string> = {};
    const res: any = {
      statusCode: 0,
      headersSent: false,
      setHeader: (k: string, v: string) => (headers[k.toLowerCase()] = v),
      end(body: Buffer | string) {
        this.body = body;
      },
    };
    await handler({ method, url } as any, res);
    return { status: res.statusCode, headers, body: res.body };
  };

  it('serves the current reference and an immutable, verified start', async () => {
    const { createSandboxStartHandler } = await import('../../server/sandboxStart');
    const { gunzipSync } = await import('node:zlib');
    const db = memoryDb();
    const handler = createSandboxStartHandler(db);
    expect((await call(handler, '/api/architect/sandbox-start')).status).toBe(404);

    const input = snapshotInput('A');
    await publishStartingSnapshot(db, input);
    const current = await call(handler, '/api/architect/sandbox-start');
    expect(current.status).toBe(200);
    expect(current.headers['cache-control']).toMatch(/max-age=60/);
    const ref = JSON.parse(current.body);
    expect(ref).toEqual({
      snapshotId: input.snapshotId,
      startId: input.startId,
      startSha256: `sha256:${hex(input.publicStartText)}`,
    });

    const start = await call(handler, `/api/architect/sandbox-start?snapshot=${ref.snapshotId}`);
    expect(start.headers['content-encoding']).toBe('gzip');
    expect(start.headers['cache-control']).toMatch(/immutable/);
    expect(gunzipSync(start.body).toString('utf8')).toBe(input.publicStartText);

    expect((await call(handler, '/api/architect/sandbox-start?snapshot=../x')).status).toBe(400);
    expect((await call(handler, '/api/architect/sandbox-start', 'POST')).status).toBe(405);
  });

  it('the browser uses the served start, or the bundled one when none is reachable', async () => {
    const mod = await import('../../src/features/architect/workspace/sandboxStart');
    const respond = (body: unknown, ok = true) =>
      (async () => ({ ok, json: async () => body })) as unknown as typeof fetch;
    const pin = await mod.resolveSandboxStartPin(
      respond({
        snapshotId: '2026-12-06-13d20c35',
        startId: 'scoutzero-start-2026-12-06-13d20c35',
        startSha256: `sha256:${'c'.repeat(64)}`,
      })
    );
    expect(pin).toEqual({
      startId: 'scoutzero-start-2026-12-06-13d20c35',
      url: '/api/architect/sandbox-start?snapshot=2026-12-06-13d20c35',
      sha256: `sha256:${'c'.repeat(64)}`,
    });
    // No snapshot yet, a malformed answer, or no server: the bundled start.
    expect(await mod.resolveSandboxStartPin(respond({ error: 'no-snapshot' }, false))).toBe(
      mod.SANDBOX_START_PIN
    );
    expect(await mod.resolveSandboxStartPin(respond({ snapshotId: '../x' }))).toBe(
      mod.SANDBOX_START_PIN
    );
    const offline = (async () => {
      throw new TypeError('offline');
    }) as unknown as typeof fetch;
    expect(await mod.resolveSandboxStartPin(offline)).toBe(mod.SANDBOX_START_PIN);
  });
});

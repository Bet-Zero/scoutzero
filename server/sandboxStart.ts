/**
 * Serves the Sandbox's starting data from the current starting snapshot, so a
 * new snapshot reaches fresh Sandboxes without a code change or redeploy.
 *
 *   GET /api/architect/sandbox-start            -> { startId, startSha256, snapshotId }
 *   GET /api/architect/sandbox-start?snapshot=… -> that snapshot's public start (gzip)
 *
 * The public start carries no source identity (docs/operations/
 * SANDBOX_STARTING_DATA.md). Visitors never read Firestore themselves: this
 * server reads it with the World server's identity. A snapshot's start never
 * changes, so it is cached for a year; the current reference for a minute.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { gzipSync } from 'node:zlib';
import type { Firestore } from 'firebase-admin/firestore';
import {
  readCurrentStartingSnapshot,
  readPublicStart,
  STARTING_SNAPSHOTS_COLLECTION,
} from '../functions/src/architect/startingSnapshots.js';
import { worldDatabase } from './architectWorld.js';

const SNAPSHOT_ID = /^\d{4}-\d{2}-\d{2}-[0-9a-f]{8,64}$/;

export function createSandboxStartHandler(db: Firestore) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    const reply = (status: number, body: unknown, cache = 'no-store') => {
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', cache);
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      reply(405, { error: 'method-not-allowed' });
      return;
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    const snapshotId = url.searchParams.get('snapshot');
    if (snapshotId === null) {
      const current = await readCurrentStartingSnapshot(db);
      if (!current) {
        reply(404, { error: 'no-snapshot' }, 'public, max-age=60');
        return;
      }
      reply(
        200,
        { snapshotId: current.snapshotId, startId: current.startId, startSha256: current.startSha256 },
        'public, max-age=60, s-maxage=60'
      );
      return;
    }
    if (!SNAPSHOT_ID.test(snapshotId)) {
      reply(400, { error: 'bad-snapshot' });
      return;
    }
    const record = await db.collection(STARTING_SNAPSHOTS_COLLECTION).doc(snapshotId).get();
    const data = record.data();
    if (!record.exists || typeof data?.startSha256 !== 'string') {
      reply(404, { error: 'unknown-snapshot' });
      return;
    }
    const text = await readPublicStart(db, { snapshotId, startSha256: data.startSha256 });
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Cache-Control', 'public, max-age=31536000, s-maxage=31536000, immutable');
    res.end(gzipSync(text, { level: 6 }));
  };
}

let handler: ReturnType<typeof createSandboxStartHandler> | undefined;
export async function serveSandboxStart(req: IncomingMessage, res: ServerResponse) {
  try {
    if (!handler) {
      const db = worldDatabase(process.env);
      if (!db) {
        res.statusCode = 404;
        res.end();
        return;
      }
      handler = createSandboxStartHandler(db);
    }
    await handler(req, res);
  } catch (error) {
    console.error(
      `[sandbox-start] failed: ${error instanceof Error ? error.message.slice(0, 200) : typeof error}`
    );
    if (!res.headersSent) {
      res.statusCode = 503;
      res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify({ error: 'unavailable' }));
    }
  }
}

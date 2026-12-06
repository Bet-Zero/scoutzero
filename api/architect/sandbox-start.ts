import type { IncomingMessage, ServerResponse } from 'node:http';
import { serveSandboxStart } from '../../server/sandboxStart.js';

/** Adapter only: the Sandbox's current starting data (server/sandboxStart.ts). */
export default async function handler(req: IncomingMessage, res: ServerResponse) {
  await serveSandboxStart(req, res);
}

/**
 * This browser's Sandbox starts from the pinned public release through the
 * saved-World starting builder, reopens from its own stored baseline without
 * refetching the release, and Reset starts a clean generation.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listWorldContractBaselines } from '@/features/architect/utils/contractSource/worldContractBaseline';
import { getWorldMetadata } from '@/features/architect/utils/worldManager.core';
import {
  SANDBOX_OWNER,
  openBrowserSandbox,
  resetBrowserSandbox,
} from '@/features/architect/workspace/browserSandbox';
import {
  SANDBOX_START_PIN,
  parseSandboxStart,
} from '@/features/architect/workspace/sandboxStart';
import { createMemorySandboxStorage } from '@/features/architect/workspace/sandboxStore';
import {
  getActiveSandbox,
  registerActiveSandbox,
} from '@/features/architect/workspace/workspaceRegistry';

const START = join(
  __dirname,
  '../../../public/architect/sandbox-starts/scoutzero-start-2026-11-14-v1.json'
);
const startText = readFileSync(START, 'utf8');
const loadStart = vi.fn(async () => parseSandboxStart(startText));
const now = () => '2026-11-29T12:00:00.000Z';

afterEach(() => {
  registerActiveSandbox(null);
  loadStart.mockClear();
});

describe('browser Sandbox', () => {
  it('builds a new Sandbox from the pinned starting data like a current World', async () => {
    const storage = createMemorySandboxStorage();
    const store = await openBrowserSandbox({
      storage,
      loadStart,
      now,
      newInstanceId: () => 'abc123def456',
    });
    expect(getActiveSandbox()).toBe(store);
    expect(store.scopeId).toBe('sandbox-abc123def456-g1');
    expect(store.version.sourceVersion).toBe(SANDBOX_START_PIN.startId);
    expect(loadStart).toHaveBeenCalledTimes(1);

    const metadata = await getWorldMetadata(store.scopeId);
    expect(metadata).toMatchObject({
      worldId: store.scopeId,
      createdBy: SANDBOX_OWNER,
      asOfDate: '2026-11-14',
      currentSeason: '2026-27',
    });
    const shards = await listWorldContractBaselines(store.scopeId);
    expect(new Set(shards.map((shard) => shard.teamId)).size).toBeGreaterThan(29);
    // Every team snapshot comes from the starting data, as in a current World.
    expect(await store.list('teams')).toHaveLength(30);
  });

  it('reopens from this browser without refetching the starting data', async () => {
    const storage = createMemorySandboxStorage();
    const first = await openBrowserSandbox({ storage, loadStart, now });
    await first.runTransaction(async (tx) => {
      tx.update('', { lastModifiedTeams: ['LAL'] });
    });
    loadStart.mockClear();
    registerActiveSandbox(null);

    const reopened = await openBrowserSandbox({ storage, loadStart, now });
    expect(loadStart).not.toHaveBeenCalled();
    expect(reopened.scopeId).toBe(first.scopeId);
    expect(await reopened.get('')).toMatchObject({ lastModifiedTeams: ['LAL'] });
  });

  it('Reset starts a clean generation and retires the old scope', async () => {
    const storage = createMemorySandboxStorage();
    const first = await openBrowserSandbox({ storage, loadStart, now });
    await first.runTransaction(async (tx) => {
      tx.update('', { lastModifiedTeams: ['LAL'] });
    });

    const reset = await resetBrowserSandbox({ storage, loadStart, now });
    expect(reset.version.generation).toBe(2);
    expect(reset.scopeId).not.toBe(first.scopeId);
    expect(getActiveSandbox()).toBe(reset);
    expect(await reset.get('')).not.toHaveProperty('lastModifiedTeams');
    await expect(getWorldMetadata(first.scopeId)).rejects.toThrow(
      /no longer active/
    );
  });
});

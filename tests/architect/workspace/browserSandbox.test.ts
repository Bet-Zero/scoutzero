/**
 * This browser's Sandbox starts from the pinned public release through the
 * saved-World starting builder, reopens from its own stored baseline without
 * refetching the release, and Reset starts a clean generation.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BUNDLED_CONTRACT_SOURCE_RELEASE_PIN,
  verifyContractSourceRelease,
} from '@/features/architect/utils/contractSource/contractSourceRelease';
import { listWorldContractBaselines } from '@/features/architect/utils/contractSource/worldContractBaseline';
import { getWorldMetadata } from '@/features/architect/utils/worldManager.core';
import {
  SANDBOX_OWNER,
  openBrowserSandbox,
  resetBrowserSandbox,
  sandboxSourceVersion,
} from '@/features/architect/workspace/browserSandbox';
import { createMemorySandboxStorage } from '@/features/architect/workspace/sandboxStore';
import {
  getActiveSandbox,
  registerActiveSandbox,
} from '@/features/architect/workspace/workspaceRegistry';

const RELEASE = join(
  __dirname,
  '../../../public/architect/contract-source-releases/salaryswish-retained-2026-06-05-v1.json'
);
const loadRelease = vi.fn(async () =>
  verifyContractSourceRelease(JSON.parse(readFileSync(RELEASE, 'utf8')))
);
const now = () => '2026-11-29T12:00:00.000Z';

afterEach(() => {
  registerActiveSandbox(null);
  loadRelease.mockClear();
});

describe('browser Sandbox', () => {
  it('builds a new Sandbox from the pinned release like a no-package World', async () => {
    const storage = createMemorySandboxStorage();
    const store = await openBrowserSandbox({
      storage,
      loadRelease,
      now,
      newInstanceId: () => 'abc123def456',
    });
    expect(getActiveSandbox()).toBe(store);
    expect(store.scopeId).toBe('sandbox-abc123def456-g1');
    expect(store.version.sourceVersion).toBe(
      sandboxSourceVersion(BUNDLED_CONTRACT_SOURCE_RELEASE_PIN)
    );
    expect(loadRelease).toHaveBeenCalledTimes(1);

    const metadata = await getWorldMetadata(store.scopeId);
    expect(metadata).toMatchObject({
      worldId: store.scopeId,
      createdBy: SANDBOX_OWNER,
      asOfDate: '2026-06-05',
      currentSeason: '2025-26',
    });
    const shards = await listWorldContractBaselines(store.scopeId);
    expect(new Set(shards.map((shard) => shard.teamId)).size).toBeGreaterThan(29);
    // A no-package World stores no team snapshots; teams come from base teams.
    expect(await store.list('teams')).toEqual([]);
  });

  it('reopens from this browser without refetching the release', async () => {
    const storage = createMemorySandboxStorage();
    const first = await openBrowserSandbox({ storage, loadRelease, now });
    await first.runTransaction(async (tx) => {
      tx.update('', { lastModifiedTeams: ['LAL'] });
    });
    loadRelease.mockClear();
    registerActiveSandbox(null);

    const reopened = await openBrowserSandbox({ storage, loadRelease, now });
    expect(loadRelease).not.toHaveBeenCalled();
    expect(reopened.scopeId).toBe(first.scopeId);
    expect(await reopened.get('')).toMatchObject({ lastModifiedTeams: ['LAL'] });
  });

  it('Reset starts a clean generation and retires the old scope', async () => {
    const storage = createMemorySandboxStorage();
    const first = await openBrowserSandbox({ storage, loadRelease, now });
    await first.runTransaction(async (tx) => {
      tx.update('', { lastModifiedTeams: ['LAL'] });
    });

    const reset = await resetBrowserSandbox({ storage, loadRelease, now });
    expect(reset.version.generation).toBe(2);
    expect(reset.scopeId).not.toBe(first.scopeId);
    expect(getActiveSandbox()).toBe(reset);
    expect(await reset.get('')).not.toHaveProperty('lastModifiedTeams');
    await expect(getWorldMetadata(first.scopeId)).rejects.toThrow(
      /no longer active/
    );
  });
});

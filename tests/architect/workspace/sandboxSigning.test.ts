/**
 * Free-agent signings in the Sandbox: the saved-World signing pipeline runs
 * on the real starting data and commits to this browser. A signing puts the
 * player on the team, uses the exception, and takes him out of the Sandbox's
 * free-agent pool in the same commit. Signings that need inputs the pool does
 * not have yet (years of service) stop with nothing saved.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@/firebaseConfig', () => ({
  isSyntheticDraftReviewEnvironment: () => false,
  isGovernedDraftFixtureEnvironment: () => false,
  isSimulationDraftLiveEnabled: () => true,
  db: {},
  functions: {},
  auth: {},
}));

import { applyWorldMutation } from '@/features/architect/utils/mutationPipeline';
import { getTeam } from '@/features/architect/utils/teamLoader';
import { openBrowserSandbox } from '@/features/architect/workspace/browserSandbox';
import {
  parseSandboxStart,
  type SandboxStart,
} from '@/features/architect/workspace/sandboxStart';
import { createMemorySandboxStorage } from '@/features/architect/workspace/sandboxStore';
import { registerActiveSandbox } from '@/features/architect/workspace/workspaceRegistry';
import { loadSandboxFreeAgents } from '@/features/architect/workspace/sandboxFreeAgentPool';

const FILE = join(
  __dirname,
  '../../../public/architect/sandbox-starts/scoutzero-start-2026-11-14-v2.json'
);
let start: SandboxStart;

beforeAll(async () => {
  start = await parseSandboxStart(readFileSync(FILE, 'utf8'));
});
afterEach(() => registerActiveSandbox(null));

type Row = Record<string, unknown>;

const openReal = () =>
  openBrowserSandbox({
    storage: createMemorySandboxStorage(),
    loadStart: async () => start,
    now: () => '2026-12-01T00:00:00.000Z',
  });

function sign(
  scopeId: string,
  teamCode: string,
  playerId: string,
  signedUsing: string,
  salary: number
) {
  return applyWorldMutation({
    userId: 'anonymous-visitor',
    worldId: scopeId,
    seasonId: '2026-27',
    mutationType: 'signFreeAgent',
    operationId: `sandbox_sign_${teamCode}_${playerId}`,
    payload: {
      teamCode,
      playerId,
      asOfDate: '2026-11-14',
      signedUsing,
      contract: {
        contractType: 'Standard',
        years: 1,
        contractYears: 1,
        totalValue: salary,
        signedUsing,
        salariesByYear: [
          { season: '2026-27', salary, capHit: salary, guaranteed: true },
        ],
      },
    },
  });
}

describe('free-agent signings in the Sandbox', { timeout: 120_000 }, () => {
  it('signs a free agent with the Mid-Level Exception and takes him off the pool', async () => {
    const store = await openReal();
    const before = (await getTeam(store.scopeId, 'POR')) as Row;
    const mleBefore = (before.exceptions as { mle: Row }).mle;

    const result = await sign(store.scopeId, 'POR', 'aaron_holiday', 'Full MLE', 5_000_000);
    expect(result.error ?? null).toBeNull();

    const por = (await getTeam(store.scopeId, 'POR')) as Row;
    const signed = (por.players as Row[]).find((p) => p.id === 'aaron_holiday');
    expect(signed).toBeDefined();
    expect((por.exceptions as { mle: Row }).mle).toMatchObject({
      usedAmount: Number(mleBefore.usedAmount) + 5_000_000,
      remainingAmount: Number(mleBefore.remainingAmount) - 5_000_000,
    });
    expect(await store.get('freeAgents/aaron_holiday')).toBeNull();
    expect((await loadSandboxFreeAgents(store)).map((agent) => agent.id)).not.toContain(
      'aaron_holiday'
    );
    expect(store.version.revision).toBe(1);

    // He is no longer a free agent: a second signing is refused.
    const again = await sign(store.scopeId, 'NYK', 'aaron_holiday', 'Full MLE', 1_000_000);
    expect(again.success).toBe(false);
    expect(store.version.revision).toBe(1);
  });

  it('stops a minimum signing that needs years of service, with nothing saved', async () => {
    const store = await openReal();
    const result = await sign(store.scopeId, 'POR', 'alec_burks', 'Minimum', 2_500_000);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/years of service/i);
    expect(await store.get('freeAgents/alec_burks')).not.toBeNull();
    expect(store.version.revision).toBe(0);
  });

  it('refuses a signing that would overfill the roster', async () => {
    const store = await openReal();
    // Detroit carries 15 Standard players.
    const result = await sign(store.scopeId, 'DET', 'alec_burks', 'Full MLE', 5_000_000);
    expect(result.success).toBe(false);
    expect(JSON.stringify(result)).toMatch(/15-player roster limit/);
    expect(store.version.revision).toBe(0);
  });
});

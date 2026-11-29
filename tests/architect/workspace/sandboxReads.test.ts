/**
 * Sandbox reads go through the existing world loaders. A Sandbox built from
 * the real June 5 contract release answers the same governed questions a
 * saved world created from that release would: metadata, contract baseline,
 * team snapshots and the governed trade-salary basis.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { verifyContractSourceRelease } from '@/features/architect/utils/contractSource/contractSourceRelease';
import { listWorldContractBaselines } from '@/features/architect/utils/contractSource/worldContractBaseline';
import { getWorldMetadata } from '@/features/architect/utils/worldManager.core';
import { getLeague, getTeam } from '@/features/architect/utils/teamLoader';
import { loadWorldGovernedTradeSalaryBasisEntries } from '@/features/architect/utils/tradeMachine/utils/governedTradeSalaryBasis';
import {
  createMemorySandboxStorage,
  openSandbox,
} from '@/features/architect/workspace/sandboxStore';
import { baselineFromStartingPlan } from '@/features/architect/workspace/sandboxBaseline';
import {
  registerActiveSandbox,
  sandboxStoreForScope,
} from '@/features/architect/workspace/workspaceRegistry';
import { planFreshWorld } from '../../../functions/src/architect/startingWorldDocuments';
import type { TrustedContractRelease } from '../../../functions/src/architect/contractBaselineDocuments';

const NOW = () => '2026-11-29T12:00:00.000Z';
const RELEASE = join(
  __dirname,
  '../../../public/architect/contract-source-releases/salaryswish-retained-2026-06-05-v1.json'
);

async function sandboxFromJune5() {
  const release = await verifyContractSourceRelease(
    JSON.parse(readFileSync(RELEASE, 'utf8'))
  );
  const byTeam = new Map<string, string[]>();
  for (const record of release.records) {
    if (record.teamId === 'FREE') continue;
    const ids = byTeam.get(record.teamId) ?? [];
    ids.push(record.playerId);
    byTeam.set(record.teamId, ids);
  }
  // A synthetic SIMULATION financial package: full 30-team snapshots whose
  // rosters are the release's own players, as the real package carries.
  const teams = Object.fromEntries(
    [...byTeam.entries()].map(([code, ids]) => [
      code,
      {
        teamCode: code,
        roster: ids,
        players: ids.map((id) => ({ id, player_id: id, bio: {} })),
      },
    ])
  );
  const store = await openSandbox({
    storage: createMemorySandboxStorage(),
    currentSourceVersion: release.releaseId,
    now: NOW,
    newInstanceId: () => 'abc123def456',
    buildBaseline: async (_version, scopeId) =>
      baselineFromStartingPlan(
        planFreshWorld({
          worldId: scopeId,
          worldName: 'Sandbox',
          description: '',
          userId: 'local',
          season: '2025-26',
          release: release as unknown as TrustedContractRelease,
          simulation: {
            asOf: release.effectiveAt,
            seasonId: '2025-26',
            teams,
          },
          fixture: null,
          simulationDraft: null,
          financialSha256: 'c'.repeat(64),
          serverTimestamp: NOW,
        })
      ),
  });
  registerActiveSandbox(store);
  return { store, byTeam };
}

afterEach(() => registerActiveSandbox(null));

describe('Sandbox through the existing world loaders', () => {
  it('serves world metadata and the governed contract baseline', async () => {
    const { store } = await sandboxFromJune5();
    const metadata = await getWorldMetadata(store.scopeId);
    expect(metadata).toMatchObject({
      worldId: store.scopeId,
      asOfDate: '2026-06-05',
      currentSeason: '2025-26',
    });
    const shards = await listWorldContractBaselines(store.scopeId);
    expect(shards.length).toBeGreaterThan(29);
    expect(shards.every((shard) => shard.worldId === store.scopeId)).toBe(
      true
    );
  });

  it('serves team snapshots and the whole league', async () => {
    const { store, byTeam } = await sandboxFromJune5();
    const lakers = await getTeam(store.scopeId, 'LAL');
    expect(
      (lakers.players as { id: string }[]).map((player) => player.id).sort()
    ).toEqual([...byTeam.get('LAL')!].sort());
    const league = await getLeague(store.scopeId);
    expect(league).toHaveLength(30);
  });

  it('computes the governed trade-salary basis that Sandbox lacked before', async () => {
    const { store, byTeam } = await sandboxFromJune5();
    const rosterPlayerIds = byTeam.get('LAL')!;
    const entries = await loadWorldGovernedTradeSalaryBasisEntries({
      worldId: store.scopeId,
      teamId: 'LAL',
      rosterPlayerIds,
      worldAsOfDate: '2026-06-05',
      salaryCapYear: 2026,
    });
    expect(entries.size).toBe(new Set(rosterPlayerIds).size);
    const ready = [...entries.values()].filter(
      (entry) => entry.status === 'ready'
    );
    expect(ready.length).toBeGreaterThan(0);
    for (const entry of ready) {
      expect(entry.worldId).toBe(store.scopeId);
      expect(entry.salaryCapYear).toBe(2026);
      expect(typeof entry.outgoingSalary).toBe('number');
    }
  });

  it('refuses a Sandbox scope that is not the active one', async () => {
    const { store } = await sandboxFromJune5();
    registerActiveSandbox(null);
    expect(() => sandboxStoreForScope(store.scopeId)).toThrow(
      /no longer active/
    );
    await expect(getWorldMetadata(store.scopeId)).rejects.toThrow(
      /no longer active/
    );
  });
});

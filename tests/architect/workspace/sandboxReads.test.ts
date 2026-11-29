/**
 * Sandbox reads go through the existing world loaders. A Sandbox built from
 * the real June 5 contract release answers the same governed questions a
 * saved world created from that release would: metadata, contract baseline,
 * team snapshots and the governed trade-salary basis.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { listWorldContractBaselines } from '@/features/architect/utils/contractSource/worldContractBaseline';
import { getWorldMetadata } from '@/features/architect/utils/worldManager.core';
import { getLeague, getTeam } from '@/features/architect/utils/teamLoader';
import { loadWorldGovernedTradeSalaryBasisEntries } from '@/features/architect/utils/tradeMachine/utils/governedTradeSalaryBasis';
import {
  registerActiveSandbox,
  sandboxStoreForScope,
} from '@/features/architect/workspace/workspaceRegistry';
import { sandboxFromJune5 } from './sandboxFixture';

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

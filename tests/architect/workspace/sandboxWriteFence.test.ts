/**
 * Writers that only saved Worlds support refuse a Sandbox scope before they
 * read or write anything, so an unmigrated action can never write legacy
 * state into a Sandbox or a Sandbox-shaped Firestore path.
 */
import { describe, expect, it } from 'vitest';
import { db } from '@/firebaseConfig';
import { assertSavedWorldWrite } from '@/features/architect/workspace/workspaceRegistry';
import {
  branchWorld,
  updateWorldMetadata,
} from '@/features/architect/utils/worldManager.core';
import {
  clearDraftPositions,
  saveDraftPositions,
} from '@/features/architect/utils/worldManager';
import { advanceSeasonInWorld } from '@/features/architect/utils/seasonManager';
import { processSeasonTransitionLegacy } from '@/features/architect/utils/seasonManagerLegacy';
import { deleteWorldEntitlement } from '@/features/architect/utils/entitlements/entitlementWriter';
import { resetWorldTeamFreeAgentPool } from '@/features/architect/freeAgency/freeAgentPoolPersistence';

const SANDBOX = 'sandbox-abc123def456-g1';

describe('saved-World-only writers refuse a Sandbox scope', () => {
  it('assertSavedWorldWrite passes saved Worlds and refuses Sandbox scopes', () => {
    expect(() => assertSavedWorldWrite('world_123', 'x')).not.toThrow();
    expect(() => assertSavedWorldWrite(null, 'x')).not.toThrow();
    expect(() => assertSavedWorldWrite(SANDBOX, 'Advancing the season')).toThrow(
      "Advancing the season isn't available in Sandbox yet. Nothing was changed."
    );
  });

  it('season, branch, metadata, pick and pool writers refuse before writing', async () => {
    await expect(advanceSeasonInWorld(SANDBOX)).rejects.toThrow(/Sandbox/);
    await expect(
      processSeasonTransitionLegacy(SANDBOX, '2025-26', '2026-27')
    ).rejects.toThrow(/Sandbox/);
    await expect(branchWorld(SANDBOX, 'Copy', '', 'user-1')).rejects.toThrow(
      /Sandbox/
    );
    await expect(
      updateWorldMetadata(SANDBOX, { worldName: 'Renamed' })
    ).rejects.toThrow(/Sandbox/);
    await expect(deleteWorldEntitlement(db, SANDBOX, 'pick1')).rejects.toThrow(
      /Sandbox/
    );
    await expect(
      resetWorldTeamFreeAgentPool({
        worldId: SANDBOX,
        teamCode: 'LAL',
        seasonKey: '2025-26',
      } as Parameters<typeof resetWorldTeamFreeAgentPool>[0])
    ).rejects.toThrow(/Sandbox/);
    expect(await saveDraftPositions(SANDBOX, 2026, {})).toMatchObject({
      success: false,
    });
    expect(await clearDraftPositions(SANDBOX, 2026)).toMatchObject({
      success: false,
    });
  });
});

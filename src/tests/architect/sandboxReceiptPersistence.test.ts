/**
 * A move committed to the browser Sandbox is saved on this browser, not to an
 * account World with Team History and Compare. Its receipt says so; a saved
 * World's receipt keeps its existing wording.
 */
import { describe, expect, it } from 'vitest';
import {
  deriveReceiptFromMutationResult,
  withSandboxPersistence,
} from '@/features/architect/GMDashboard/postActionHandoff/types';

const receipt = () =>
  deriveReceiptFromMutationResult({
    mutationType: 'signFreeAgent',
    result: { success: true, event: { eventId: 'evt_1' } } as never,
    primaryTeamCode: 'POR',
    payload: { teamCode: 'POR', playerId: 'aaron_holiday' },
  })!;

describe('Sandbox receipt wording', () => {
  it('says a Sandbox move is saved on this browser, not in History or Compare', () => {
    const sandbox = withSandboxPersistence(receipt());
    expect(sandbox.persistence).toEqual({
      status: 'world-saved',
      saveStateStatus: 'saved',
      label: 'Saved on this browser',
      detail:
        'Saved on this browser until you reset the Sandbox. Team History and Compare are for saved Worlds.',
    });
    expect(sandbox.persistence.detail).not.toMatch(/Team Plan world/);
  });

  it('leaves a saved World receipt unchanged', () => {
    const world = receipt();
    expect(world.persistence.detail).toBe(
      'Saved to the active Team Plan world. History and compare can use this saved action.'
    );
    expect(withSandboxPersistence(world).persistence).not.toBe(world.persistence);
    expect(world.persistence.label).toBe('Committed world');
  });
});

import {
  SANDBOX_SEASON_ADVANCE_REASON,
  getOffseasonWorldAdvanceAvailability,
} from '@/features/architect/GMDashboard/components/seasonAdvanceCoordination';

describe('Sandbox season advance', () => {
  it('stays unavailable in the Sandbox with the reason, and available in a World', () => {
    expect(
      getOffseasonWorldAdvanceAvailability('sandbox-abc123def456-g1')
    ).toMatchObject({
      hasActiveWorld: false,
      unavailableReason: SANDBOX_SEASON_ADVANCE_REASON,
    });
    expect(getOffseasonWorldAdvanceAvailability('world_1')).toMatchObject({
      hasActiveWorld: true,
      unavailableReason: null,
    });
  });
});

/**
 * FILE: src/tests/architect/useSwapAssets.teamCode.test.tsx
 * PURPOSE: Team Plan's pick counts look up the team by code. The page URL
 *          names the team by slug ("hawks"); draft holders are codes ("ATL").
 *
 * @vitest-environment jsdom
 */
import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  readWorldDoc: vi.fn(async () => ({
    data: () => ({ draftBaseline: { classification: 'simulation' } }),
  })),
  loadGovernedDraftWorld: vi.fn(async () => ({ baseline: {}, holders: {} })),
  governedDraftWorldAssets: vi.fn(() => ({
    status: 'available',
    years: [],
    firstRoundCount: 8,
    secondRoundCount: 0,
    rightCount: 1,
    outgoing: [],
  })),
}));

vi.mock('@/firebaseConfig', () => ({
  db: {},
  isSyntheticDraftReviewEnvironment: () => false,
}));
vi.mock('firebase/firestore', () => ({ doc: () => ({}) }));
vi.mock('@/features/architect/workspace/workspaceRegistry', () => ({
  readWorldDoc: mocks.readWorldDoc,
}));
vi.mock('@/features/architect/utils/governedDraftWorld.load', () => ({
  loadGovernedDraftWorld: mocks.loadGovernedDraftWorld,
}));
vi.mock('@/features/architect/utils/governedDraftWorld.assets', () => ({
  governedDraftWorldAssets: mocks.governedDraftWorldAssets,
}));
vi.mock('@/features/architect/utils/draftReview/conditionalWorld', () => ({
  loadConditionalWorld: vi.fn(),
}));
vi.mock('@/features/architect/utils/draftReview/swapAssets', () => ({
  swapAssets: vi.fn(),
}));

import { useSwapAssets } from '@/features/architect/GMDashboard/hooks/useSwapAssets';

describe('useSwapAssets team identity', () => {
  it('counts picks for the team code when the page names a slug', async () => {
    const { result } = renderHook(() =>
      useSwapAssets('sandbox:browser-1', 'hawks', 2027, '[]')
    );

    await waitFor(() => {
      expect(result.current).toMatchObject({
        status: 'available',
        firstRoundCount: 8,
      });
    });
    expect(mocks.governedDraftWorldAssets).toHaveBeenCalledWith(
      expect.anything(),
      'ATL',
      2027
    );
  });

  it('keeps a team code as it is', async () => {
    renderHook(() => useSwapAssets('world-7', 'BOS', 2027, '[]'));

    await waitFor(() => {
      expect(mocks.governedDraftWorldAssets).toHaveBeenCalledWith(
        expect.anything(),
        'BOS',
        2027
      );
    });
  });
});

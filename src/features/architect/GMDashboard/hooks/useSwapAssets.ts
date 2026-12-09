import { useEffect, useState } from 'react';
import { readWorldDoc } from '@/features/architect/workspace/workspaceRegistry';
import { doc } from 'firebase/firestore';
import { db, isSyntheticDraftReviewEnvironment } from '@/firebaseConfig';
import { loadGovernedDraftWorld } from '../../utils/governedDraftWorld.load';
import { governedDraftWorldAssets } from '../../utils/governedDraftWorld.assets';
import { ARCHITECT_WORLDS_COLLECTION } from '@/constants/collections';
import { loadConditionalWorld } from '../../utils/draftReview/conditionalWorld';
import { swapAssets } from '../../utils/draftReview/swapAssets';
import type { ArchitectWorkspaceDraftAssetsSummary } from './useArchitectWorkspaceContext';
import { TeamSlugToCode } from '@/constants/teamList';
/** Saved draft read projection; never writes legacy draftPicks or source records. */
export function useSwapAssets(
  worldId: string | null | undefined,
  teamIdOrCode: string | null | undefined,
  year: number | null | undefined,
  inventoryKey: string
) {
  // The page URL names a team by slug ("hawks"); draft holders are team
  // codes ("ATL"). Matching on the slug found no picks at all.
  const team =
    (teamIdOrCode &&
      (TeamSlugToCode as Record<string, string | undefined>)[teamIdOrCode]) ||
    teamIdOrCode;
  const key = JSON.stringify([worldId, team, year, inventoryKey]);
  const [value, setValue] = useState<{
    key: string;
    summary: ArchitectWorkspaceDraftAssetsSummary | null;
  } | null>(null);
  const enabled = !!worldId && !!team && !!year;
  useEffect(() => {
    setValue(null);
    if (!worldId || !team || !year || !enabled) return;
    let cancelled = false;
    void (async () => {
      try {
        const metadata = (
          await readWorldDoc(doc(db, ARCHITECT_WORLDS_COLLECTION, worldId))
        ).data();
        if (cancelled) return;
        if (metadata?.draftBaseline) {
          const state = await loadGovernedDraftWorld(worldId);
          if (!state) throw new Error('Saved draft source disappeared.');
          if (!cancelled)
            setValue({
              key,
              summary: governedDraftWorldAssets(state, team, year),
            });
          return;
        }
        if (
          !isSyntheticDraftReviewEnvironment() ||
          ![
            'unconditional',
            'protection-programs',
            'swap-program',
            'apron-lifecycle',
          ].includes(String(metadata?.draftSimulationBranches))
        ) {
          setValue({ key, summary: null });
          return;
        }
        const state = await loadConditionalWorld(worldId, {
          readOnly: true,
          allowUnconditionalInventory:
            metadata?.draftSimulationBranches === 'unconditional',
        });
        if (!cancelled)
          setValue({ key, summary: swapAssets(state, team, year) });
      } catch {
        if (!cancelled)
          setValue({
            key,
            summary: {
              status: 'unavailable',
              deferralHint: 'see-trade-history',
              reason: 'Saved draft inventory could not be verified.',
            },
          });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [key, worldId, team, year, enabled]);
  return !enabled
    ? null
    : value?.key === key
      ? value.summary
      : ({ status: 'loading' } as const);
}

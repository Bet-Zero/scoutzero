/**
 * FILE: src/features/architect/GMDashboard/sections/OffseasonSection.tsx
 * PURPOSE: Wraps the OffseasonTab component for the GM dashboard Offseason view.
 *          Phase 3B: Added world-aware season advancement with SeasonAdvanceModal.
 *          Phase 5: Added DraftPositionsInput for real draft results input.
 *          Phase 5 PATCH: Added worldSeason display + DraftPositionsInput alignment.
 * OWNERSHIP: Feature: architect/GMDashboard
 *
 * ARCHITECT OWNERSHIP:
 * - Wrapper-level handoff surface for world-backed season advancement.
 * - Owns local modal open state plus committed aftermath application into dashboard state.
 * - Publishes world-backed draft-position persistence and reload callbacks into downstream surfaces.
 * - Keeps DEV preview clearly separate from the committed world-advance path.
 *
 * HISTORY:
 *  - 2025-12-12: Created outside plan mode (no chunks); header added per request.
 *  - 2025-12-20: Phase 3B - Added SeasonAdvanceModal integration for world-scoped season advancement.
 *  - 2026-01-07: Phase 5 - Added DraftPositionsInput for entering draft positions.
 *  - 2026-01-07: Phase 5 PATCH - Added worldSeason label + aligned DraftPositionsInput to world season.
 *  - 2026-03-03: OFFSEASON_E1 - DEV-gated single-team offseason preview (non-persisting preview).
 *
 * LINKS:
 *  - Plan: N/A (not created via plan)
 *  - Latest Chunk: N/A
 */

import React, {
  useState,
  useCallback,
  useEffect,
  useMemo,
  useRef,
} from 'react';
import {
  SeasonAdvanceModal,
  type SeasonAdvanceResult,
  type WorldAdvanceAftermath,
} from '@/features/architect/GMDashboard/components/SeasonAdvanceModal';
import {
  DraftPositionsInput,
  type DraftPositionsCommittedState,
  type DraftPositionsPersistenceAuthority,
  type DraftPositionsValidationResult,
} from '@/features/architect/GMDashboard/components/DraftPositionsInput';
import {
  getSeasonAdvanceDraftContext,
  type SeasonAdvanceDraftContext,
  toSeasonCode,
} from '@/features/architect/utils/seasonFormat';
import {
  clearDraftPositions,
  getDraftPositions,
  saveDraftPositions,
  validateDraftPositionsMap,
} from '@/features/architect/utils/worldManager';

// OFFSEASON_E1: DEV-only flag for single-team offseason preview (non-persisting).
// Import kept for DEV preview; rendering is gated by showDevPreview below.
import { OffseasonTab } from '@/features/architect/offseason/OffseasonTab';
import { isSandboxScopeId } from '@/features/architect/workspace/sandboxStore';
import { SANDBOX_SEASON_ADVANCE_REASON } from '@/features/architect/GMDashboard/components/seasonAdvanceCoordination';
import {
  NON_AUTHORITATIVE_OFFSEASON_PREVIEW_AUTHORITY,
  type OffseasonPreviewAuthority,
  type OffseasonTeamCapSheet,
} from '@/features/architect/offseason/OffseasonTab/types';
import type {
  ArchitectDashboardCapSheet,
  ReloadActiveWorldTeamDataOptions,
  ReloadActiveWorldTeamDataResult,
  DashboardOffseasonSummary,
  UseArchitectStateReturn,
} from '@/features/architect/GMDashboard/hooks/useArchitectState';

type WorldAdvanceReloadRequest = Pick<
  ReloadActiveWorldTeamDataOptions,
  'committedTeamSnapshot' | 'committedWorldMetadata'
>;
type WorldAdvanceReloadHandler = (
  options?: WorldAdvanceReloadRequest
) => Promise<ReloadActiveWorldTeamDataResult | null>;

type OffseasonSectionProps = {
  teamCapSheet: OffseasonTeamCapSheet | null | undefined;
  setTeamCapSheet?: UseArchitectStateReturn['setTeamCapSheet'];
  currentYear: number;
  setCurrentYear: (year: number) => void;
  capProjections: Record<string, unknown> | null | undefined;
  setOffseasonRun: (run: boolean) => void;
  setOffseasonSummary: (summary: DashboardOffseasonSummary | null) => void;
  setShowOffseasonModal: (show: boolean) => void;
  playersMap?: Record<string, unknown>;
  worldId?: string | null;
  activeWorldIdentityToken?: number;
  teamCode?: string | null;
  worldSeason?: string | null;
  worldSeasonLoading?: boolean;
  onReloadWorldData?: WorldAdvanceReloadHandler | null;
  /**
   * Stage 2B: fired after a successful committed season advance, once the
   * authoritative aftermath has been applied to dashboard state. Receives
   * the canonical aftermath data; callers may derive a receipt from it.
   */
  onAfterOffseasonAdvanceApplied?: (aftermath: WorldAdvanceAftermath) => void;
  /**
   * World create/select control (the shared WorldSelector) surfaced inline when
   * no world is active, so Sandbox users aren't dead-ended (SBX-001).
   */
  worldPickerSlot?: React.ReactNode;
};

type WorldBackedOffseasonSurfaceProps = {
  availability: OffseasonWorldAdvanceAvailability;
  worldId?: string | null;
  worldSeasonLoading: boolean;
  viewingSeason: string;
  hasSeasonMismatch: boolean;
  worldReloadError: string | null;
  seasonAdvanceDraftContext: SeasonAdvanceDraftContext | null;
  canAdvanceSeason: boolean;
  draftPositionsPersistenceAuthority: DraftPositionsPersistenceAuthority;
  validateDraftPositionsMap: (
    positionsMap: Record<string, unknown>
  ) => DraftPositionsValidationResult;
  onOpenAdvanceModal: () => void;
  worldPickerSlot?: React.ReactNode;
};

type DevPreviewOffseasonSurfaceProps = {
  previewOnlyAvailability: OffseasonPreviewOnlySurfaceAvailability;
  previewBoundary: OffseasonPreviewOnlyBoundary;
  previewAuthority: OffseasonPreviewAuthority;
  worldId?: string | null;
  teamCapSheet: OffseasonTeamCapSheet | null | undefined;
  viewingYear: number;
  capProjections: Record<string, unknown> | null | undefined;
  playersMap?: Record<string, unknown>;
};

export const DEV_OFFSEASON_PREVIEW_FLAG = 'hz.dev.offseasonPreview';

type OffseasonPreviewOnlyBoundary = {
  surfaceKind: 'dev-preview-only-surface';
  visibility: 'dev-only';
  activationFlag: typeof DEV_OFFSEASON_PREVIEW_FLAG;
  activationRequirement: 'requires-local-dev-build-and-explicit-local-intent-flag';
  authoritative: false;
  persistence: 'none';
  committedWorldRelationship: 'must-never-read-as-committed-world-state';
};

type DevPreviewOnlySurfaceAccess =
  | {
      kind: 'hidden';
      isDevEnvironment: boolean;
      hasPreviewIntent: boolean;
      previewAuthority: null;
      previewBoundary: null;
    }
  | {
      kind: 'preview-only';
      isDevEnvironment: true;
      hasPreviewIntent: true;
      previewAuthority: OffseasonPreviewAuthority;
      previewBoundary: OffseasonPreviewOnlyBoundary;
    };

const OFFSEASON_WORLD_ONLY_BADGE = 'World-only';
const OFFSEASON_WORLD_ADVANCE_DISABLED_REASON =
  'Select a world to unlock season advance.';
const OFFSEASON_WORLD_ADVANCE_ENABLED_TITLE =
  'Advance the active world to the next season';
const OFFSEASON_WORLD_ADVANCE_DISABLED_TITLE =
  OFFSEASON_WORLD_ADVANCE_DISABLED_REASON;
const OFFSEASON_PREVIEW_ONLY_BANNER =
  'Preview only — does not persist. Changes will be lost on refresh.';
const OFFSEASON_DEV_PREVIEW_ONLY_BOUNDARY: OffseasonPreviewOnlyBoundary = {
  surfaceKind: 'dev-preview-only-surface',
  visibility: 'dev-only',
  activationFlag: DEV_OFFSEASON_PREVIEW_FLAG,
  activationRequirement:
    'requires-local-dev-build-and-explicit-local-intent-flag',
  authoritative: false,
  persistence: 'none',
  committedWorldRelationship: 'must-never-read-as-committed-world-state',
};

type OffseasonWorldAdvanceAvailability = {
  hasActiveWorld: boolean;
  worldOnlyBadgeLabel: typeof OFFSEASON_WORLD_ONLY_BADGE | null;
  unavailableReason: string | null;
  advanceButtonTitle: string;
};

type OffseasonPreviewOnlySurfaceAvailability = {
  bannerMessage: typeof OFFSEASON_PREVIEW_ONLY_BANNER;
};

type CommittedWorldAdvanceReconciliationPlan = {
  immediateAftermath: WorldAdvanceAftermath;
  followUpReloadRequest: WorldAdvanceReloadRequest;
};

const OFFSEASON_DEV_PREVIEW_ONLY_SURFACE_AVAILABILITY: OffseasonPreviewOnlySurfaceAvailability =
  {
    bannerMessage: OFFSEASON_PREVIEW_ONLY_BANNER,
  };

function getOffseasonWorldAdvanceAvailability(
  worldId?: string | null
): OffseasonWorldAdvanceAvailability {
  // The Sandbox stays in its snapshot season (season advance is after V1).
  if (isSandboxScopeId(worldId)) {
    return {
      hasActiveWorld: false,
      worldOnlyBadgeLabel: OFFSEASON_WORLD_ONLY_BADGE,
      unavailableReason: SANDBOX_SEASON_ADVANCE_REASON,
      advanceButtonTitle: SANDBOX_SEASON_ADVANCE_REASON,
    };
  }
  const hasActiveWorld = Boolean(worldId);

  return {
    hasActiveWorld,
    worldOnlyBadgeLabel: hasActiveWorld ? null : OFFSEASON_WORLD_ONLY_BADGE,
    unavailableReason: hasActiveWorld
      ? null
      : OFFSEASON_WORLD_ADVANCE_DISABLED_REASON,
    advanceButtonTitle: hasActiveWorld
      ? OFFSEASON_WORLD_ADVANCE_ENABLED_TITLE
      : OFFSEASON_WORLD_ADVANCE_DISABLED_TITLE,
  };
}

function getCommittedWorldAdvanceAftermath(
  result: SeasonAdvanceResult
): WorldAdvanceAftermath | null {
  if (!result.success) {
    return null;
  }

  if (!('worldAdvanceAftermath' in result) || !result.worldAdvanceAftermath) {
    return null;
  }

  const { worldAdvanceAftermath } = result;
  if (
    typeof worldAdvanceAftermath.nextWorldSeason !== 'string' ||
    typeof worldAdvanceAftermath.nextViewingYear !== 'number' ||
    !worldAdvanceAftermath.offseasonSummary ||
    typeof worldAdvanceAftermath.offseasonSummary !== 'object' ||
    !('committedTeamCapSheet' in worldAdvanceAftermath)
  ) {
    return null;
  }

  return worldAdvanceAftermath;
}

function applyCommittedWorldAdvanceAftermath(
  committedWorldAdvanceAftermath: WorldAdvanceAftermath,
  callbacks: {
    setTeamCapSheet?: UseArchitectStateReturn['setTeamCapSheet'];
    setCurrentYear: (year: number) => void;
    setOffseasonRun: (run: boolean) => void;
    setOffseasonSummary: (summary: DashboardOffseasonSummary | null) => void;
    setShowOffseasonModal: (show: boolean) => void;
  }
) {
  if (
    callbacks.setTeamCapSheet &&
    committedWorldAdvanceAftermath.committedTeamCapSheet
  ) {
    const committedTeamCapSheet =
      committedWorldAdvanceAftermath.committedTeamCapSheet;

    callbacks.setTeamCapSheet((previousTeamCapSheet) => {
      return {
        ...(previousTeamCapSheet || {}),
        ...committedTeamCapSheet,
        id:
          typeof committedTeamCapSheet.id === 'string'
            ? committedTeamCapSheet.id
            : previousTeamCapSheet?.id ?? null,
        teamCode:
          typeof committedTeamCapSheet.teamCode === 'string'
            ? committedTeamCapSheet.teamCode
            : previousTeamCapSheet?.teamCode ?? null,
      } as ArchitectDashboardCapSheet;
    });
  }

  callbacks.setCurrentYear(committedWorldAdvanceAftermath.nextViewingYear);
  callbacks.setOffseasonRun(true);
  callbacks.setOffseasonSummary(
    committedWorldAdvanceAftermath.offseasonSummary
  );
  callbacks.setShowOffseasonModal(true);
}

function buildCommittedWorldAdvanceReloadRequest(
  committedWorldAdvanceAftermath: WorldAdvanceAftermath
): WorldAdvanceReloadRequest {
  return {
    committedTeamSnapshot:
      committedWorldAdvanceAftermath.committedTeamCapSheet as ReloadActiveWorldTeamDataOptions['committedTeamSnapshot'],
    committedWorldMetadata: {
      currentSeason: committedWorldAdvanceAftermath.nextWorldSeason,
    },
  };
}

function buildCommittedWorldAdvanceReconciliationPlan(
  result: SeasonAdvanceResult
): CommittedWorldAdvanceReconciliationPlan | null {
  const committedWorldAdvanceAftermath =
    getCommittedWorldAdvanceAftermath(result);

  if (!committedWorldAdvanceAftermath) {
    return null;
  }

  return {
    immediateAftermath: committedWorldAdvanceAftermath,
    followUpReloadRequest: buildCommittedWorldAdvanceReloadRequest(
      committedWorldAdvanceAftermath
    ),
  };
}

function normalizeCommittedDraftPositions(
  draftPositions: DraftPositionsCommittedState | null | undefined
) {
  if (!draftPositions?.positionsMap) {
    return null;
  }

  return draftPositions;
}

function resolveDevPreviewOnlySurfaceAccess(): DevPreviewOnlySurfaceAccess {
  const isDevEnvironment = Boolean(import.meta.env.DEV);
  const hasPreviewIntent =
    typeof window !== 'undefined' &&
    window.localStorage?.getItem(DEV_OFFSEASON_PREVIEW_FLAG) === 'true';

  if (!isDevEnvironment || !hasPreviewIntent) {
    return {
      kind: 'hidden',
      isDevEnvironment,
      hasPreviewIntent,
      previewAuthority: null,
      previewBoundary: null,
    };
  }

  return {
    kind: 'preview-only',
    isDevEnvironment: true,
    hasPreviewIntent: true,
    previewAuthority: NON_AUTHORITATIVE_OFFSEASON_PREVIEW_AUTHORITY,
    previewBoundary: OFFSEASON_DEV_PREVIEW_ONLY_BOUNDARY,
  };
}

function WorldBackedOffseasonSurface({
  availability,
  worldId,
  worldSeasonLoading,
  viewingSeason,
  hasSeasonMismatch,
  worldReloadError,
  seasonAdvanceDraftContext,
  canAdvanceSeason,
  draftPositionsPersistenceAuthority,
  validateDraftPositionsMap,
  onOpenAdvanceModal,
  worldPickerSlot = null,
}: WorldBackedOffseasonSurfaceProps) {
  const authoritativeWorldSeason =
    seasonAdvanceDraftContext?.authoritativeSeason ?? null;

  return (
    <section data-testid="offseason-world-surface">
      <div className="mb-6 p-4 bg-[#1a1a1a] rounded-lg border border-white/10">
        <div className="flex items-center justify-between">
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-lg font-semibold text-white">
                World Season Advancement
              </h3>
              {availability.worldOnlyBadgeLabel && (
                <span className="rounded border border-white/10 bg-white/5 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-[0.12em] text-white/45">
                  {availability.worldOnlyBadgeLabel}
                </span>
              )}
            </div>
            <p className="text-sm text-white/60 mt-1">
              Advance the entire world to the next season. This will process all
              30 teams, expiring contracts, and option decisions.
            </p>
            {availability.unavailableReason && (
              <div className="mt-2 text-xs text-white/45">
                {availability.unavailableReason}
              </div>
            )}
            {!availability.hasActiveWorld && worldPickerSlot && (
              <div
                className="mt-3"
                data-testid="offseason-sandbox-world-picker"
              >
                {worldPickerSlot}
              </div>
            )}
            {availability.hasActiveWorld && authoritativeWorldSeason && (
              <div className="mt-2 flex items-center gap-2">
                <span className="text-sm font-medium text-purple-400">
                  World Season: {authoritativeWorldSeason}
                </span>
                {hasSeasonMismatch && (
                  <span className="text-xs text-yellow-400">
                    (Viewing: {viewingSeason})
                  </span>
                )}
              </div>
            )}
            {availability.hasActiveWorld && worldSeasonLoading && (
              <div className="mt-2 text-xs text-white/40">
                Loading world season...
              </div>
            )}
            {availability.hasActiveWorld &&
              !worldSeasonLoading &&
              !authoritativeWorldSeason && (
                <div className="mt-2 text-xs text-yellow-300">
                  World season unavailable. Season advance stays disabled until
                  metadata loads.
                </div>
              )}
            {worldReloadError && (
              <div className="mt-2 rounded border border-yellow-500/30 bg-yellow-900/20 px-3 py-2 text-xs text-yellow-200">
                {worldReloadError}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={onOpenAdvanceModal}
            disabled={!canAdvanceSeason}
            className="px-4 py-2 bg-purple-600 hover:bg-purple-700 disabled:bg-purple-900/40 disabled:text-white/40 disabled:cursor-not-allowed text-white rounded-md text-sm font-medium transition-colors"
            title={availability.advanceButtonTitle}
          >
            Advance Season
          </button>
        </div>
      </div>

      <div className="mb-6">
        <DraftPositionsInput
          persistenceAuthority={draftPositionsPersistenceAuthority}
          validateDraftPositionsMap={validateDraftPositionsMap}
          worldId={worldId ?? null}
          seasonAdvanceDraftContext={seasonAdvanceDraftContext}
        />
      </div>
    </section>
  );
}

function DevPreviewOffseasonSurface({
  previewOnlyAvailability,
  previewBoundary,
  previewAuthority,
  worldId,
  teamCapSheet,
  viewingYear,
  capProjections,
  playersMap,
}: DevPreviewOffseasonSurfaceProps) {
  return (
    <section data-testid="offseason-preview-surface">
      {worldId && (
        <div className="relative mb-6">
          <div className="absolute inset-0 flex items-center">
            <div className="w-full border-t border-white/10" />
          </div>
          <div className="relative flex justify-center text-sm">
            <span className="px-2 bg-[#0d0d0d] text-white/40">
              DEV: single-team offseason preview
            </span>
          </div>
        </div>
      )}
      <div
        data-testid="offseason-preview-banner"
        className="mb-4 rounded border border-yellow-500/40 bg-yellow-900/20 px-3 py-2 text-xs text-yellow-200"
      >
        {previewOnlyAvailability.bannerMessage}
      </div>
      <div
        data-testid="offseason-preview-boundary-note"
        className="mb-4 rounded border border-yellow-500/20 bg-yellow-950/20 px-3 py-2 text-[11px] text-yellow-100/80"
      >
        DEV only via `{previewBoundary.activationFlag}`. Activation:{' '}
        {previewBoundary.activationRequirement}. Persistence:{' '}
        {previewBoundary.persistence}. This surface{' '}
        {previewBoundary.committedWorldRelationship}.
      </div>
      <OffseasonTab
        teamCapSheet={teamCapSheet ?? {}}
        currentYear={viewingYear}
        previewAuthority={previewAuthority}
        capProjections={capProjections}
        playersMap={playersMap}
      />
    </section>
  );
}

const OffseasonSection = ({
  teamCapSheet,
  setTeamCapSheet,
  currentYear: viewingYear,
  setCurrentYear,
  capProjections,
  setOffseasonRun,
  setOffseasonSummary,
  setShowOffseasonModal,
  playersMap,
  worldId,
  activeWorldIdentityToken = 0,
  teamCode,
  worldSeason = null,
  worldSeasonLoading = false,
  onReloadWorldData,
  onAfterOffseasonAdvanceApplied,
  worldPickerSlot = null,
}: OffseasonSectionProps) => {
  const [showAdvanceModal, setShowAdvanceModal] = useState(false);
  const [worldAdvanceReloadError, setWorldAdvanceReloadError] = useState<
    string | null
  >(null);
  const devPreviewOnlySurfaceAccess = resolveDevPreviewOnlySurfaceAccess();
  const latestActiveWorldIdentityTokenRef = useRef(activeWorldIdentityToken);

  useEffect(() => {
    latestActiveWorldIdentityTokenRef.current = activeWorldIdentityToken;
  }, [activeWorldIdentityToken]);

  const handleCommittedWorldAdvanceComplete = useCallback(
    async (result: SeasonAdvanceResult) => {
      const callbackWorldIdentityToken = activeWorldIdentityToken;
      const committedWorldAdvancePlan =
        buildCommittedWorldAdvanceReconciliationPlan(result);

      if (!committedWorldAdvancePlan) {
        return;
      }

      if (
        latestActiveWorldIdentityTokenRef.current !== callbackWorldIdentityToken
      ) {
        return;
      }

      setWorldAdvanceReloadError(null);
      applyCommittedWorldAdvanceAftermath(
        committedWorldAdvancePlan.immediateAftermath,
        {
          setTeamCapSheet,
          setCurrentYear,
          setOffseasonRun,
          setOffseasonSummary,
          setShowOffseasonModal,
        }
      );

      // Stage 2B: hand authoritative aftermath data to the dashboard so a
      // post-action receipt can be derived. No new event truth is created.
      onAfterOffseasonAdvanceApplied?.(
        committedWorldAdvancePlan.immediateAftermath
      );

      if (onReloadWorldData) {
        try {
          await onReloadWorldData(
            committedWorldAdvancePlan.followUpReloadRequest
          );
        } catch (error) {
          const message =
            error instanceof Error
              ? error.message
              : 'Unknown world reload failure.';
          console.error(
            'Failed to reload world data after season advance:',
            error
          );
          setWorldAdvanceReloadError(
            `Season advanced, but the world reload could not finish: ${message}`
          );
        }
      }
    },
    [
      activeWorldIdentityToken,
      setTeamCapSheet,
      setCurrentYear,
      setOffseasonRun,
      setOffseasonSummary,
      setShowOffseasonModal,
      setWorldAdvanceReloadError,
      onReloadWorldData,
      onAfterOffseasonAdvanceApplied,
    ]
  );

  const seasonAdvanceDraftContext = getSeasonAdvanceDraftContext(worldSeason);
  const offseasonWorldAdvanceAvailability =
    useMemo<OffseasonWorldAdvanceAvailability>(
      () => getOffseasonWorldAdvanceAvailability(worldId),
      [worldId]
    );
  const canAdvanceWorldSeason = Boolean(
    worldId &&
      offseasonWorldAdvanceAvailability.hasActiveWorld &&
      seasonAdvanceDraftContext &&
      !worldSeasonLoading
  );
  const draftPositionsPersistenceAuthority =
    useMemo<DraftPositionsPersistenceAuthority>(
      () => ({
        async loadCommittedDraftPositions(draftYear) {
          if (!worldId) {
            return null;
          }

          const committedDraftPositions = normalizeCommittedDraftPositions(
            (await getDraftPositions(
              worldId,
              draftYear
            )) as DraftPositionsCommittedState
          );

          return committedDraftPositions;
        },
        async saveCommittedDraftPositions(draftYear, positionsMap) {
          if (!worldId) {
            throw new Error('worldId is required');
          }

          const saveResult = await saveDraftPositions(
            worldId,
            draftYear,
            positionsMap,
            {
              method: 'manual',
            }
          );

          if (!saveResult.success) {
            throw new Error(
              saveResult.errors?.join(', ') || 'Failed to save draft positions'
            );
          }

          const committedDraftPositions = normalizeCommittedDraftPositions(
            (await getDraftPositions(
              worldId,
              draftYear
            )) as DraftPositionsCommittedState
          );

          if (!committedDraftPositions) {
            throw new Error(
              `Committed draft positions were unavailable after save for ${draftYear}`
            );
          }

          return committedDraftPositions;
        },
        async clearCommittedDraftPositions(draftYear) {
          if (!worldId) {
            throw new Error('worldId is required');
          }

          const clearResult = await clearDraftPositions(worldId, draftYear);
          if (!clearResult.success) {
            throw new Error(
              clearResult.errors?.join(', ') ||
                'Failed to clear draft positions'
            );
          }
        },
      }),
      [worldId]
    );
  const draftPositionsValidationAuthority = useCallback(
    (positionsMap: Record<string, unknown>) =>
      validateDraftPositionsMap(positionsMap) as DraftPositionsValidationResult,
    []
  );

  const viewingSeason = toSeasonCode(viewingYear);

  const hasSeasonMismatch =
    seasonAdvanceDraftContext?.authoritativeSeason &&
    seasonAdvanceDraftContext.authoritativeSeason !== viewingSeason;

  return (
    <div>
      {/* SECTION HANDOFF / WORLD-BACKED OFFSEASON SURFACE: this wrapper owns
          local modal/reload coordination, but committed season advancement and
          draft-position persistence stay in the downstream authorities it
          publishes here. */}
      <WorldBackedOffseasonSurface
        availability={offseasonWorldAdvanceAvailability}
        worldId={worldId}
        worldSeasonLoading={worldSeasonLoading}
        viewingSeason={viewingSeason}
        hasSeasonMismatch={Boolean(hasSeasonMismatch)}
        worldReloadError={worldAdvanceReloadError}
        seasonAdvanceDraftContext={seasonAdvanceDraftContext}
        canAdvanceSeason={canAdvanceWorldSeason}
        draftPositionsPersistenceAuthority={draftPositionsPersistenceAuthority}
        validateDraftPositionsMap={draftPositionsValidationAuthority}
        worldPickerSlot={worldPickerSlot}
        onOpenAdvanceModal={() => {
          if (!canAdvanceWorldSeason) {
            return;
          }
          setWorldAdvanceReloadError(null);
          setShowAdvanceModal(true);
        }}
      />

      {/* DEV PREVIEW SURFACE: intentionally separate from the committed
          world-backed advance path above so preview-only logic does not read
          like authoritative season progression. */}
      {devPreviewOnlySurfaceAccess.kind === 'preview-only' ? (
        <DevPreviewOffseasonSurface
          previewOnlyAvailability={
            OFFSEASON_DEV_PREVIEW_ONLY_SURFACE_AVAILABILITY
          }
          previewBoundary={devPreviewOnlySurfaceAccess.previewBoundary}
          previewAuthority={devPreviewOnlySurfaceAccess.previewAuthority}
          worldId={worldId}
          teamCapSheet={teamCapSheet}
          viewingYear={viewingYear}
          capProjections={capProjections}
          playersMap={playersMap}
        />
      ) : null}

      {worldId && seasonAdvanceDraftContext ? (
        <SeasonAdvanceModal
          isOpen={showAdvanceModal}
          onClose={() => setShowAdvanceModal(false)}
          teamCapSheet={
            teamCapSheet as WorldAdvanceAftermath['committedTeamCapSheet']
          }
          authoritativeWorldSeason={
            seasonAdvanceDraftContext.authoritativeSeason
          }
          worldId={worldId}
          teamCode={teamCode}
          onWorldAdvanceComplete={handleCommittedWorldAdvanceComplete}
        />
      ) : null}
    </div>
  );
};

export { OffseasonSection };

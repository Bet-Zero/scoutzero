/**
 * Wave 29 Step 4: Validation callbacks extracted from useTradeMachine.ts
 * (lines 228–447 of the pre-extraction file).
 *
 * Owns buildCurrentTradePreviewContext (payload assembly + trade preparation),
 * validateCurrentTrade, and handleValidate (the user-triggered validation entry point).
 */

import { useCallback } from 'react';
import { draftReviewMessages } from '../tradeMachine/verdictSummary';
import { normalizeDraftSelectionTeamAliases } from '../utils/tradeContext/tradeContext.payloadNormalization';
import { toSeasonKey } from '@/features/architect/utils/seasonFormat';
import {
  buildTradeApplyPreparation,
  getTradePreviewAuthority,
} from '@/features/architect/utils/tradeContext/tradeContext';
import { validateTradeData } from '@/features/architect/utils/tradeMachine/utils/dataValidation';
import {
  hasTeamSlot,
  asUnknownRecord,
  getCapTotalsForYear,
} from './useTradeMachine.helpers';
import type {
  UnknownRecord,
  TradeMachineTeamSlot,
  TradeMachinePreviewAuthority,
  TradeMachineSnapshotValidationDetails,
  PreparedTradePreviewContext,
  ValidateCurrentTradeOutcome,
} from './useTradeMachine.types';
import type {
  TradeContextPayload,
  TradeContextCurrentState,
} from '@/features/architect/utils/tradeContext/types';
import type { GovernedSignAndTradeAuthority } from '@/schemas/governedSignAndTrade';

export type UseTradeMachineValidationParams = {
  teams: TradeMachineTeamSlot[];
  capProjections: UnknownRecord | null | undefined;
  yearKey: number;
  worldId: string | null;
  worldLineage?: readonly string[];
  worldAsOfDate: string | null;
  realDraftReview?: object;
  forceTrade: boolean;
  currentDraftKey: string;
  setSnapshotValidationDetails: (
    v: TradeMachineSnapshotValidationDetails | null
  ) => void;
  setPreviewAuthority: (v: TradeMachinePreviewAuthority | null) => void;
  setIsValidating: (v: boolean) => void;
  lastValidatedDraftKeyRef: React.MutableRefObject<string | null>;
  validatedAtRef: React.MutableRefObject<number | null>;
  validationGenerationRef: React.MutableRefObject<number>;
};

export type UseTradeMachineValidationResult = {
  // Returns synchronously whether validation could start. 'insufficient' means
  // there are not enough active teams to validate (caller surfaces feedback).
  handleValidate: (
    governedSignAndTradeAuthority?: GovernedSignAndTradeAuthority | null
  ) => 'insufficient' | 'started';
};

export function useTradeMachineValidation({
  teams,
  capProjections,
  yearKey,
  worldId,
  worldLineage = [],
  worldAsOfDate,
  realDraftReview,
  forceTrade,
  currentDraftKey,
  setSnapshotValidationDetails,
  setPreviewAuthority,
  setIsValidating,
  lastValidatedDraftKeyRef,
  validatedAtRef,
  validationGenerationRef,
}: UseTradeMachineValidationParams): UseTradeMachineValidationResult {
  const buildCurrentTradePreviewContext = useCallback(
    (
      governedSignAndTradeAuthority: GovernedSignAndTradeAuthority | null = null
    ): PreparedTradePreviewContext | null => {
      const patchedTeams = teams.map((teamSlot) => {
        if (!teamSlot.team) {
          return teamSlot;
        }

        const teamCode = String(
          teamSlot.team.teamCode || teamSlot.team.id || ''
        )
          .trim()
          .toUpperCase();
        const sends = governedSignAndTradeAuthority
          ? teamSlot.sends.map((player) => {
              const candidateId = String(
                player.player_id || player.playerId || player.id || ''
              ).trim();
              return teamCode ===
                governedSignAndTradeAuthority.sourceTeamId.toUpperCase() &&
                candidateId === governedSignAndTradeAuthority.playerId
                ? { ...player, governedSignAndTradeAuthority }
                : player;
            })
          : teamSlot.sends;

        if (
          !Number.isFinite(teamSlot.team.teamTotalSalary) ||
          teamSlot.team.teamTotalSalary === 0 ||
          !Number.isFinite(teamSlot.team.apronTeamSalary) ||
          !Number.isFinite(teamSlot.team.taxSalary)
        ) {
          const { teamSalary, apronTeamSalary, taxSalary, salaryBooks } =
            getCapTotalsForYear(teamSlot.team, yearKey, worldAsOfDate);
          return {
            ...teamSlot,
            sends,
            team: {
              ...teamSlot.team,
              teamTotalSalary: apronTeamSalary,
              projectedSalary: apronTeamSalary,
              teamSalary,
              apronTeamSalary,
              taxSalary,
              salaryBooks,
            },
          };
        }

        return sends === teamSlot.sends ? teamSlot : { ...teamSlot, sends };
      });
      const activeTeams = patchedTeams.filter(hasTeamSlot);

      if (activeTeams.length < 2) {
        return null;
      }
      if (
        !activeTeams.some((slot) => (slot.entitlementsOut ?? []).length > 0) &&
        activeTeams.some(
          (slot) =>
            !Number.isFinite(slot.team.teamTotalSalary) ||
            !Number.isFinite(slot.team.apronTeamSalary)
        )
      ) {
        return null;
      }

      // A draft proposal must still receive the validator's fail-closed
      // verdict when salary books are missing. Do not turn that into a dead-end
      // "select two teams" response or substitute a payroll amount.
      // Final Tax Salary is normally unknown during the current season. It is
      // not a blanket prerequisite for player-only trade validation; specific
      // consumers still reject missing inputs that their rule actually needs.

      const seasonId = toSeasonKey(yearKey) ?? String(yearKey);
      const payload: TradeContextPayload = {
        teams: activeTeams.map((slot) => ({
          teamCode: String(slot.team.teamCode || slot.team.id || ''),
          teamId: String(slot.team.teamCode || slot.team.id || ''),
          sends: slot.sends,
          entitlementsOut: (slot.entitlementsOut || []).map(
            normalizeDraftSelectionTeamAliases
          ),
          salaryMatchingElection: slot.salaryMatchingElection ?? null,
          ...(slot.tradeBonusWaivers?.length
            ? { tradeBonusWaivers: slot.tradeBonusWaivers }
            : {}),
          cashSent: slot.cashSent ?? 0,
          cashToTeamId: slot.cashToTeamId ?? null,
        })),
        capProjections: capProjections as TradeContextPayload['capProjections'],
        tradeCtx: {
          worldId: worldId ?? undefined,
          yearKey,
          source: 'tradeMachine',
          ...(worldAsOfDate ? { asOfDate: worldAsOfDate } : {}),
        },
      };
      const currentState: TradeContextCurrentState = {
        teams: activeTeams.map((slot) => ({
          teamCode: String(slot.team.teamCode || slot.team.id || '') || null,
          team: slot.team,
        })),
      };

      return {
        activeTeams,
        payload,
        currentState,
        seasonId,
        preparation: buildTradeApplyPreparation({
          realDraftReview,
          payload,
          currentState,
          seasonId,
          timestamp: Date.now(),
          trustedWorldLineage: worldLineage,
        }),
      };
    },
    [
      teams,
      capProjections,
      yearKey,
      worldId,
      worldLineage,
      worldAsOfDate,
      realDraftReview,
    ]
  );

  // Core validation compute. Runs the (synchronous) validation for a prepared
  // preview context and writes the snapshot details. Intentionally does NOT
  // toggle isValidating or build the context — the caller owns those — so the
  // compute can be deferred a tick for UI feedback (TMUI-01).
  const runValidation = useCallback(
    (
      previewContext: PreparedTradePreviewContext
    ): ValidateCurrentTradeOutcome | null => {
      try {
        const { activeTeams, preparation } = previewContext;

        if (import.meta.env.DEV) {
          // TMUI-06: debug logging gated to dev builds
          console.log(
            '[validate -> teams payroll]',
            activeTeams.map((teamSlot) => ({
              team:
                teamSlot.team.nickname ||
                teamSlot.team.name ||
                teamSlot.team.id,
              teamTotalSalary: teamSlot.team.teamTotalSalary,
              projectedSalary: teamSlot.team.projectedSalary,
            }))
          );
        }

        const validation = asUnknownRecord(
          preparation.validatedContext._rawValidation ||
            preparation.validatedContext
        ) as UnknownRecord & {
          teamResults?: UnknownRecord[] | null;
          violations?: unknown[];
          warnings?: unknown[];
          reason?: unknown;
          error?: unknown;
        };
        // TM_DATAWARN_UI_E1: Validate data quality for all players in trade
        const allPlayers = activeTeams.flatMap(
          (teamSlot) => teamSlot.sends || []
        );
        const dataValidation = validateTradeData(
          allPlayers,
          yearKey
        ) as UnknownRecord & {
          hasIssues?: boolean;
          warnings?: unknown[];
          summary?: unknown;
        };

        // Environment flag to enable force trade bypass
        // In production (canOverride=false), forceTrade has no effect
        const canOverride = import.meta.env.VITE_ENABLE_CBA_OVERRIDE === 'true';

        const snapshotValidationDetails: TradeMachineSnapshotValidationDetails =
          {
            summaryByTeamIndex: Array.isArray(validation.summaryByTeamIndex)
              ? validation.summaryByTeamIndex
              : [],
            teamResults: Array.isArray(validation.teamResults)
              ? validation.teamResults
              : preparation.validatedContext.teamResults,
            capSettings: validation.capSettings ?? null,
            tradeReceipt: validation.tradeReceipt ?? null,
            override: {
              requested: Boolean(forceTrade),
              enabled: canOverride,
              appliedToLegality: false,
              message: forceTrade
                ? canOverride
                  ? 'Force-trade was requested, but authoritative legality remains unchanged.'
                  : 'Force-trade was requested, but override is disabled in this environment.'
                : null,
            },
            // TM_DATAWARN_UI_E1: Attach data warnings to snapshot detail payload
            hasDataIssues: dataValidation.hasIssues,
            dataWarnings: dataValidation.warnings,
            dataValidationSummary: dataValidation.summary,
          };

        setSnapshotValidationDetails(snapshotValidationDetails);

        if (import.meta.env.DEV) {
          // TMUI-06: debug logging gated to dev builds
          console.log(
            '[after validate]',
            (Array.isArray(validation.teamResults)
              ? validation.teamResults
              : []
            ).map((teamResult) => {
              const result = asUnknownRecord(teamResult);
              const team = asUnknownRecord(result.team);
              const preTradeStatus = asUnknownRecord(result.preTradeStatus);
              const postTradeStatus = asUnknownRecord(result.postTradeStatus);

              return {
                team: team.nickname || team.name || team.id,
                pre: preTradeStatus.projectedSalary,
                post: postTradeStatus.projectedSalary,
                apron: postTradeStatus.isAtOrAboveSecondApron,
              };
            })
          );
        }

        return { snapshotValidationDetails, previewContext };
      } catch (error) {
        console.error(
          '[useTradeMachine] runValidation unexpected error:',
          error
        );
        setSnapshotValidationDetails(null);
        setPreviewAuthority(null);
        return null;
      }
    },
    [yearKey, forceTrade, setSnapshotValidationDetails, setPreviewAuthority]
  );

  // REMOVED: Auto-validation effect was causing stale "Validated" state
  // Validation now ONLY happens when user clicks "Validate Trade" (explicit action)

  // Manual validation trigger - the ONLY way validation should happen.
  // Returns synchronously whether validation could start; the compute itself is
  // deferred one tick (TMUI-01) so the "Validating…" state can paint, and the
  // caller can surface feedback when there aren't enough teams (TMUI-03).
  const handleValidate = useCallback(
    (
      governedSignAndTradeAuthority: GovernedSignAndTradeAuthority | null = null
    ): 'insufficient' | 'started' => {
      const validationGeneration = validationGenerationRef.current + 1;
      validationGenerationRef.current = validationGeneration;
      // Rechecking the same draft can read a newer checkpoint. Its earlier
      // result and receipt must stop authorizing Apply as soon as we start.
      setSnapshotValidationDetails(null);
      setPreviewAuthority(null);
      lastValidatedDraftKeyRef.current = null;
      validatedAtRef.current = null;
      let previewContext = buildCurrentTradePreviewContext(
        governedSignAndTradeAuthority
      );
      if (!previewContext) {
        setIsValidating(false);
        return 'insufficient';
      }

      setIsValidating(true);
      // Defer the synchronous compute one tick so React can paint the
      // "Validating…" state before the results land.
      setTimeout(async () => {
        if (validationGenerationRef.current !== validationGeneration) return;

        try {
          let sourceError: string | null = null;
          let governedFixture = false;
          if (
            previewContext!.payload.tradeCtx?.worldId &&
            previewContext!.payload.teams.some(
              (t) => (t.entitlementsOut ?? []).length > 0
            )
          ) {
            try {
              const { prepareGovernedDraftWorldPreview } = await import(
                '../utils/governedDraftWorld.preview'
              );
              const governed = await prepareGovernedDraftWorldPreview(
                previewContext!.payload,
                previewContext!.seasonId
              );
              if (governed) {
                const { softwareFixture, ...context } = governed;
                previewContext = { ...previewContext!, ...context };
                governedFixture = softwareFixture;
              }
            } catch (error) {
              sourceError =
                error instanceof Error && error.message.trim()
                  ? error.message
                  : 'Draft inputs are unavailable. Please try again.';
            }
            if (validationGenerationRef.current !== validationGeneration)
              return;
          }
          if (sourceError) {
            // The draft check stopped before preparing the reviewed snapshot.
            // The initial UI estimate uses team slugs and cannot supply rules,
            // destinations or a receipt for this failed review.
            const messages = draftReviewMessages(sourceError);
            setSnapshotValidationDetails({
              summaryByTeamIndex: [],
              teamResults: [],
            });
            setPreviewAuthority({
              legal: false,
              source: 'apply-preview',
              reason: messages[0],
              error: 'DRAFT_REVIEW_BLOCKED',
              warnings: [],
              violations: messages.map((message) => ({
                message,
                severity: 'error',
                rule: 'draftReview',
                code: 'DRAFT_REVIEW_BLOCKED',
              })),
            });
            lastValidatedDraftKeyRef.current = currentDraftKey;
            validatedAtRef.current = Date.now();
            return;
          }
          const outcome = runValidation(previewContext!);
          if (outcome) {
            try {
              const previewAuthority = getTradePreviewAuthority({
                payload: previewContext!.payload,
                currentState: previewContext!.currentState,
                seasonId: previewContext!.seasonId,
                preparation: previewContext!.preparation,
              });
              setPreviewAuthority({
                ...previewAuthority,
                ...(governedFixture
                  ? { dataClassification: 'software-fixture' as const }
                  : {}),
              });
              // Record the identity only after top-level preview authority was
              // constructed for this completed validation.
              lastValidatedDraftKeyRef.current = currentDraftKey;
              validatedAtRef.current = Date.now();
            } catch (err) {
              console.error(
                '[useTradeMachine] getTradePreviewAuthority unexpected error:',
                err
              );
              setPreviewAuthority(null);
              lastValidatedDraftKeyRef.current = null;
              validatedAtRef.current = null;
            }
          } else {
            lastValidatedDraftKeyRef.current = null;
            validatedAtRef.current = null;
          }
        } finally {
          if (validationGenerationRef.current === validationGeneration) {
            setIsValidating(false);
          }
        }
      }, 0);

      return 'started';
    },
    [
      buildCurrentTradePreviewContext,
      runValidation,
      currentDraftKey,
      setSnapshotValidationDetails,
      setPreviewAuthority,
      setIsValidating,
      lastValidatedDraftKeyRef,
      validatedAtRef,
      validationGenerationRef,
    ]
  );

  return { handleValidate };
}

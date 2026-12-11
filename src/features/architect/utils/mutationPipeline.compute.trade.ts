/**
 * FILE: src/features/architect/utils/mutationPipeline.compute.trade.ts
 * PURPOSE: Trade compute functions — getTradeValidationApplyTimeSlice and computeTradeResult.
 * OWNERSHIP: Feature: architect/core
 *
 * Wave 8 Step 3: Extracted from mutationPipeline.compute.ts (L106-L395).
 */

import { moveTradedContractHistories } from '@/features/architect/utils/tradeMachine/utils/moveTradedContractHistory';
import {
  buildTradePlayerPersistenceManifest,
  materializeCurrentStateBaseTeamPreservedFields,
  removeUndefinedDeep,
  toOptionalTrimmedString,
} from './mutationPipeline.helpers';
import { toEndYear } from '@/features/architect/utils/seasonFormat';
import { applyTradeExceptionLifecycle } from '@/features/architect/utils/tradeMachine/utils/tradeExceptionLifecycle';
import {
  getTeamTpeList,
  normalizeTeamTpeSchema,
} from '@/features/architect/utils/persistenceContracts';
import { appendExceptionHistory } from '@/features/architect/utils/exceptionHistory/historyHelpers';
import { assertTradeComputeInputs } from '@/features/architect/utils/tradeContext';
import {
  createSubsequentYearHardCapLedgerEntry,
  createTradeHardCapLedgerEntry,
} from '@/features/architect/utils/tradeMachine/utils/tradeApronRestrictions';
import { getSigningHardCapTriggerMetadata } from '@/features/architect/utils/tradeMachine/utils/hardCapStatus';
import {
  EXCEPTION_TRADE_PATH_RULES,
  type TradeSalaryPathEvaluation,
} from '@/features/architect/utils/tradeMachine/utils/tradeSalaryMatchingPaths';
import { isExceptionTradePath } from '@/schemas/tradeSalaryMatchingPath';
import { normalizeContractForWorld } from '@/features/architect/utils/contractNormalization';
import { buildGovernedSigningHistory } from '@/features/architect/utils/signings';
import type { GovernedSigningAuthority } from '@/features/architect/utils/signings';
import {
  appendSigningSalaryBookAdjustments,
  updateIncompleteRosterChargeAfterSigning,
  consumeSigningExceptionUsage,
} from './mutationPipeline.compute.signings.signing';
import { createCanonicalTeamTotalsSnapshot } from '@/features/architect/utils/capTotals';
import { moveTradeMinimumUplifts } from '@/features/architect/utils/tradeMachine/utils/tradeMinimumUplift';
import { moveTradePerformanceBonuses } from '@/features/architect/utils/tradeMachine/utils/tradePerformanceBonus';
import { recordTradeAcquisitions } from '@/features/architect/utils/tradeMachine/utils/tradeAcquisitionHistory';
import { GovernedSignAndTradeReceiptZ } from '@/schemas/governedSignAndTrade';
import {
  GovernedCashLedgerZ,
  GovernedCashReceiptZ,
  type GovernedCashEvaluation,
  type GovernedCashLedgerEntry,
} from '@/schemas/governedCashConsideration';
import { mutationSnapshotDigest } from './mutationPipeline.snapshotDigest';
import { retainPreservedDraftUpdates } from './tradeContext/draftFinancialPersistence';
import {
  assertDraftFinancialStateUnchanged,
  hasDraftFinancialPreservation,
} from './tradeContext/draftFinancialPreservation';
import { normalizeTradeTeamCodeLike } from '@/features/architect/utils/tradeContext/tradeContext';
import { resolveGovernedSeasonEnvelope } from '@/features/architect/utils/governedSeason';
import type { TradeContextCurrentState } from '@/features/architect/utils/tradeContext/types';
import type {
  ComputeResultLike,
  EntitlementUpdateLike,
  PlayerDeleteLike,
  PlayerUpdateLike,
  TeamLike,
  TradeApplyValidationTeamLike,
  TradeEntitlementsMovedByTeam,
  TradeHistoryContextLike,
  TradeMutationMetadata,
  TradeMutationPayload,
  TradeSnapshotLike,
  TradeTeamUpdate,
  TradeTpeConsumptionIssue,
  TradeValidatedContextLike,
  TradeValidationApplyTimeSlice,
  ArchitectMutationContract,
  ArchitectMutationPlayerRecord,
  ArchitectMutationTeamRecord,
} from './mutationPipeline';
import type { GovernedSignAndTradeAuthority } from '@/schemas/governedSignAndTrade';
import {
  canonicalizeTradeCashTeamId,
  cashDollarsToCents,
  resolveTradeCashRouting,
} from '@/features/architect/utils/tradeMachine/utils/tradeCashRouting';

function safeIntegerMoney(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const amount = Number(value);
  return Number.isSafeInteger(amount) ? amount : null;
}

export function getTradeValidationApplyTimeSlice(
  validatedContext: TradeValidatedContextLike
): TradeValidationApplyTimeSlice {
  const rawValidation = validatedContext._rawValidation;
  if (rawValidation) {
    return {
      legal: Boolean(rawValidation.legal),
      teamResults: Array.isArray(rawValidation.teamResults)
        ? rawValidation.teamResults
        : [],
    };
  }

  return {
    legal: Boolean(validatedContext.legal),
    teamResults: Array.isArray(validatedContext.teamResults)
      ? validatedContext.teamResults
      : [],
  };
}

export function computeTradeResult({
  payload,
  currentState,
  seasonId,
  timestamp,
  historyContext = {},
  postTradeSnapshot,
  validatedContext,
  governedSignAndTradeAuthority = null,
}: {
  payload: TradeMutationPayload;
  currentState: TradeContextCurrentState;
  seasonId: string;
  timestamp: number;
  historyContext?: TradeHistoryContextLike;
  postTradeSnapshot: TradeSnapshotLike;
  validatedContext: TradeValidatedContextLike;
  governedSignAndTradeAuthority?: GovernedSignAndTradeAuthority | null;
}): ComputeResultLike {
  // Phase 58: Use shared assertions from tradeContext module
  // (replaces Phase 56 inline checks with centralized assertions)
  assertTradeComputeInputs({
    postTradeSnapshot,
    validatedContext,
    callSite: 'computeTradeResult',
  });
  const preserveFinances = hasDraftFinancialPreservation(
    postTradeSnapshot,
    payload,
    currentState,
    seasonId
  );

  const playerUpdates: PlayerUpdateLike[] = [];
  const playerDeletes: PlayerDeleteLike[] = [];
  const tradeTeams = Array.isArray(payload.teams) ? payload.teams : [];

  const currentYear = toEndYear(seasonId) ?? new Date(timestamp).getFullYear();
  const timestampISO = new Date(timestamp).toISOString();
  const resolvedWorldId =
    historyContext.worldId || payload?.tradeCtx?.worldId || null;
  const resolvedMutationType = historyContext.mutationType || 'executeTrade';
  const resolvedMutationId = historyContext.mutationId;

  // Phase 56: Use pre-built snapshot teamUpdates (already has roster changes applied)
  // Deep clone to avoid mutating the snapshot
  const teamUpdates: TradeTeamUpdate[] = (
    postTradeSnapshot.teamUpdates || []
  ).map((entry) => {
    const clonedTeam = JSON.parse(JSON.stringify(entry.team || {})) as TeamLike;
    return {
      teamCode: entry.teamCode ?? null,
      team:
        (!preserveFinances &&
          materializeCurrentStateBaseTeamPreservedFields(clonedTeam)) ||
        clonedTeam,
    };
  });

  // CBA2-A04.15: a paid trade bonus becomes Salary on the receiving team's
  // Contract. Until that write exists, a trade that pays one is not saved.
  const tradeBonusError = findUnsavedTradeBonus(
    tradeTeams,
    currentState.teams as ReadonlyArray<{ team?: unknown }>
  );
  if (tradeBonusError) return { success: false, error: tradeBonusError };

  // A traded player's contract history goes with him.
  moveTradedContractHistories(
    teamUpdates as Parameters<typeof moveTradedContractHistories>[0],
    new Map(
      tradeTeams.map((teamTrade) => [
        normalizeTradeTeamCodeLike(teamTrade.teamCode) ?? '',
        new Set(
          (teamTrade.sends || []).flatMap((sent) => {
            const row = sent as Record<string, unknown>;
            const id = row.player_id ?? row.playerId ?? row.id;
            return id == null ? [] : [String(id)];
          })
        ),
      ])
    )
  );

  // Phase 56: Use validation results from validatedContext (already validated once)
  const validation = getTradeValidationApplyTimeSlice(validatedContext);

  // Phase 56: Use only the authoritative apply-time validationTeams from context.
  const validationTeams: TradeApplyValidationTeamLike[] =
    validatedContext.validationTeams;

  // Warn if multi-team trade without directed routing (informational only)
  if (tradeTeams.length > 2) {
    const hasDirectedRouting = tradeTeams.some((teamTrade) =>
      (teamTrade.sends || []).some(
        (sentPlayer) =>
          toOptionalTrimmedString(sentPlayer.tradeTo) !== undefined
      )
    );
    if (!hasDirectedRouting) {
      console.warn(
        'Multi-team trade detected without directed routing (tradeTo). ' +
          'Apply-time snapshot building will fail closed with TRADE_APPLY_ROUTING_ERROR.'
      );
    }
  }

  // ============================================================================
  // Phase 56: Apply validated TPE creation/consumption to each team
  // (validation already ran externally via validatePostTradeSnapshotForContext)
  // ============================================================================
  teamUpdates.forEach((teamUpdate: TradeTeamUpdate, idx: number) => {
    const teamResult = validation.teamResults?.[idx];
    if (!teamResult) return;

    const updatedTeam = teamUpdate.team;
    if (!updatedTeam) return;
    const lifecycleResult = applyTradeExceptionLifecycle({
      currentTradeExceptions: getTeamTpeList(
        normalizeTeamTpeSchema(updatedTeam),
        {
          includeUiAliases: false,
        }
      ),
      hasTradeExceptionsValidation: Boolean(teamResult.rules?.tradeExceptions),
      createdTPE: teamResult.createdTPE,
      incomingPlayers: validationTeams[idx]?.receives || [],
      outgoingPlayers: tradeTeams[idx]?.sends || [],
      teamCode: teamUpdate.teamCode || '',
      seasonId,
      seasonYear: currentYear,
      timestampISO,
      worldId: resolvedWorldId,
      mutationType: resolvedMutationType,
      mutationId: resolvedMutationId,
    });

    if (lifecycleResult.blockingIssues.length > 0) {
      teamResult._tpeConsumptionErrors = lifecycleResult.blockingIssues;
      teamResult._blocked = true;
      console.error(
        '[mutationPipeline] TPE fail-closed: blocking mutation due to invalid TPE state:',
        lifecycleResult.blockingIssues
      );
    }

    if (lifecycleResult.warnings.length > 0) {
      const isDev =
        import.meta.env?.DEV || process.env.NODE_ENV === 'development';
      if (isDev) {
        console.warn(
          '[mutationPipeline] Phase 47C TPE consumption warnings:',
          lifecycleResult.warnings
        );
      }
      teamResult._tpeConsumptionWarnings = lifecycleResult.warnings;
    }

    // Continue evaluating exception failures; a no-player/no-election transfer
    // must not rewrite balances/history merely to normalize their shape.
    if (
      preserveFinances &&
      (teamResult.createdTPE || lifecycleResult.historyEntries.length > 0)
    ) {
      throw new Error(
        'A draft-only trade produced an exception mutation. Apply is blocked.'
      );
    }
    if (!preserveFinances) {
      updatedTeam.tradeExceptions = lifecycleResult.updatedTradeExceptions;
      // Persistence prefers the canonical list. Keep the compute compatibility
      // field synchronized so a stale canonical balance cannot undo consumption.
      updatedTeam.exceptions = {
        ...updatedTeam.exceptions,
        tpe: lifecycleResult.updatedTradeExceptions,
      };

      if (lifecycleResult.historyEntries.length > 0) {
        appendExceptionHistory(updatedTeam, lifecycleResult.historyEntries);
      }
    }

    const transactionId =
      resolvedMutationId || `${resolvedMutationType}:${timestamp}`;
    const ledgerTeamCode = teamUpdate.teamCode;
    const hardCapEntry =
      ledgerTeamCode && teamResult.apronRestrictionEvaluation
        ? createTradeHardCapLedgerEntry({
            evaluation: teamResult.apronRestrictionEvaluation,
            teamCode: ledgerTeamCode,
            transactionId,
            effectiveAt: timestampISO,
          })
        : null;
    // CBA2-A05.16: a post-Regular-Season row F, H or I trade also hard-caps
    // the next Salary Cap Year.
    const subsequentYearEntry =
      hardCapEntry && ledgerTeamCode && teamResult.apronRestrictionEvaluation
        ? createSubsequentYearHardCapLedgerEntry({
            evaluation: teamResult.apronRestrictionEvaluation,
            teamCode: ledgerTeamCode,
            transactionId,
            effectiveAt: timestampISO,
          })
        : null;
    if (
      teamResult.apronRestrictionEvaluation?.subsequentYear &&
      hardCapEntry &&
      !subsequentYearEntry
    ) {
      throw new Error(
        'The next-season hard cap for this post-Regular-Season trade could not be recorded. Apply is blocked.'
      );
    }
    for (const entryToAdd of [hardCapEntry, subsequentYearEntry]) {
      if (!entryToAdd) continue;
      const currentLedger = Array.isArray(updatedTeam.hardCapLedger)
        ? updatedTeam.hardCapLedger
        : [];
      updatedTeam.hardCapLedger = currentLedger.some(
        (entry) => entry.entryId === entryToAdd.entryId
      )
        ? currentLedger
        : [...currentLedger, entryToAdd];
    }
  });

  // CBA2-C07.3: a traded zero/one-YOS Minimum Contract takes its Apron uplift
  // row with it. The validator already counted the move in projected Apron
  // Team Salary; this writes the same move into each team's books.
  if (!preserveFinances) {
    const movementManifest = buildTradePlayerPersistenceManifest({
      payload,
      currentState,
      teamUpdates,
    });
    if ('error' in movementManifest) {
      return { success: false, error: movementManifest.error };
    }
    const booksByTeam = new Map<string, unknown>(
      currentState.teams.map((entry) => [
        String(entry.teamCode),
        (entry.team as { salaryBookInputs?: unknown } | undefined)
          ?.salaryBookInputs,
      ])
    );
    const upliftMove = moveTradeMinimumUplifts({
      booksByTeam,
      movements: movementManifest.playerMovements.map((movement) => ({
        playerId: movement.playerId,
        fromTeam: movement.sourceTeamCode,
        toTeam: movement.destinationTeamCode,
      })),
      asOfDate: payload.asOfDate ?? payload.tradeCtx?.asOfDate,
      transactionId:
        resolvedMutationId || `${resolvedMutationType}:${timestamp}`,
    });
    if (!upliftMove.ok) return { success: false, error: upliftMove.error };
    for (const [teamCode, books] of upliftMove.books) {
      const update = teamUpdates.find((entry) => entry.teamCode === teamCode);
      if (!update?.team) {
        return {
          success: false,
          error: `Minimum Contract uplift moved for ${teamCode}, which is not in this trade.`,
        };
      }
      update.team.salaryBookInputs = books;
    }
    // CBA2-C06.3 / CBA2-C07.2: an Unlikely Bonus row moves the same way. The
    // validator already matched each row to its Contract and counted the move.
    for (const [teamCode, books] of upliftMove.books) {
      booksByTeam.set(teamCode, books);
    }
    const bonusMove = moveTradePerformanceBonuses({
      booksByTeam,
      movements: movementManifest.playerMovements.map((movement) => ({
        playerId: movement.playerId,
        fromTeam: movement.sourceTeamCode,
        toTeam: movement.destinationTeamCode,
      })),
      asOfDate: payload.asOfDate ?? payload.tradeCtx?.asOfDate,
      transactionId:
        resolvedMutationId || `${resolvedMutationType}:${timestamp}`,
    });
    if (!bonusMove.ok) return { success: false, error: bonusMove.error };
    for (const [teamCode, books] of bonusMove.books) {
      const update = teamUpdates.find((entry) => entry.teamCode === teamCode);
      if (!update?.team) {
        return {
          success: false,
          error: `An Unlikely Bonus moved for ${teamCode}, which is not in this trade.`,
        };
      }
      update.team.salaryBookInputs = books;
    }
  }

  // Phase 11.3: Build entitlementsTraded structure for event log
  // Format: { [teamCode]: { out: string[], in: string[] } }
  // Phase 11.3.1: Respect toTeamId routing when present (for multi-team trades)
  const entitlementsTraded: TradeEntitlementsMovedByTeam = {};
  for (const teamTrade of tradeTeams) {
    const teamKey = normalizeTradeTeamCodeLike(teamTrade.teamCode);
    if (!teamKey) {
      continue;
    }

    // Outgoing entitlement IDs from this team (unchanged)
    const outIds = (teamTrade.entitlementsOut || [])
      .map((entitlement) => {
        const rawEntitlementId = entitlement.entitlementId ?? entitlement.id;
        return rawEntitlementId == null ? null : String(rawEntitlementId);
      })
      .filter((entitlementId): entitlementId is string =>
        Boolean(entitlementId)
      );

    // Incoming entitlement IDs: respect toTeamId routing when present
    // Phase 11.3.1: Only include entitlement if:
    //   - toTeamId is NOT set (broadcast mode - all teams receive)
    //   - OR toTeamId matches this team's key (teamKey or teamCode)
    const inIds: string[] = [];
    for (const otherTrade of tradeTeams) {
      const otherTeamKey = normalizeTradeTeamCodeLike(otherTrade.teamCode);
      if (otherTeamKey === teamKey) {
        continue;
      }

      for (const entitlement of otherTrade.entitlementsOut || []) {
        const rawEntitlementId = entitlement.entitlementId ?? entitlement.id;
        const entitlementId =
          rawEntitlementId == null ? null : String(rawEntitlementId);
        if (!entitlementId) {
          continue;
        }

        const routedTo =
          entitlement.toTeamId == null ? null : String(entitlement.toTeamId);
        const teamCode = normalizeTradeTeamCodeLike(teamTrade.teamCode);
        if (!routedTo || routedTo === teamKey || routedTo === teamCode) {
          inIds.push(entitlementId);
        }
      }
    }

    // Only add entry if there are entitlement transfers
    if (outIds.length > 0 || inIds.length > 0) {
      entitlementsTraded[teamKey] = {
        out: [...new Set(outIds)],
        in: [...new Set(inIds)],
      };
    }
  }

  // TM-PICKS-E1: Build entitlementUpdates for holderTeam patches
  // When an entitlement is traded, we need to update its holderTeam field
  // in the world overlay so downstream readers see the correct owner.
  const entitlementUpdates: EntitlementUpdateLike[] = [];
  if (Object.keys(entitlementsTraded).length > 0) {
    for (const [teamKey, transfers] of Object.entries(entitlementsTraded)) {
      // For each entitlement this team received, patch holderTeam to this team
      for (const entitlementId of transfers.in) {
        entitlementUpdates.push({
          entitlementId,
          holderTeam: teamKey,
        });
      }
    }
  }

  // FAIL-CLOSED: If any team had TPE consumption errors, block the entire mutation
  const blockedTeams = (validation.teamResults || []).filter(
    (teamResult) => teamResult?._blocked
  );
  if (blockedTeams.length > 0) {
    const allErrors = blockedTeams
      .flatMap((teamResult) =>
        Array.isArray(teamResult._tpeConsumptionErrors)
          ? teamResult._tpeConsumptionErrors
          : []
      )
      .filter(
        (issue): issue is TradeTpeConsumptionIssue =>
          !!issue &&
          typeof issue === 'object' &&
          'reason' in issue &&
          typeof (issue as { reason?: unknown }).reason === 'string'
      );
    return {
      success: false,
      error: `TPE fail-closed: ${allErrors.map((issue) => issue.reason).join('; ')}`,
      _tpeConsumptionErrors: allErrors,
    };
  }

  const salaryMatchingPaths = validation.teamResults.flatMap(
    (teamResult, index) => {
      const teamCode = teamUpdates[index]?.teamCode;
      if (!teamCode || !teamResult.salaryMatchingPathEvaluation) return [];
      return [
        {
          teamCode,
          evaluation: teamResult.salaryMatchingPathEvaluation,
        },
      ];
    }
  );
  const apronRestrictions = validation.teamResults.flatMap(
    (teamResult, index) => {
      const teamCode = teamUpdates[index]?.teamCode;
      if (!teamCode || !teamResult.apronRestrictionEvaluation) return [];
      return [
        {
          teamCode,
          evaluation: teamResult.apronRestrictionEvaluation,
        },
      ];
    }
  );

  if (!preserveFinances) {
    const exceptionError = applyTradeExceptionAcquisitions({
      salaryMatchingPaths,
      teamUpdates,
      timestamp,
      effectiveAt: timestampISO,
      seasonEndYear: toEndYear(seasonId),
    });
    if (exceptionError) return { success: false, error: exceptionError };
  } else if (
    salaryMatchingPaths.some(({ evaluation }) =>
      isExceptionTradePath(evaluation.electedPath)
    )
  ) {
    return {
      success: false,
      error: 'A draft-only trade cannot use a free-agent exception.',
    };
  }

  let governedCashReceipt = null;
  const cashRouting = resolveTradeCashRouting(tradeTeams);
  if (!cashRouting.ok) {
    return {
      success: false,
      error: `Cash routing changed before Apply: ${cashRouting.errors.join('; ')}`,
    };
  }
  const routedCashTeams = cashRouting.teams;
  const hasCashConsideration = routedCashTeams.some(
    (team) =>
      (cashDollarsToCents(team.cashSent) || 0) > 0 ||
      (cashDollarsToCents(team.cashReceived) || 0) > 0
  );
  if (hasCashConsideration) {
    if (!resolvedWorldId || !resolvedMutationId) {
      return {
        success: false,
        error:
          'Governed cash consideration requires exact world and transaction identity.',
      };
    }
    const governedCashTeamSnapshots =
      currentState.governedCashTeamSnapshots ?? [];
    const currentTeamCodes = new Set(
      currentState.teams.map((entry) => String(entry.teamCode || '').trim())
    );
    const cashSnapshotTeamCodes = new Set(
      governedCashTeamSnapshots.map((snapshot) => snapshot.teamId)
    );
    if (
      governedCashTeamSnapshots.length !== currentState.teams.length ||
      currentTeamCodes.size !== cashSnapshotTeamCodes.size ||
      [...currentTeamCodes].some(
        (teamCode) => !cashSnapshotTeamCodes.has(teamCode)
      )
    ) {
      return {
        success: false,
        error:
          'Governed cash consideration requires exact saved-world Team snapshots.',
      };
    }
    const teamResultByCode = new Map(
      validation.teamResults.map((teamResult) => [
        normalizeTradeTeamCodeLike(teamResult.teamCode),
        teamResult,
      ])
    );
    const routedTeamByCode = new Map(
      routedCashTeams.map((team) => [
        normalizeTradeTeamCodeLike(team.teamCode),
        team,
      ])
    );
    const expectedPaidByTeam = new Map<string, number>();
    const expectedReceivedByTeam = new Map<string, number>();
    const entries: GovernedCashLedgerEntry[] = [];

    for (const payer of routedCashTeams) {
      const payerCode = normalizeTradeTeamCodeLike(payer.teamCode);
      const destinationCode = normalizeTradeTeamCodeLike(payer.cashToTeamId);
      const amountCents = cashDollarsToCents(payer.cashSent);
      if (!payerCode || amountCents === null || amountCents === 0) continue;
      if (!destinationCode || !routedTeamByCode.has(destinationCode)) {
        return {
          success: false,
          error: `Governed cash routing for ${payerCode} has no exact recipient.`,
        };
      }
      const payerEvaluation =
        teamResultByCode.get(payerCode)?.cashConsiderationEvaluation;
      const receiverEvaluation =
        teamResultByCode.get(destinationCode)?.cashConsiderationEvaluation;
      if (
        payerEvaluation?.status !== 'PASS' ||
        receiverEvaluation?.status !== 'PASS' ||
        !payerEvaluation.proof ||
        !receiverEvaluation.proof ||
        payerEvaluation.salaryCapYear === null ||
        receiverEvaluation.salaryCapYear !== payerEvaluation.salaryCapYear ||
        !payerEvaluation.transactionAt ||
        receiverEvaluation.transactionAt !== payerEvaluation.transactionAt
      ) {
        return {
          success: false,
          error:
            'Governed cash consideration no longer has matching paid and received authority.',
        };
      }
      expectedPaidByTeam.set(
        payerCode,
        (expectedPaidByTeam.get(payerCode) || 0) + amountCents
      );
      expectedReceivedByTeam.set(
        destinationCode,
        (expectedReceivedByTeam.get(destinationCode) || 0) + amountCents
      );
      entries.push(
        {
          entryVersion: 1,
          entryId: `${resolvedMutationId}:cash:${payerCode}:PAID:${destinationCode}`,
          transactionId: resolvedMutationId,
          worldId: resolvedWorldId,
          teamId: payerCode,
          counterpartyTeamId: destinationCode,
          direction: 'PAID',
          amountCents,
          salaryCapYear: payerEvaluation.salaryCapYear,
          transactionAt: payerEvaluation.transactionAt,
          recordedAt: timestampISO,
          canonLeafIds: [
            ...new Set([...payerEvaluation.canonLeafIds, 'CBA2-A05.11']),
          ],
          proof: payerEvaluation.proof,
        },
        {
          entryVersion: 1,
          entryId: `${resolvedMutationId}:cash:${destinationCode}:RECEIVED:${payerCode}`,
          transactionId: resolvedMutationId,
          worldId: resolvedWorldId,
          teamId: destinationCode,
          counterpartyTeamId: payerCode,
          direction: 'RECEIVED',
          amountCents,
          salaryCapYear: receiverEvaluation.salaryCapYear,
          transactionAt: receiverEvaluation.transactionAt,
          recordedAt: timestampISO,
          canonLeafIds: [...receiverEvaluation.canonLeafIds],
          proof: receiverEvaluation.proof,
        }
      );
    }

    const cashEvaluations: GovernedCashEvaluation[] = [];
    for (const [teamCode, routedTeam] of routedTeamByCode) {
      if (!teamCode) continue;
      const teamResult = teamResultByCode.get(teamCode);
      const cashEvaluation = teamResult?.cashConsiderationEvaluation;
      const sentCents = expectedPaidByTeam.get(teamCode) || 0;
      const receivedCents = expectedReceivedByTeam.get(teamCode) || 0;
      if (sentCents === 0 && receivedCents === 0) continue;
      if (
        cashEvaluation?.status !== 'PASS' ||
        cashEvaluation.cashSentCents !== sentCents ||
        cashEvaluation.cashReceivedCents !== receivedCents ||
        cashDollarsToCents(routedTeam.cashSent) !== sentCents ||
        cashDollarsToCents(routedTeam.cashReceived) !== receivedCents
      ) {
        return {
          success: false,
          error: `Governed cash evaluation for ${teamCode} diverged before Apply.`,
        };
      }
      cashEvaluations.push(cashEvaluation);
    }

    for (const teamUpdate of teamUpdates) {
      const teamCode = normalizeTradeTeamCodeLike(teamUpdate.teamCode);
      if (!teamCode || !teamUpdate.team) continue;
      const teamEntries = entries.filter((entry) => entry.teamId === teamCode);
      if (teamEntries.length === 0) continue;
      const parsedLedger = GovernedCashLedgerZ.safeParse(
        teamUpdate.team.cashLedger
      );
      const evaluationForTeam =
        teamResultByCode.get(teamCode)?.cashConsiderationEvaluation;
      if (
        !parsedLedger.success ||
        evaluationForTeam?.ledgerVersion !== parsedLedger.data.ledgerVersion ||
        teamEntries.some((entry) =>
          parsedLedger.data.entries.some(
            (existing) => existing.entryId === entry.entryId
          )
        )
      ) {
        return {
          success: false,
          error: `Governed cash ledger for ${teamCode} changed or already contains this transaction.`,
        };
      }
      teamUpdate.team.cashLedger = GovernedCashLedgerZ.parse({
        ...parsedLedger.data,
        ledgerVersion: parsedLedger.data.ledgerVersion + teamEntries.length,
        entries: [...parsedLedger.data.entries, ...teamEntries],
      });
    }

    const payingTeamCodes = [...expectedPaidByTeam.entries()]
      .filter(([, amount]) => amount > 0)
      .map(([teamCode]) => teamCode);
    for (const payingTeamCode of payingTeamCodes) {
      const teamResult = teamResultByCode.get(payingTeamCode);
      const teamUpdate = teamUpdates.find(
        (entry) =>
          canonicalizeTradeCashTeamId(entry.teamCode) === payingTeamCode
      );
      const hasRowI =
        teamResult?.apronRestrictionEvaluation?.attachedRestrictions.some(
          (trigger) => trigger.restrictionRow === 'I'
        );
      const hasHardCapEntry = (teamUpdate?.team?.hardCapLedger || []).some(
        (entry) =>
          entry.transactionId === resolvedMutationId &&
          Array.isArray(entry.triggers) &&
          entry.triggers.some((trigger) => trigger.restrictionRow === 'I')
      );
      if (
        teamResult?.apronRestrictionEvaluation?.status !== 'PASS' ||
        !hasRowI ||
        !hasHardCapEntry
      ) {
        return {
          success: false,
          error: `Cash-paying Team ${payingTeamCode} lacks a complete governed Row I hard-cap result.`,
        };
      }
    }

    const salaryCapYears = new Set(
      cashEvaluations.map((evaluation) => evaluation.salaryCapYear)
    );
    const transactionDates = new Set(
      cashEvaluations.map((evaluation) => evaluation.transactionAt)
    );
    if (
      entries.length < 2 ||
      salaryCapYears.size !== 1 ||
      transactionDates.size !== 1
    ) {
      return {
        success: false,
        error: 'Governed cash receipt cannot reconcile one transaction year.',
      };
    }
    governedCashReceipt = GovernedCashReceiptZ.parse({
      receiptVersion: 1,
      receiptId: `${resolvedMutationId}:cash-receipt`,
      transactionId: resolvedMutationId,
      worldId: resolvedWorldId,
      salaryCapYear: [...salaryCapYears][0],
      transactionAt: [...transactionDates][0],
      committedAt: timestampISO,
      teamEvaluations: cashEvaluations,
      entries,
      expectedTeamSnapshots: governedCashTeamSnapshots,
      salaryBookCashDeltas: cashEvaluations.map((evaluation) => ({
        teamId: evaluation.teamId,
        teamSalary: 0,
        apronTeamSalary: 0,
        taxSalary: 0,
      })),
      tradeReceipt: removeUndefinedDeep(
        validatedContext._rawValidation?.tradeReceipt ?? null
      ),
      verificationStatus: 'complete',
      canonLeafIds: [
        ...new Set([
          ...cashEvaluations.flatMap((evaluation) => evaluation.canonLeafIds),
          'CBA2-A05.11',
        ]),
      ],
    });
  }

  let governedSignAndTradeReceipt = null;
  if (governedSignAndTradeAuthority) {
    const authority = governedSignAndTradeAuthority;
    const sourceUpdate = teamUpdates.find(
      (entry) => entry.teamCode === authority.sourceTeamId
    );
    const destinationUpdate = teamUpdates.find(
      (entry) => entry.teamCode === authority.destinationTeamId
    );
    const sourceBefore = currentState.teams.find(
      (entry) => entry.teamCode === authority.sourceTeamId
    )?.team;
    const destinationBefore = currentState.teams.find(
      (entry) => entry.teamCode === authority.destinationTeamId
    )?.team;
    if (
      !sourceUpdate?.team ||
      !destinationUpdate?.team ||
      !sourceBefore ||
      !destinationBefore ||
      !resolvedWorldId ||
      !resolvedMutationId
    ) {
      return {
        success: false,
        error:
          'Governed sign-and-trade cannot reconcile both exact Team snapshots and operation identity.',
      };
    }
    const destinationPlayer = (destinationUpdate.team.players || []).find(
      (candidate) =>
        String(
          candidate.player_id || candidate.playerId || candidate.id || ''
        ) === authority.playerId
    );
    if (!destinationPlayer?.contract) {
      return {
        success: false,
        error:
          'Governed sign-and-trade did not author the Contract on the receiving Team.',
      };
    }
    const normalizedContract = normalizeContractForWorld({
      ...destinationPlayer.contract,
      contractType: 'Sign & Trade',
      signingTeam: authority.sourceTeamId,
      signingDate: authority.transactionAt,
      signedUsing: authority.contract.signedUsing,
    }) as ArchitectMutationContract | null;
    const normalizedRows = (normalizedContract?.salariesByYear || []).map(
      (row) => ({
        season: row.season,
        salary: row.salary,
        capHit: row.capHit,
        guaranteed: row.guaranteed,
        guaranteedAmount: row.guaranteedAmount,
        option: row.option ?? null,
        likelyBonuses: Number(row.incentives?.likely || 0),
        unlikelyBonuses: Number(row.incentives?.unlikely || 0),
      })
    );
    if (
      !normalizedContract ||
      mutationSnapshotDigest(normalizedRows) !==
        mutationSnapshotDigest(authority.contract.rows)
    ) {
      return {
        success: false,
        error:
          'The authored sign-and-trade Contract diverged from its live governed authority.',
      };
    }
    destinationPlayer.contract = normalizedContract;
    const signingEnvelope = resolveGovernedSeasonEnvelope({
      asOfDate: authority.transactionAt,
      salaryCapYear: authority.salaryCapYear,
      requiredAuthority: 'official',
      team: {
        teamId: authority.destinationTeamId,
        teamCode: authority.destinationTeamId,
        worldId: authority.worldId,
      },
    });
    if (
      signingEnvelope.status !== 'complete' ||
      !signingEnvelope.inputManifest ||
      mutationSnapshotDigest(signingEnvelope.inputManifest) !==
        mutationSnapshotDigest(authority.seasonInputManifest)
    ) {
      return {
        success: false,
        error:
          'Governed sign-and-trade signing authority no longer matches the live official Season inputs.',
      };
    }
    const signingAuthority: GovernedSigningAuthority = {
      worldDate: authority.transactionAt,
      effectiveAt: authority.transactionAt,
      salaryCapYear: authority.salaryCapYear,
      seasonKey: authority.seasonKey,
      firstYearSalary: authority.contract.firstSeasonSalary,
      firstYearCapHit: authority.contract.rows[0].capHit,
      exceptionCharge: authority.contract.firstSeasonSalary,
      canonLeafIds: authority.canonLeafIds,
      seasonInputManifest: signingEnvelope.inputManifest,
    };
    const signingHistory = buildGovernedSigningHistory({
      contract: normalizedContract,
      playerId: authority.playerId,
      teamId: authority.destinationTeamId,
      signingTeamId: authority.sourceTeamId,
      sourceKind: 'saved-world-sign-and-trade',
      worldId: resolvedWorldId,
      operationId: resolvedMutationId,
      authoringIdentity: authority.authoringIdentity,
      recordedAt: authority.recordedAt,
      authority: signingAuthority,
    });
    destinationUpdate.team.contractEventLedgers = [
      ...(destinationUpdate.team.contractEventLedgers || []).filter(
        (ledger) => ledger.ledgerId !== signingHistory.ledger.ledgerId
      ),
      signingHistory.ledger,
    ];
    const sourceRosterChargeError = updateIncompleteRosterChargeAfterSigning({
      beforeTeam: sourceBefore as ArchitectMutationTeamRecord,
      afterTeam: sourceUpdate.team as ArchitectMutationTeamRecord,
      salaryCapYear: authority.salaryCapYear,
      effectiveAt: authority.transactionAt,
      requireAuthenticatedBasis: true,
    });
    const destinationRosterChargeError =
      updateIncompleteRosterChargeAfterSigning({
        beforeTeam: destinationBefore as ArchitectMutationTeamRecord,
        afterTeam: destinationUpdate.team as ArchitectMutationTeamRecord,
        salaryCapYear: authority.salaryCapYear,
        effectiveAt: authority.transactionAt,
        requireAuthenticatedBasis: true,
      });
    if (sourceRosterChargeError || destinationRosterChargeError) {
      return {
        success: false,
        error: sourceRosterChargeError || destinationRosterChargeError || '',
      };
    }
    const salaryBookError = appendSigningSalaryBookAdjustments({
      team: destinationUpdate.team as ArchitectMutationTeamRecord,
      player: destinationPlayer as ArchitectMutationPlayerRecord,
      contract: normalizedContract,
      authority: signingAuthority,
      mechanism: 'CAP_SPACE_OR_RIGHTS',
      operationId: resolvedMutationId,
    });
    if (salaryBookError) {
      return { success: false, error: salaryBookError };
    }
    [sourceUpdate, destinationUpdate].forEach((entry) => {
      entry.team!.totals = createCanonicalTeamTotalsSnapshot(
        entry.team!,
        authority.salaryCapYear,
        { asOfDate: authority.transactionAt }
      );
    });
    const destinationApron = apronRestrictions.find(
      (entry) => entry.teamCode === authority.destinationTeamId
    )?.evaluation;
    const destinationSalaryPath = salaryMatchingPaths.find(
      (entry) => entry.teamCode === authority.destinationTeamId
    )?.evaluation;
    // A sign-and-trade Contract covers at least three seasons (CBA 12.8), so
    // it can never be a Minimum Exception acquisition (one or two seasons).
    if (destinationSalaryPath?.electedPath === 'MINIMUM_EXCEPTION') {
      return {
        success: false,
        error:
          'A sign-and-trade player cannot be acquired with the Minimum Exception: the new Contract must cover at least three seasons.',
      };
    }
    const destinationAcquisitionCapacity =
      destinationSalaryPath?.maximumIncoming == null
        ? null
        : destinationSalaryPath.electedPath === 'ROOM'
          ? destinationSalaryPath.maximumIncoming -
            (destinationSalaryPath.allowance || 0)
          : destinationSalaryPath.maximumIncoming;
    if (
      destinationSalaryPath?.status !== 'PASS' ||
      destinationAcquisitionCapacity === null ||
      authority.salaryTreatment.assigneeRoomAmount >
        destinationAcquisitionCapacity
    ) {
      return {
        success: false,
        error:
          destinationAcquisitionCapacity === null
            ? destinationSalaryPath?.missingInputs.length
              ? `Governed sign-and-trade assignee salary path lacks exact input: ${destinationSalaryPath.missingInputs.join(', ')}.`
              : destinationSalaryPath?.violations.length
                ? `Governed sign-and-trade assignee salary path failed: ${destinationSalaryPath.violations.join('; ')}`
                : 'Governed sign-and-trade cannot authenticate the assignee Room or qualifying Exception capacity.'
            : `Governed sign-and-trade Salary plus unlikely bonuses exceeds assignee Room by $${(
                authority.salaryTreatment.assigneeRoomAmount -
                destinationAcquisitionCapacity
              ).toLocaleString('en-US')}.`,
      };
    }
    const hardCapEntry = (destinationUpdate.team.hardCapLedger || []).find(
      (entry) =>
        entry.transactionId === resolvedMutationId &&
        entry.triggers.some((trigger) => trigger.restrictionRow === 'C')
    );
    if (
      destinationApron?.status !== 'PASS' ||
      !destinationApron.attachedRestrictions.some(
        (trigger) => trigger.restrictionRow === 'C'
      ) ||
      !hardCapEntry
    ) {
      return {
        success: false,
        error: `The receiving Team lacks a complete governed Row C First Apron hard-cap result (status=${destinationApron?.status || 'missing'}, rowC=${destinationApron?.attachedRestrictions.some((trigger) => trigger.restrictionRow === 'C') === true ? 'present' : 'missing'}, ledger=${hardCapEntry ? 'present' : 'missing'}, missingInputs=${destinationApron?.missingInputs.join(',') || 'none'}).`,
      };
    }
    const destinationApronTeamSalary = safeIntegerMoney(
      (destinationUpdate.team.totals as Record<string, unknown>).apronTeamSalary
    );
    if (
      destinationApronTeamSalary === null ||
      destinationApron.postTransactionApronTeamSalary !==
        destinationApronTeamSalary ||
      destinationApronTeamSalary > hardCapEntry.ceiling
    ) {
      return {
        success: false,
        error:
          'The receiving Team’s live post-transaction Apron Team Salary does not reconcile to its governed Row C First Apron result.',
      };
    }
    const salaryBooks = [];
    for (const entry of [sourceUpdate, destinationUpdate]) {
      const totals = entry.team!.totals as Record<string, unknown>;
      const teamSalary = safeIntegerMoney(totals.teamSalary);
      const apronTeamSalary = safeIntegerMoney(totals.apronTeamSalary);
      const taxSalary = safeIntegerMoney(totals.taxSalary);
      if (
        teamSalary === null ||
        apronTeamSalary === null ||
        taxSalary === null
      ) {
        return {
          success: false,
          error: `Governed salary books are incomplete for ${entry.teamCode}.`,
        };
      }
      salaryBooks.push({
        teamId: String(entry.teamCode),
        teamSalary,
        apronTeamSalary,
        taxSalary,
      });
    }
    const tradeReceipt = {
      receiptVersion: 1,
      worldId: resolvedWorldId,
      transactionId: resolvedMutationId,
      playerId: authority.playerId,
      sourceTeamId: authority.sourceTeamId,
      destinationTeamId: authority.destinationTeamId,
      transactionAt: authority.transactionAt,
      assignorSalary: authority.salaryTreatment.assignorSalary,
      assigneeSalary: authority.salaryTreatment.assigneeSalary,
      assigneeRoomAmount: authority.salaryTreatment.assigneeRoomAmount,
      assigneeAcquisitionCapacity: destinationAcquisitionCapacity,
      bycTriggered: authority.salaryTreatment.bycTriggered,
      poisonPillTriggered: authority.salaryTreatment.poisonPillTriggered,
      salaryMatchingPaths,
      apronRestrictions,
      salaryBooks,
    };
    governedSignAndTradeReceipt = GovernedSignAndTradeReceiptZ.parse({
      receiptVersion: 1,
      receiptId: `${resolvedMutationId}:sign-and-trade-receipt`,
      transactionId: resolvedMutationId,
      worldId: resolvedWorldId,
      sourceTeamId: authority.sourceTeamId,
      destinationTeamId: authority.destinationTeamId,
      playerId: authority.playerId,
      salaryCapYear: authority.salaryCapYear,
      transactionAt: authority.transactionAt,
      committedAt: authority.recordedAt,
      authorityDigest: mutationSnapshotDigest(authority),
      contractId: signingHistory.contractId,
      contractEventId: signingHistory.eventId,
      contractLedgerId: signingHistory.ledger.ledgerId,
      contractLedgerVersion: signingHistory.ledger.ledgerVersion,
      hardCapEntryId: hardCapEntry.entryId,
      salaryBooks,
      tradeReceipt,
      verificationStatus: 'complete',
      canonLeafIds: authority.canonLeafIds,
    });
  }

  const tradePlayerManifest = buildTradePlayerPersistenceManifest({
    payload,
    currentState,
    teamUpdates,
  });

  if (preserveFinances) {
    for (const update of teamUpdates) {
      const before = currentState.teams.find(
        (entry) => entry.teamCode === update.teamCode
      );
      if (!before || !update.team)
        throw new Error('Draft financial state is incomplete.');
      assertDraftFinancialStateUnchanged(before.team, update.team);
    }
    retainPreservedDraftUpdates(teamUpdates, currentState.teams);
  }

  if ('error' in tradePlayerManifest) {
    return {
      success: false,
      error: tradePlayerManifest.error,
    };
  }

  // Invalid drafts retain their existing validation reason and never write.
  if (!preserveFinances && validation.legal) {
    const acquisitionError = recordTradeAcquisitions({
      teamUpdates,
      movements: tradePlayerManifest.playerMovements,
      salaryMatchingPaths,
      transactionId:
        resolvedMutationId || `${resolvedMutationType}:${timestamp}`,
      asOfDate: payload.asOfDate ?? payload.tradeCtx?.asOfDate,
    });
    if (acquisitionError) return { success: false, error: acquisitionError };
  }

  playerUpdates.push(...tradePlayerManifest.playerUpdates);
  playerDeletes.push(...tradePlayerManifest.playerDeletes);

  const metadata: TradeMutationMetadata = {
    type: 'trade',
    playerMovements: tradePlayerManifest.playerMovements,
    teamsInvolved: teamUpdates.map((teamUpdate) => teamUpdate.teamCode),
    playersTraded: tradeTeams.flatMap((teamTrade) =>
      (teamTrade.sends || []).map(
        (player) => player.player_id || player.displayName || player.name
      )
    ),
    // Phase 11.3: Include entitlement transfers per team (IDs only for lightweight payload)
    entitlementsTraded:
      Object.keys(entitlementsTraded).length > 0
        ? entitlementsTraded
        : undefined,
    salaryMatchingPaths:
      salaryMatchingPaths.length > 0 ? salaryMatchingPaths : undefined,
    apronRestrictions:
      apronRestrictions.length > 0 ? apronRestrictions : undefined,
    timestamp,
    ...(governedCashReceipt ? { governedCashReceipt } : {}),
    ...(governedSignAndTradeAuthority ? { governedSignAndTradeAuthority } : {}),
    ...(governedSignAndTradeReceipt ? { governedSignAndTradeReceipt } : {}),
  };

  // Phase 56: Return pure compute result - validation context is passed through, not created here
  return {
    success: true,
    ...(governedCashReceipt ? { _requiresGovernedCashPersistence: true } : {}),
    ...(governedSignAndTradeAuthority
      ? { _requiresGovernedSignAndTradePersistence: true }
      : {}),
    teamUpdates,
    playerUpdates,
    playerDeletes,
    // TM-PICKS-E1: Include entitlement doc patches for persistence
    entitlementUpdates,
    metadata,
    // Phase 56: Pass through the provided validated context (created externally)
    _validatedTradeContext: validatedContext,
  };
}

/**
 * Names the first traded player whose live salary authority pays a trade
 * bonus, or returns null. Saving the bonus onto the receiving Contract is a
 * later step, so such a trade is checked but not saved yet.
 */
export function findUnsavedTradeBonus(
  tradeTeams: ReadonlyArray<{ sends?: ReadonlyArray<unknown> | null }>,
  currentTeams: ReadonlyArray<{ team?: unknown }>
): string | null {
  const sentIds = new Set(
    tradeTeams.flatMap((teamTrade) =>
      (teamTrade.sends || []).flatMap((sent) => {
        const row = sent as Record<string, unknown>;
        const id = row.player_id ?? row.playerId ?? row.id;
        return id == null ? [] : [String(id)];
      })
    )
  );
  for (const entry of currentTeams) {
    const players = (entry.team as { players?: unknown } | undefined)?.players;
    if (!Array.isArray(players)) continue;
    for (const player of players as Record<string, unknown>[]) {
      const id = player.player_id ?? player.playerId ?? player.id;
      if (id == null || !sentIds.has(String(id))) continue;
      const basis = player.governedTradeSalaryBasis as
        | { tradeBonus?: { allocations?: unknown } | null }
        | undefined;
      // The bonus actually payable: allocations after any maximum cut.
      const allocations = basis?.tradeBonus?.allocations;
      const payable = Array.isArray(allocations)
        ? (allocations as { amount?: unknown }[]).reduce(
            (sum, entry) =>
              sum + (typeof entry?.amount === 'number' ? entry.amount : 0),
            0
          )
        : 0;
      if (payable > 0) {
        const name = String(player.name ?? player.displayName ?? id);
        return `${name}'s trade bonus ($${payable.toLocaleString('en-US')}) is checked but cannot be saved yet. Saving trades that pay a trade bonus comes in a later update.`;
      }
    }
  }
  return null;
}

/**
 * A team that took players into a free-agent exception consumes that
 * exception and, for the Non-Taxpayer MLE and BAE, takes the same First Apron
 * hard cap a signing with it would (canon 7.3, 8.2). Returns an error, or
 * null after updating the teams in place.
 */
export function applyTradeExceptionAcquisitions({
  salaryMatchingPaths,
  teamUpdates,
  timestamp,
  effectiveAt,
  seasonEndYear,
}: {
  salaryMatchingPaths: ReadonlyArray<{
    teamCode: string;
    evaluation: Pick<
      TradeSalaryPathEvaluation,
      'electedPath' | 'status' | 'actualIncoming'
    >;
  }>;
  teamUpdates: ReadonlyArray<TradeTeamUpdate>;
  timestamp: number;
  effectiveAt: string;
  seasonEndYear: number | null;
}): string | null {
  for (const { teamCode, evaluation } of salaryMatchingPaths) {
    const path = evaluation.electedPath;
    if (!isExceptionTradePath(path)) continue;
    const team = teamUpdates.find((entry) => entry.teamCode === teamCode)?.team;
    if (evaluation.status !== 'PASS' || !team) {
      return `${teamCode} cannot use a free-agent exception in this trade.`;
    }
    const rule = EXCEPTION_TRADE_PATH_RULES[path];
    const consumption = consumeSigningExceptionUsage({
      updatedTeam: team,
      mechanism: rule.mechanism,
      contractValue: evaluation.actualIncoming,
      timestamp,
      effectiveAt,
      seasonEndYear,
    });
    if (consumption.error) return consumption.error;
    const hardCap = getSigningHardCapTriggerMetadata(rule.mechanism);
    if (hardCap) {
      team.hardCapped = 1;
      team.hardCapLevel = hardCap.hardCapLevel;
      team.hardCapReason = `${hardCap.hardCapReason} (trade)`;
      team.hardCapTriggeredBy = hardCap.hardCapTriggeredBy;
    }
  }
  return null;
}

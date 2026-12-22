/**
 * FILE: src/shared/components/EditContractModal.tsx
 * PURPOSE: Manage Architect contract actions (options, FA, extensions, waivers) with validation and rules profile guidance.
 * OWNERSHIP: Feature: architect/contracts
 *
 * HISTORY:
 *  - 2025-12-10: Integrated PlayerRulesProfile for extension defaults/validation (chunk_01).
 *  - 2025-12-10: Added fallback extension gating and FA/QO validation via rules profile (chunk_02).
 *  - 2025-12-17: Replaced deprecated extensionRules.js with salaryEngine for fallback.
 *  - 2025-12-24: Refactored to use shared capHelpers.js per Step 6 consolidation
 *  - 2026-05-31: Added full-width player card header (ContractCardHeader) for player-info card layout.
 *
 * LINKS:
 *  - Plan: plans/_archive/player-rules-architect/plan.md
 *  - Latest Chunk: plans/_archive/player-rules-architect/chunks/chunk_02.md
 *
 * TODO: Track consolidation progress in ARCHITECT_PHASE5_HARDENING.md Step 6
 *
 * REVISIT (2026-05-31): This modal's layout/visual design is NOT up to standard
 *   and needs a proper redesign pass. Known rough edges: the header + summary +
 *   action columns are fitted to height by hand (tight spacing, no scroll) and
 *   can still feel cramped on short viewports for long contracts; the overall
 *   look is functional but not polished. Treat the current header as interim,
 *   not the final design. Revisit holistically rather than with spot tweaks.
 */

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { Dialog, DialogContent } from '@/shared/components/ui/Dialog';
import { formatCurrencyFull } from '@/shared/utils/formatting';
import { getCapSettings } from '@/features/architect/utils/capHelpers';
import { normalizeSalaryBookAsOfDate } from '@/features/architect/utils/capTotals';
import { getContractYearsForDisplay } from '@/features/architect/utils/contractUtils';
import { useCapValidation } from '@/features/architect/hooks/useCapValidation';
import { ValidationWarnings } from '@/features/architect/shared/ValidationWarnings';
import { TeamSelectDropdown } from '@/shared/components/TeamSelectDropdown';
import { resolveTeamCode } from '@/features/architect/utils/worldTeamData';
import { useEditContractModalForm } from './EditContractModal.form.hook';
import { useEditContractModalPreflight } from './EditContractModal.preflight.hook';
import { ContractSummaryPanel } from './EditContractModal.SummaryPanel';
import { ContractCardHeader } from './EditContractModal.PlayerCardHeader';
import { ContractActionSelector } from './EditContractModal.ActionSelector';
import { ContractActionContext } from './EditContractModal.ActionContext';
import { ContractDetailsForm } from './EditContractModal.DetailsForm';
import { GovernedOptionNoticeForm } from './EditContractModal.OptionNoticeForm';
import { GovernedWaiverEvidenceForm } from './EditContractModal.WaiverEvidenceForm';
import type { GovernedOptionNoticeInput } from '@/schemas/governedOptionDecision';
import type { GovernedExtensionProposal } from '@/schemas/governedExtension';
import type { GovernedWaiverProposal } from '@/schemas/governedWaiver';
import {
  GovernedSignAndTradeProposalZ,
  type GovernedSignAndTradeProposal,
} from '@/schemas/governedSignAndTrade';
import { isZonedDateTime } from '@/features/architect/utils/governedSeason';
import { easternInstantCandidates } from '@/features/architect/utils/offerSheets/governedOfferSheetTime';
import {
  toEndYear,
  toSeasonCode,
} from '@/features/architect/utils/seasonFormat';
import {
  calculateCapHold,
  type CapHoldPlayerInput,
} from '@/features/architect/utils/capHolds';
import type {
  ContractYearWithNumberYear,
  ContractActionKey,
  SelectedContractAction,
  PlayerLike,
  PlayerRulesProfileLike,
  RulesLeagueContextLike,
  TeamCapSheetLike,
  OverrideMetadataLike,
  AuditLogEntryLike,
  ActionResultLike,
  StagedSigningPayloadLike,
  SignAndTradeInitiation,
  OfferSheetInitiation,
  ActionSetKey,
  EditContractModalProps,
  ValidationAuthority,
  ValidationStateLike,
  GovernedSignAndTradeProposalDraft,
} from './EditContractModal.types';
import {
  DEFAULT_VALIDATION_STATE,
  hasNumberContractYear,
  buildAdvisoryModalValidationState,
  buildAuthoritativePreflightState,
  buildValidationCopy,
  normalizeContractActionResult,
  ACTION_SETS,
  ACTION_LABELS,
  ACTION_DESCRIPTIONS,
  ACTION_TEST_IDS,
  isContractActionKey,
} from './EditContractModal.helpers';
export { normalizeContractActionResult } from './EditContractModal.helpers';

const EMPTY_GOVERNED_SIGN_AND_TRADE_PROPOSAL: GovernedSignAndTradeProposalDraft =
  {
    transactionAt: '',
    playerConsentConfirmed: false,
    higherMaxStatus: '',
    firstSeasonUnlikelyBonuses: '0',
    exhibit6Excluded: false,
    physicalExamStatus: 'not-required',
  };

export const EditContractModal = ({
  player,
  isOpen,
  onClose,
  onSignFreeAgent,
  onResign,
  onWaive,
  onOptionDecision,
  optionDecisionAvailability = null,
  extensionAvailability = null,
  waiverAvailability = null,
  onExtend,
  signAndTradeInitiation = null,
  onSignAndTrade,
  getSignAndTradePreflight = null,
  getOfferSheetPreflight = null,
  onRenounce,
  onStoreOfferSheet = null, // Phase 16
  initialAction = null,
  targetYear = null,
  actionYear: actionYearProp = null,
  actionContext = null, // 'option' | 'freeAgent' | null - from clicked cell
  teamCapSheet = null,
  currentYear: currentYearProp = null,
  worldId = null,
  worldAsOfDate = null,
  playerRulesProfile = null,
  rulesLeagueContext = null,
  actionsOverride = null,
  actionLabelsOverride = {},
  actionDescriptionsOverride = {},
  actionContextCopy = null,
  showOfferSheetToggle = null,
  onAuditLog = null, // Callback to record override audit entries
}: EditContractModalProps) => {
  const [selectedAction, setSelectedAction] =
    useState<SelectedContractAction>('');
  const [showValidationErrors, setShowValidationErrors] = useState(false);

  const [destinationTeamId, setDestinationTeamId] = useState<string | null>(
    null
  ); // Phase 23
  const [signAndTradeProposalDraft, setSignAndTradeProposalDraft] =
    useState<GovernedSignAndTradeProposalDraft>(
      EMPTY_GOVERNED_SIGN_AND_TRADE_PROPOSAL
    );
  const [buyoutAmountInput, setBuyoutAmountInput] = useState('');
  const [waiverLeagueReceiptInput, setWaiverLeagueReceiptInput] = useState('');
  const [waiverLeagueReceiptOffset, setWaiverLeagueReceiptOffset] =
    useState('');
  const [writtenStretchElection, setWrittenStretchElection] = useState(false);
  const [signedBuyoutAgreement, setSignedBuyoutAgreement] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [optionNotice, setOptionNotice] = useState<GovernedOptionNoticeInput>({
    deliveredAt: '',
    method: 'email',
    recipient: '',
    leagueReceivedAt: '',
    playersAssociationForwardedAt: '',
  });

  // Override state management
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [overrideText, setOverrideText] = useState('');
  const isOverrideConfirmed = overrideText === 'OVERRIDE';

  const normalizedTargetYear =
    typeof targetYear === 'number' ? targetYear : null;
  const normalizedActionYear =
    typeof actionYearProp === 'number' ? actionYearProp : null;
  const normalizedActionContext: ActionSetKey | null =
    actionContext === 'option' ||
    actionContext === 'freeAgent' ||
    actionContext === 'underContract'
      ? actionContext
      : null;
  const resolvedOfferSheetInitiation =
    useMemo<OfferSheetInitiation | null>(() => {
      if (getOfferSheetPreflight && onStoreOfferSheet) {
        return {
          getOfferSheetPreflight,
          onStoreOfferSheet,
        };
      }

      return null;
    }, [getOfferSheetPreflight, onStoreOfferSheet]);
  const resolvedShowOfferSheetToggle =
    typeof showOfferSheetToggle === 'boolean'
      ? showOfferSheetToggle && Boolean(resolvedOfferSheetInitiation)
      : Boolean(resolvedOfferSheetInitiation);

  const validationAsOfDate = normalizeSalaryBookAsOfDate(worldAsOfDate);
  const CURRENT_YEAR =
    (typeof currentYearProp === 'number' ? currentYearProp : null) ||
    (typeof rulesLeagueContext?.currentYear === 'number'
      ? rulesLeagueContext.currentYear
      : null) ||
    normalizedActionYear ||
    normalizedTargetYear ||
    0;
  const ACTION_YEAR =
    normalizedActionYear ??
    normalizedTargetYear ??
    (typeof rulesLeagueContext?.currentYear === 'number'
      ? rulesLeagueContext.currentYear
      : null) ??
    CURRENT_YEAR;
  const actionSeasonLabel = `${ACTION_YEAR - 1}-${String(
    ACTION_YEAR % 100
  ).padStart(2, '0')}`;

  const capSettings = useMemo(() => getCapSettings(ACTION_YEAR), [ACTION_YEAR]);

  const isSigningAction =
    selectedAction === 'signNew' || selectedAction === 'resign';

  const contractYears = useMemo<ContractYearWithNumberYear[]>(
    () => getContractYearsForDisplay(player).filter(hasNumberContractYear),
    [player]
  );

  const remainingGuaranteedForBuyout = useMemo(() => {
    const salaries = player?.contract?.salariesByYear || [];
    return salaries
      .filter((y) => {
        const season = String(y.season || '');
        const yearEnd = /^\d{4}-\d{2}$/.test(season)
          ? 2000 + parseInt(season.split('-')[1], 10)
          : parseInt(season, 10);
        return Number.isFinite(yearEnd) && yearEnd >= CURRENT_YEAR;
      })
      .filter((y) => y.guaranteed !== false)
      .reduce((sum, y) => sum + (Number(y.salary) || 0), 0);
  }, [CURRENT_YEAR, player]);

  const freeAgentYear =
    player?.freeAgentYear == null ? null : Number(player.freeAgentYear);
  const isFreeAgent =
    freeAgentYear != null &&
    Number.isFinite(freeAgentYear) &&
    freeAgentYear <= CURRENT_YEAR;

  // Only consider options on future years (not current season - that decision is already made)
  const optionYearEntry =
    (normalizedTargetYear
      ? contractYears.find(
          (yearEntry) =>
            yearEntry.year === normalizedTargetYear && yearEntry.option
        )
      : null) ??
    contractYears.find(
      (yearEntry) => yearEntry.year > CURRENT_YEAR && yearEntry.option
    );
  const optionYear = normalizedTargetYear ?? optionYearEntry?.year ?? null;
  const optionType =
    optionDecisionAvailability?.optionType ?? optionYearEntry?.option ?? null;

  useEffect(() => {
    const requirements = optionDecisionAvailability?.noticeRequirements;
    setOptionNotice({
      deliveredAt: '',
      method: requirements?.allowedMethods[0] ?? 'email',
      recipient: requirements?.recipientId ?? '',
      leagueReceivedAt: '',
      playersAssociationForwardedAt: '',
    });
  }, [
    optionDecisionAvailability?.contractId,
    optionDecisionAvailability?.targetYear,
    optionDecisionAvailability?.status,
  ]);
  const extensionStartYear = useMemo(() => {
    const governedStartYear = toEndYear(
      extensionAvailability?.firstExtendedSeason ?? null
    );
    if (governedStartYear) return governedStartYear;
    const latestContractEndYear = contractYears.reduce(
      (latestYear, yearEntry) => Math.max(latestYear, yearEntry.year),
      Number.NEGATIVE_INFINITY
    );
    const nextYearAfterContract = Number.isFinite(latestContractEndYear)
      ? latestContractEndYear + 1
      : CURRENT_YEAR + 1;

    return Math.max(nextYearAfterContract, CURRENT_YEAR + 1);
  }, [CURRENT_YEAR, contractYears, extensionAvailability?.firstExtendedSeason]);

  const lastSalaryForPrefill = useMemo(() => {
    if (!player) return 0;

    const years = [...contractYears].sort((a, b) => b.year - a.year);
    if (!years.length) return 0;

    if (isFreeAgent) {
      const lastYearEntry =
        years.find((y) => y.year <= CURRENT_YEAR) ?? years[0];
      return lastYearEntry?.salary || 0;
    }

    const targetYearForBase = optionYear ?? years[0]?.year;
    const targetEntry = years.find((y) => y.year === targetYearForBase);
    return targetEntry?.salary || 0;
  }, [CURRENT_YEAR, contractYears, isFreeAgent, optionYear, player]);

  const governedSignAndTradeProposal =
    useMemo<GovernedSignAndTradeProposal | null>(() => {
      const base = {
        proposalVersion: 1 as const,
        transactionAt: signAndTradeProposalDraft.transactionAt,
        playerConsentConfirmed:
          signAndTradeProposalDraft.playerConsentConfirmed,
        higherMaxStatus: signAndTradeProposalDraft.higherMaxStatus,
        firstSeasonUnlikelyBonuses: Number(
          signAndTradeProposalDraft.firstSeasonUnlikelyBonuses
        ),
        exhibit6Present: !signAndTradeProposalDraft.exhibit6Excluded,
        physicalExam: {
          status: signAndTradeProposalDraft.physicalExamStatus,
        },
      };
      const parsed = GovernedSignAndTradeProposalZ.safeParse(base);
      return parsed.success ? parsed.data : null;
    }, [signAndTradeProposalDraft]);

  const {
    extension,
    setExtension,
    salaryInputs,
    setSalaryInputs,
    selectedException,
    setSelectedException,
    isOfferSheet,
    setIsOfferSheet,
    offerSheetTiming,
    setOfferSheetTiming,
    extReason,
    extMax,
    signingGuardrails,
    availableSigningExceptions,
    contractDataForValidation,
    clampFirstYearToGuardrails,
    buildSalarySeries,
    toSalaryInputs,
    buildSigningDispatchPayload,
    buildCanonicalSigningDispatchPayload,
    buildOfferSheetDispatchPayload,
    signAndTradeDispatchPayload,
    offerSheetDispatchPayload,
  } = useEditContractModalForm({
    player,
    playerRulesProfile,
    capSettings,
    teamCapSheet,
    worldId,
    worldAsOfDate,
    asOfDate: validationAsOfDate,
    ACTION_YEAR,
    CURRENT_YEAR,
    lastSalaryForPrefill,
    initialAction,
    isSigningAction,
    selectedAction,
    isOpen: isOpen ?? false,
    resolvedShowOfferSheetToggle,
    governedSignAndTradeProposal,
  });

  // Seed the selected action from initialAction (e.g. a clicked cap-table cell or
  // a sign-and-trade hand-off) so the modal opens straight on that action's form
  // instead of the action picker. Resets to the picker when no initialAction is
  // given or the player changes. (Restored after the form-hook extraction dropped
  // this from the shared reset effect.)
  useEffect(() => {
    if (!player) return;
    setSelectedAction(
      initialAction && isContractActionKey(initialAction) ? initialAction : ''
    );
  }, [player, initialAction]);

  const hasOption = !!optionType;

  // Player is "under contract" if they have the current season or future guaranteed years
  const isUnderContract = contractYears.some((y) => y.year >= CURRENT_YEAR);

  // Player is expiring (for context text) - under contract now but no future years
  const isExpiring =
    isUnderContract && !contractYears.some((y) => y.year > CURRENT_YEAR);

  // Determine action set:
  // If actionContext is provided (from cell click), use it directly
  // Otherwise, infer from player's contract state (when clicking player name)
  const actionSet: ActionSetKey | null = normalizedActionContext
    ? normalizedActionContext
    : hasOption
      ? 'option'
      : isFreeAgent && !isUnderContract
        ? 'freeAgent'
        : isUnderContract
          ? 'underContract'
          : null;

  const actions = useMemo<ContractActionKey[]>(
    () =>
      (
        actionsOverride ||
        (actionSet ? ACTION_SETS[actionSet] : []) ||
        []
      ).filter(isContractActionKey),
    [actionSet, actionsOverride]
  );
  const playerDisplayName =
    player?.displayName ||
    player?.name ||
    player?.bio?.displayName ||
    'Selected player';
  const selectedActionLabel = selectedAction
    ? actionLabelsOverride[selectedAction] || ACTION_LABELS[selectedAction]
    : null;
  const actionContextTitle = selectedActionLabel || 'Choose contract action';
  const actionContextStageLabel = selectedActionLabel
    ? 'Editing terms'
    : 'Choosing action';
  const isExtendEligible = extensionAvailability?.status === 'ready';

  useEffect(() => {
    if (!extensionAvailability?.suggestedRoute) return;
    setExtension((previous) => ({
      ...previous,
      route:
        previous.route || extensionAvailability.suggestedRoute || undefined,
      conditionalHigherMaxPercentage:
        (previous.route || extensionAvailability.suggestedRoute) ===
        'rookie-scale'
          ? (previous.conditionalHigherMaxPercentage ?? null)
          : null,
      agreedDesignatedVeteranPercentage:
        (previous.route || extensionAvailability.suggestedRoute) ===
        'designated-veteran'
          ? (previous.agreedDesignatedVeteranPercentage ?? 30)
          : null,
    }));
  }, [
    extensionAvailability?.contractId,
    extensionAvailability?.suggestedRoute,
    setExtension,
  ]);

  // Free-agency rows for the year-by-year summary: the season the player hits
  // free agency, carrying the qualifying offer (RFA) and/or the cap hold — shown
  // inline in that season's row, the way a salary would be, just tagged.
  const freeAgencyYears = useMemo(() => {
    if (!player) return [];
    const rfa = playerRulesProfile?.restrictedFreeAgency;
    // freeAgencyYear lives on the full rules profile's contractSummary (present
    // at runtime; the modal's prop type is narrowed), with player.freeAgentYear
    // as a fallback.
    const faStartRaw =
      (
        playerRulesProfile as unknown as {
          contractSummary?: { freeAgencyYear?: number | null };
        } | null
      )?.contractSummary?.freeAgencyYear ?? player.freeAgentYear;
    const faStartYear = faStartRaw == null ? null : Number(faStartRaw);
    if (faStartYear == null || !Number.isFinite(faStartYear)) return [];
    const capHold = calculateCapHold(player as unknown as CapHoldPlayerInput);
    const qualifyingOffer =
      rfa?.qualifyingOfferAmount != null && rfa.qualifyingOfferAmount > 0
        ? rfa.qualifyingOfferAmount
        : null;
    const capHoldAmount =
      capHold?.active && capHold.amount > 0 ? capHold.amount : null;
    if (qualifyingOffer == null && capHoldAmount == null) return [];
    const endYear = faStartYear + 1;
    return [
      {
        year: endYear,
        season: `${faStartYear}-${String(endYear % 100).padStart(2, '0')}`,
        qualifyingOffer,
        capHold: capHoldAmount,
        isRFA: rfa?.isRFA ?? qualifyingOffer != null,
      },
    ];
  }, [player, playerRulesProfile]);

  // Determine if option actions are currently actionable (timing check)
  // ONLY applies when this is an option scenario, not for free agents or under contract
  const isOptionActionable =
    actionSet !== 'option' ||
    (optionDecisionAvailability
      ? optionDecisionAvailability.status === 'ready'
      : !normalizedTargetYear || normalizedTargetYear === CURRENT_YEAR + 1);

  // Get the timing error message for display - ONLY for option scenarios
  const optionTimingError =
    actionSet === 'option' && !isOptionActionable
      ? optionDecisionAvailability
        ? optionDecisionAvailability.reasons[0] ||
          'This governed option is not ready because required evidence is incomplete.'
        : normalizedTargetYear
          ? normalizedTargetYear < CURRENT_YEAR + 1
            ? 'This option has already been decided (past season)'
            : `Cannot act on this option yet. It can be decided during the ${normalizedTargetYear - 2}-${String((normalizedTargetYear - 1) % 100).padStart(2, '0')} offseason.`
          : 'The exact option Season is required.'
      : null;

  const resolvedSignAndTradeInitiation =
    useMemo<SignAndTradeInitiation | null>(() => {
      if (signAndTradeInitiation) {
        return signAndTradeInitiation;
      }

      if (onSignAndTrade && getSignAndTradePreflight) {
        return {
          onSignAndTrade,
          getSignAndTradePreflight,
        };
      }

      return null;
    }, [getSignAndTradePreflight, onSignAndTrade, signAndTradeInitiation]);
  const signAndTradeActionDisabledReason = !resolvedSignAndTradeInitiation
    ? 'Sign-and-trade requires an active world to commit.'
    : selectedAction === 'signAndTrade' && !governedSignAndTradeProposal
      ? 'Complete the exact governed sign-and-trade evidence before preflight.'
      : null;
  const resolvedDestinationTeamCode =
    selectedAction === 'signAndTrade' && destinationTeamId
      ? resolveTeamCode(String(destinationTeamId)) || String(destinationTeamId)
      : null;

  const { signAndTradePreflight, offerSheetPreflight } =
    useEditContractModalPreflight({
      isOpen,
      selectedAction,
      player,
      resolvedSignAndTradeInitiation,
      resolvedDestinationTeamCode,
      signAndTradeActionDisabledReason,
      signAndTradeDispatchPayload,
      resolvedOfferSheetInitiation,
      offerSheetDispatchPayload,
      isOfferSheet,
    });

  const isGovernedOptionDecisionAction =
    Boolean(optionDecisionAvailability) &&
    (selectedAction === 'accept' || selectedAction === 'decline');
  const isGovernedExtensionAction = selectedAction === 'extend';
  const isGovernedWaiverAction = ['waive', 'waiveStretch', 'buyout'].includes(
    selectedAction
  );
  const waiverLeagueReceiptCandidates = useMemo(
    () => easternInstantCandidates(waiverLeagueReceiptInput),
    [waiverLeagueReceiptInput]
  );
  const waiverLeagueReceiptAt = useMemo(() => {
    if (waiverLeagueReceiptCandidates.length === 1)
      return waiverLeagueReceiptCandidates[0] ?? null;
    if (!waiverLeagueReceiptOffset) return null;
    return (
      waiverLeagueReceiptCandidates.find((candidate) =>
        candidate.endsWith(waiverLeagueReceiptOffset)
      ) ?? null
    );
  }, [waiverLeagueReceiptCandidates, waiverLeagueReceiptOffset]);
  const handleWaiverLeagueReceiptInputChange = useCallback((value: string) => {
    setWaiverLeagueReceiptInput(value);
    setWaiverLeagueReceiptOffset('');
  }, []);
  const validationAuthority: ValidationAuthority =
    isGovernedOptionDecisionAction ||
    isGovernedExtensionAction ||
    isGovernedWaiverAction ||
    selectedAction === 'signAndTrade' ||
    (selectedAction === 'signNew' && isOfferSheet)
      ? 'authoritative-preflight'
      : 'advisory-modal';

  const {
    warnings: advisoryWarnings,
    errors: advisoryErrors,
    isValid: isAdvisoryValid,
    incomplete: advisoryIncomplete,
  } = useCapValidation({
    player,
    action:
      validationAuthority === 'advisory-modal' &&
      !isGovernedOptionDecisionAction
        ? selectedAction
        : null,
    contractData: contractDataForValidation,
    teamCapSheet,
    currentYear: isSigningAction ? ACTION_YEAR : CURRENT_YEAR,
    targetYear: normalizedTargetYear,
    rulesProfile: playerRulesProfile,
  });
  const validationState = useMemo(() => {
    if (!selectedAction) {
      return DEFAULT_VALIDATION_STATE;
    }

    if (isSigningAction && validationAsOfDate === null) {
      const reasons = [
        'World date needed. Exception eligibility cannot be validated until this Team Plan has a valid saved-world date.',
      ];
      return {
        ...DEFAULT_VALIDATION_STATE,
        isLegal: false,
        incomplete: true,
        reasons,
        severity: 'error' as const,
        errors: reasons.map((message) => ({
          severity: 'error' as const,
          message,
        })),
      };
    }

    if (isGovernedOptionDecisionAction && optionDecisionAvailability) {
      const ready = optionDecisionAvailability.status === 'ready';
      return {
        ...DEFAULT_VALIDATION_STATE,
        authority: 'authoritative-preflight' as const,
        isLegal: ready,
        incomplete: !ready,
        reasons: [...optionDecisionAvailability.reasons],
        severity: ready ? ('info' as const) : ('error' as const),
        errors: ready
          ? []
          : optionDecisionAvailability.reasons.map((message) => ({
              severity: 'error' as const,
              message,
            })),
      };
    }

    if (isGovernedExtensionAction) {
      if (!extensionAvailability) {
        const reasons = [
          'Required contract and league information is needed before an extension can be saved.',
        ];
        return {
          ...DEFAULT_VALIDATION_STATE,
          authority: 'authoritative-preflight' as const,
          isLegal: false,
          incomplete: true,
          reasons,
          severity: 'error' as const,
          errors: reasons.map((message) => ({
            severity: 'error' as const,
            message,
          })),
        };
      }
      const route =
        extension.route || extensionAvailability.suggestedRoute || null;
      const reasons = [...extensionAvailability.reasons];
      if (
        extensionAvailability.status === 'ready' &&
        !extensionAvailability.contractId
      ) {
        reasons.push('Required contract information is missing.');
      }
      if (
        extensionAvailability.status === 'ready' &&
        !isZonedDateTime(extension.signedAt ?? null)
      ) {
        reasons.push(
          'Enter the exact extension signature time with a UTC offset.'
        );
      }
      if (
        extensionAvailability.status === 'ready' &&
        (!route || !extensionAvailability.allowedRoutes.includes(route))
      ) {
        reasons.push('Select an authenticated extension route.');
      }
      if (
        extensionAvailability.status === 'ready' &&
        route === 'rookie-scale' &&
        extension.conditionalHigherMaxPercentage != null &&
        (extension.conditionalHigherMaxPercentage < 25 ||
          extension.conditionalHigherMaxPercentage > 30)
      ) {
        reasons.push(
          'Enter a conditional Higher Max percentage from 25% through 30%, or leave it blank.'
        );
      }
      if (
        extensionAvailability.status === 'ready' &&
        route === 'designated-veteran' &&
        (extension.agreedDesignatedVeteranPercentage == null ||
          extension.agreedDesignatedVeteranPercentage < 30 ||
          extension.agreedDesignatedVeteranPercentage > 35)
      ) {
        reasons.push(
          'Enter the agreed Designated Veteran percentage from 30% through 35%.'
        );
      }
      const ready =
        extensionAvailability.status === 'ready' && reasons.length === 0;
      return {
        ...DEFAULT_VALIDATION_STATE,
        authority: 'authoritative-preflight' as const,
        isLegal: ready,
        incomplete: !ready,
        reasons,
        severity: ready ? ('info' as const) : ('error' as const),
        errors: ready
          ? []
          : reasons.map((message) => ({
              severity: 'error' as const,
              message,
            })),
      };
    }

    if (isGovernedWaiverAction) {
      const reasons = [...(waiverAvailability?.reasons ?? [])];
      if (!waiverAvailability) {
        reasons.push(
          'Open a compatible saved Team Plan before recording this waiver.'
        );
      } else if (
        waiverAvailability.status === 'ready' &&
        !waiverAvailability.contractId
      ) {
        reasons.push('Required governed Contract information is missing.');
      }
      if (!waiverLeagueReceiptAt) {
        reasons.push('Enter the exact League receipt time in Eastern time.');
      }
      if (selectedAction === 'waiveStretch' && !writtenStretchElection) {
        reasons.push('Confirm the written Team Salary stretch election.');
      }
      if (selectedAction === 'buyout' && !signedBuyoutAgreement) {
        reasons.push(
          'Confirm the written buyout agreement and both signatures.'
        );
      }
      const ready =
        waiverAvailability?.status === 'ready' && reasons.length === 0;
      return {
        ...DEFAULT_VALIDATION_STATE,
        authority: 'authoritative-preflight' as const,
        isLegal: ready,
        incomplete: !ready,
        reasons,
        severity: ready ? ('info' as const) : ('error' as const),
        errors: ready
          ? []
          : reasons.map((message) => ({
              severity: 'error' as const,
              message,
            })),
      };
    }

    if (validationAuthority === 'authoritative-preflight') {
      return buildAuthoritativePreflightState({
        kind:
          selectedAction === 'signAndTrade' ? 'sign-and-trade' : 'offer-sheet',
        preflight:
          selectedAction === 'signAndTrade'
            ? signAndTradePreflight
            : offerSheetPreflight,
      });
    }

    return buildAdvisoryModalValidationState({
      isValid: isAdvisoryValid,
      errors: advisoryErrors,
      warnings: advisoryWarnings,
      isExtendEligible,
      selectedAction,
      incomplete: advisoryIncomplete,
    });
  }, [
    advisoryErrors,
    advisoryIncomplete,
    advisoryWarnings,
    isAdvisoryValid,
    isExtendEligible,
    isGovernedExtensionAction,
    isGovernedOptionDecisionAction,
    isGovernedWaiverAction,
    isSigningAction,
    offerSheetPreflight,
    extension,
    extensionAvailability,
    optionDecisionAvailability,
    signedBuyoutAgreement,
    selectedAction,
    signAndTradePreflight,
    validationAuthority,
    validationAsOfDate,
    waiverAvailability,
    waiverLeagueReceiptAt,
    writtenStretchElection,
  ]);
  const validationCopy = useMemo(
    () => buildValidationCopy(validationState.authority),
    [validationState.authority]
  );

  // Primary button is disabled if:
  // 1. No action selected
  // 2. Action is illegal AND override not confirmed
  // Environment flag to enable CBA override feature
  // In production, this should be false to prevent illegal state creation
  // Set VITE_ENABLE_CBA_OVERRIDE=true in .env for development/sandbox mode
  const canOverride = import.meta.env.VITE_ENABLE_CBA_OVERRIDE === 'true';

  const parsedBuyoutAmount = useMemo(() => {
    const trimmed = String(buyoutAmountInput || '').trim();
    if (!trimmed) return null;
    const amount = Number(trimmed);
    if (!Number.isFinite(amount) || !Number.isInteger(amount) || amount < 0)
      return null;
    return amount;
  }, [buyoutAmountInput]);

  const buyoutAmountIsValid =
    selectedAction !== 'buyout' ||
    (parsedBuyoutAmount != null &&
      parsedBuyoutAmount <= remainingGuaranteedForBuyout);
  const governedWaiverProposal = useMemo<GovernedWaiverProposal | null>(() => {
    if (!isGovernedWaiverAction) return null;
    const path =
      selectedAction === 'waiveStretch'
        ? 'waive-and-stretch'
        : selectedAction === 'buyout'
          ? 'buyout'
          : 'standard';
    return {
      proposalVersion: 1,
      contractId: waiverAvailability?.contractId || '',
      path,
      leagueReceivedAt: waiverLeagueReceiptAt || '',
      writtenStretchElection:
        path === 'waive-and-stretch' && writtenStretchElection,
      buyoutReduction: path === 'buyout' ? (parsedBuyoutAmount ?? 0) : 0,
      writtenBuyoutAgreement: path === 'buyout' && signedBuyoutAgreement,
      playerSignatureRecorded: path === 'buyout' && signedBuyoutAgreement,
      teamSignatureRecorded: path === 'buyout' && signedBuyoutAgreement,
    };
  }, [
    isGovernedWaiverAction,
    parsedBuyoutAmount,
    selectedAction,
    signedBuyoutAgreement,
    waiverAvailability?.contractId,
    waiverLeagueReceiptAt,
    writtenStretchElection,
  ]);
  const isOptionDecisionAction =
    selectedAction === 'accept' || selectedAction === 'decline';
  const governedNoticeRequirements =
    optionDecisionAvailability?.noticeRequirements ?? null;
  const governedOptionNotice = governedNoticeRequirements
    ? {
        ...optionNotice,
        recipient: governedNoticeRequirements.recipientId,
      }
    : optionNotice;
  const governedOptionNoticeIsComplete =
    !optionDecisionAvailability ||
    (optionDecisionAvailability.status === 'ready' &&
      Boolean(optionNotice.deliveredAt.trim()) &&
      Boolean(governedNoticeRequirements?.recipientId.trim()) &&
      (!governedNoticeRequirements?.leagueForwardingRequired ||
        (Boolean(optionNotice.leagueReceivedAt.trim()) &&
          Boolean(optionNotice.playersAssociationForwardedAt.trim()))));
  const signingBlockReason =
    signingGuardrails && 'signingBlockReason' in signingGuardrails
      ? signingGuardrails.signingBlockReason
      : null;
  const disableConfirm =
    !selectedAction ||
    (selectedAction === 'signAndTrade' && !resolvedDestinationTeamCode) ||
    Boolean(signingBlockReason) ||
    validationState.incomplete ||
    (!validationState.isLegal &&
      !validationState.incomplete &&
      (validationState.authority === 'authoritative-preflight' ||
        !canOverride ||
        !isOverrideConfirmed)) ||
    !buyoutAmountIsValid ||
    (isOptionDecisionAction && !governedOptionNoticeIsComplete) ||
    isSubmitting;

  // Plain-language "why is Confirm unavailable" line shown next to the button so
  // the disabled state is never a mystery. Presentational only — mirrors the
  // disableConfirm predicate above, it does not gate the action itself.
  const confirmDisabledReason = isSubmitting
    ? null
    : signingBlockReason
      ? signingBlockReason
      : !selectedAction
      ? 'Select an action to continue'
      : selectedAction === 'signAndTrade' && !resolvedDestinationTeamCode
        ? 'Choose a destination team'
        : !buyoutAmountIsValid
          ? 'Enter a valid buyout amount'
          : isOptionDecisionAction &&
              optionDecisionAvailability &&
              optionDecisionAvailability.status !== 'ready'
            ? optionDecisionAvailability.reasons[0] ||
              'This governed option is not ready because required evidence is incomplete.'
            : isGovernedExtensionAction && validationState.incomplete
              ? validationState.reasons[0] ||
                'This extension is unavailable because required contract or league information is incomplete.'
              : isGovernedWaiverAction && validationState.incomplete
                ? validationState.reasons[0] ||
                  'This waiver needs exact League and Contract information.'
                : validationState.incomplete
                  ? 'Finish the contract details to continue'
                  : isOptionDecisionAction && !governedOptionNoticeIsComplete
                    ? !governedNoticeRequirements?.recipientId.trim()
                      ? 'The governed notice recipient is missing.'
                      : 'Enter all required exact governed notice evidence to continue'
                    : !validationState.isLegal && !isOverrideConfirmed
                      ? 'Resolve the blocking issues above to continue'
                      : null;

  const showOverrideOption =
    canOverride &&
    selectedAction &&
    validationState.authority === 'advisory-modal' &&
    !validationState.isLegal &&
    !validationState.incomplete;

  useEffect(() => {
    if (
      selectedAction &&
      (validationState.warnings.length > 0 || validationState.errors.length > 0)
    ) {
      setShowValidationErrors(true);
    } else {
      setShowValidationErrors(false);
    }
  }, [selectedAction, validationState.errors, validationState.warnings]);

  // Reset override state when action changes or modal closes
  useEffect(() => {
    setShowAdvanced(false);
    setOverrideText('');
    setDestinationTeamId(null);
    setSignAndTradeProposalDraft(EMPTY_GOVERNED_SIGN_AND_TRADE_PROPOSAL);
    setSaveError('');
    setIsSubmitting(false);
    const remainsInWaiverWorkflow =
      isOpen && ['waive', 'waiveStretch', 'buyout'].includes(selectedAction);
    if (!remainsInWaiverWorkflow) {
      setWaiverLeagueReceiptInput('');
    }
    if (!isOpen || selectedAction !== 'buyout') {
      setBuyoutAmountInput('');
      setSignedBuyoutAgreement(false);
    }
    if (!isOpen || selectedAction !== 'waiveStretch') {
      setWrittenStretchElection(false);
    }
  }, [selectedAction, isOpen]);

  const confirmButtonLabel = useMemo(() => {
    if (isSubmitting) {
      return 'Saving...';
    }

    if (validationState.isLegal) {
      return 'Confirm Action';
    }

    if (validationState.incomplete && !isOverrideConfirmed) {
      return validationCopy.incompleteButtonLabel;
    }

    if (isOverrideConfirmed) {
      return '⚠️ Force Override';
    }

    return validationCopy.blockedButtonLabel;
  }, [isOverrideConfirmed, isSubmitting, validationCopy, validationState]);

  // Contract Summary Calculations
  const summary = useMemo(() => {
    const totalValue = contractYears.reduce((sum, y) => sum + y.salary, 0);
    const totalYears = contractYears.length;

    // Remaining = current season + future years
    const remainingYearsList = contractYears.filter(
      (y) => y.year >= CURRENT_YEAR
    );
    const remainingValue = remainingYearsList.reduce(
      (sum, y) => sum + y.salary,
      0
    );
    const remainingYears = remainingYearsList.length;

    // Extension calculations
    const extensionYearsList = contractYears.filter((y) => y.isExtension);
    const extensionValue = extensionYearsList.reduce(
      (sum, y) => sum + y.salary,
      0
    );
    const extensionYears = extensionYearsList.length;

    return {
      totalValue,
      totalYears,
      remainingValue,
      remainingYears,
      extensionValue,
      extensionYears,
    };
  }, [contractYears, CURRENT_YEAR]);

  const dispatchSelectedFreeAgencyAction = useCallback(
    async (
      overrideMetadata: OverrideMetadataLike | null
    ): Promise<ActionResultLike> => {
      if (!player) {
        return {
          success: false,
          message:
            'Player is required before this contract action can be saved.',
        };
      }

      if (isOfferSheet && selectedAction === 'signNew') {
        return resolvedOfferSheetInitiation?.onStoreOfferSheet?.(
          player,
          buildOfferSheetDispatchPayload({
            ...(overrideMetadata || {}),
          })
        );
      }

      switch (selectedAction) {
        case 'signNew':
          return onSignFreeAgent?.(
            player,
            buildSigningDispatchPayload({
              ...(overrideMetadata || {}),
            })
          );
        case 'resign':
          return onResign?.(
            player,
            buildSigningDispatchPayload({
              ...(overrideMetadata || {}),
            })
          );
        case 'signAndTrade':
          if (!resolvedDestinationTeamCode) {
            return {
              success: false,
              message: 'Destination team is required for sign-and-trade.',
            };
          }

          return resolvedSignAndTradeInitiation?.onSignAndTrade?.(
            player,
            overrideMetadata
              ? {
                  ...signAndTradeDispatchPayload,
                  ...overrideMetadata,
                }
              : signAndTradeDispatchPayload,
            resolvedDestinationTeamCode
          );
        default:
          return undefined;
      }
    },
    [
      buildOfferSheetDispatchPayload,
      buildSigningDispatchPayload,
      isOfferSheet,
      onResign,
      onSignFreeAgent,
      player,
      resolvedOfferSheetInitiation,
      resolvedSignAndTradeInitiation,
      resolvedDestinationTeamCode,
      selectedAction,
      signAndTradeDispatchPayload,
    ]
  );

  const handleConfirm = async () => {
    if (isSubmitting) return;
    setSaveError('');

    if (!player) {
      setSaveError(
        'Player is required before this contract action can be saved.'
      );
      return;
    }

    if (selectedAction === 'buyout' && !buyoutAmountIsValid) {
      setSaveError(
        `Enter a whole-dollar buyout amount between 0 and ${formatCurrencyFull(
          remainingGuaranteedForBuyout
        )}.`
      );
      return;
    }

    if (selectedAction === 'extend' && !extensionAvailability) {
      setSaveError(
        'Required contract and league information is needed before an extension can be saved.'
      );
      return;
    }

    if (isGovernedWaiverAction && !governedWaiverProposal) {
      setSaveError('Complete the exact governed waiver record before saving.');
      return;
    }

    setIsSubmitting(true);
    const timestamp = new Date().toISOString();
    const overrideUsed =
      validationState.authority === 'advisory-modal' &&
      !validationState.isLegal &&
      isOverrideConfirmed;
    if (overrideUsed && onAuditLog) {
      onAuditLog({
        actionType: selectedAction,
        timestamp,
        reasons: validationState.reasons,
        overrideUsed: true,
        playerId: player?.id || player?.player_id || player?.name,
        playerName: player?.name || player?.displayName,
      });
    }

    const overrideMetadata = overrideUsed
      ? {
          overrideUsed: true,
          overrideReasons: validationState.reasons,
          overrideTimestamp: timestamp,
        }
      : null;

    try {
      let actionResult: ActionResultLike;

      if (
        selectedAction === 'signNew' ||
        selectedAction === 'resign' ||
        selectedAction === 'signAndTrade'
      ) {
        actionResult = await dispatchSelectedFreeAgencyAction(overrideMetadata);
      } else {
        switch (selectedAction) {
          case 'accept':
            actionResult = await onOptionDecision?.(
              player,
              true,
              overrideMetadata,
              normalizedTargetYear,
              optionDecisionAvailability ? governedOptionNotice : null
            );
            break;
          case 'decline':
            actionResult = await onOptionDecision?.(
              player,
              false,
              overrideMetadata,
              normalizedTargetYear,
              optionDecisionAvailability ? governedOptionNotice : null
            );
            break;
          case 'renounce':
            actionResult = await onRenounce?.(player, overrideMetadata);
            break;
          case 'extend': {
            if (!extensionAvailability) {
              actionResult = {
                success: false,
                message:
                  'Required contract and league information is needed before an extension can be saved.',
              };
              break;
            }
            const route =
              extension.route ||
              extensionAvailability.suggestedRoute ||
              'veteran';
            if (!extensionAvailability.contractId) {
              actionResult = {
                success: false,
                message: 'Required contract information is missing.',
              };
              break;
            }
            const contract: GovernedExtensionProposal = {
              proposalVersion: 1,
              contractId: extensionAvailability.contractId,
              route,
              signedAt: extension.signedAt || '',
              conditionalHigherMaxPercentage:
                route === 'rookie-scale'
                  ? (extension.conditionalHigherMaxPercentage ?? null)
                  : null,
              agreedDesignatedVeteranPercentage:
                route === 'designated-veteran'
                  ? (extension.agreedDesignatedVeteranPercentage ?? null)
                  : null,
              salariesByYear: extension.salaries
                .slice(0, extension.years)
                .map((salary, index) => ({
                  season: toSeasonCode(extensionStartYear + index),
                  salaryExcludingIncentive: salary,
                  regularSalary: salary,
                  bonuses: [],
                  guaranteed: true,
                  option: null,
                })),
            };
            actionResult = await onExtend?.(player, contract);
            break;
          }
          case 'waive':
            actionResult = await onWaive?.(player, {
              stretch: false,
              buyout: false,
              waiverProposal: governedWaiverProposal!,
              ...(overrideMetadata || {}),
            });
            break;
          case 'waiveStretch':
            actionResult = await onWaive?.(player, {
              stretch: true,
              buyout: false,
              waiverProposal: governedWaiverProposal!,
              ...(overrideMetadata || {}),
            });
            break;
          case 'buyout':
            actionResult = await onWaive?.(player, {
              stretch: false,
              buyout: true,
              buyoutAmount: parsedBuyoutAmount ?? 0,
              waiverProposal: governedWaiverProposal!,
              ...(overrideMetadata || {}),
            });
            break;
          default:
            actionResult = {
              success: false,
              message: 'Select an action first.',
            };
            break;
        }
      }

      const normalizedResult = normalizeContractActionResult(actionResult);
      if (normalizedResult.success) {
        onClose();
        return;
      }

      setSaveError(
        normalizedResult.message ||
          'Action was not completed. Review details and try again.'
      );
    } catch (error) {
      const errorMessage =
        error instanceof Error
          ? error.message
          : 'Failed to save this action. Please try again.';
      setSaveError(
        errorMessage || 'Failed to save this action. Please try again.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!player) return null;

  return (
    <Dialog open={isOpen} onOpenChange={() => onClose()}>
      <DialogContent
        data-testid="edit-contract-modal"
        className="max-w-6xl w-[95vw] bg-[#0f0f0f] border-2 border-white/20 rounded-xl shadow-2xl shadow-black/50 p-0 overflow-hidden flex flex-col min-h-[500px] max-h-[85vh]"
      >
        {/* === TOP: Player identity banner (spans both columns) === */}
        <ContractCardHeader
          player={player}
          teamCode={teamCapSheet?.teamCode ?? null}
        />

        <div className="flex flex-1 min-h-0 flex-col lg:flex-row">
          <ContractSummaryPanel
            summary={summary}
            showFreeAgentStatus={
              !contractYears.length &&
              (actionSet === 'freeAgent' || actions.includes('signNew'))
            }
            contractYears={contractYears}
            currentYear={CURRENT_YEAR}
            freeAgencyYears={freeAgencyYears}
          />

          {/* === RIGHT PANEL: Actions === */}
          {/* Footer stays pinned below the scrollable action content so
              Cancel/Confirm never leave the viewport at short (720p) heights. */}
          <div className="w-full lg:w-[65%] bg-[#0f0f0f] flex min-h-0 flex-col">
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-8 pb-2">
              <h2 className="text-xl font-bold text-white mb-4">
                Available Actions
              </h2>

              <ContractActionContext
                title={actionContextTitle}
                stageLabel={actionContextStageLabel}
                playerName={playerDisplayName}
                seasonLabel={actionSeasonLabel}
              />

              <ContractActionSelector
                playerName={playerDisplayName}
                hasOption={hasOption}
                actionSet={actionSet}
                isExpiring={isExpiring}
                optionType={optionType}
                optionYear={optionYear}
                optionTimingError={optionTimingError}
                actions={actions}
                isExtendEligible={isExtendEligible}
                signAndTradeActionDisabledReason={
                  signAndTradeActionDisabledReason
                }
                isOptionActionable={isOptionActionable}
                selectedAction={selectedAction}
                onSelectAction={setSelectedAction}
                actionLabelsOverride={actionLabelsOverride}
                actionDescriptionsOverride={actionDescriptionsOverride}
                actionContextCopy={actionContextCopy}
                extensionEligibilityReason={
                  playerRulesProfile?.extensionEligibility?.reason
                }
              />

              {isOptionDecisionAction &&
                optionDecisionAvailability?.status === 'ready' && (
                  <GovernedOptionNoticeForm
                    availability={optionDecisionAvailability}
                    value={optionNotice}
                    onChange={setOptionNotice}
                  />
                )}

              <GovernedWaiverEvidenceForm
                selectedAction={selectedAction}
                availability={waiverAvailability}
                leagueReceiptInput={waiverLeagueReceiptInput}
                leagueReceiptAt={waiverLeagueReceiptAt}
                leagueReceiptCandidates={waiverLeagueReceiptCandidates}
                leagueReceiptOffset={waiverLeagueReceiptOffset}
                onLeagueReceiptInputChange={
                  handleWaiverLeagueReceiptInputChange
                }
                onLeagueReceiptOffsetChange={setWaiverLeagueReceiptOffset}
                writtenStretchElection={writtenStretchElection}
                onWrittenStretchElectionChange={setWrittenStretchElection}
                signedBuyoutAgreement={signedBuyoutAgreement}
                onSignedBuyoutAgreementChange={setSignedBuyoutAgreement}
              />

              <ContractDetailsForm
                selectedAction={selectedAction}
                isSigningAction={isSigningAction}
                extension={extension}
                setExtension={setExtension}
                salaryInputs={salaryInputs}
                setSalaryInputs={setSalaryInputs}
                selectedException={selectedException}
                setSelectedException={setSelectedException}
                isOfferSheet={isOfferSheet}
                setIsOfferSheet={setIsOfferSheet}
                offerSheetTiming={offerSheetTiming}
                setOfferSheetTiming={setOfferSheetTiming}
                destinationTeamId={destinationTeamId}
                setDestinationTeamId={setDestinationTeamId}
                buyoutAmountInput={buyoutAmountInput}
                setBuyoutAmountInput={setBuyoutAmountInput}
                extMax={extMax}
                extReason={extReason}
                isExtendEligible={isExtendEligible}
                extensionAvailability={extensionAvailability}
                availableSigningExceptions={availableSigningExceptions}
                signingGuardrails={signingGuardrails}
                remainingGuaranteedForBuyout={remainingGuaranteedForBuyout}
                parsedBuyoutAmount={parsedBuyoutAmount}
                buyoutAmountIsValid={buyoutAmountIsValid}
                CURRENT_YEAR={CURRENT_YEAR}
                extensionStartYear={extensionStartYear}
                resolvedShowOfferSheetToggle={resolvedShowOfferSheetToggle}
                playerRulesProfile={playerRulesProfile}
                clampFirstYearToGuardrails={clampFirstYearToGuardrails}
                buildSalarySeries={buildSalarySeries}
                toSalaryInputs={toSalaryInputs}
                onTermsChange={() => setSaveError('')}
                signAndTradeProposalDraft={signAndTradeProposalDraft}
                setSignAndTradeProposalDraft={setSignAndTradeProposalDraft}
              />

              {isSigningAction && validationAsOfDate === null ? (
                <div
                  data-testid="contract-modal-world-date-needs-input"
                  className="mt-4 rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-100"
                >
                  World date needed. Exception eligibility isn&apos;t available
                  until this Team Plan has a valid saved-world date.
                </div>
              ) : null}

              {/* === Validation Warnings === */}
              {selectedAction &&
                (validationState.warnings.length > 0 ||
                  validationState.errors.length > 0) && (
                  <div className="mt-4 space-y-3">
                    <div className="rounded border border-cyan-500/20 bg-cyan-500/10 px-3 py-2 text-[11px] text-cyan-100">
                      <div className="font-semibold uppercase tracking-[0.18em] text-cyan-200/80">
                        {validationCopy.disclosureTitle}
                      </div>
                      <p className="mt-1 text-cyan-50/85">
                        {validationCopy.disclosureMessage}
                      </p>
                    </div>
                    <ValidationWarnings
                      warnings={validationState.warnings}
                      errors={validationState.errors}
                      showErrors={showValidationErrors}
                    />
                  </div>
                )}

              {/* === Advanced Override Section === */}
              {showOverrideOption && (
                <div className="mt-4 border border-red-500/30 rounded-lg overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowAdvanced(!showAdvanced)}
                    className="w-full px-4 py-3 flex items-center justify-between bg-red-500/10 hover:bg-red-500/20 transition-colors"
                  >
                    <span className="text-sm font-medium text-red-300">
                      ⚠️ Advanced: Override Validation
                    </span>
                    <span className="text-red-400 text-sm">
                      {showAdvanced ? '▲' : '▼'}
                    </span>
                  </button>

                  {showAdvanced && (
                    <div className="p-4 bg-red-900/10 space-y-4">
                      <div className="text-xs text-red-300/80 space-y-2">
                        <p className="font-semibold text-red-300">
                          {validationCopy.overrideTitle}
                        </p>
                        <ul className="list-disc pl-4 space-y-1">
                          {validationState.reasons.map((reason, idx) => (
                            <li key={idx}>{reason}</li>
                          ))}
                        </ul>
                        <p className="pt-2 border-t border-red-500/20 mt-2">
                          {validationCopy.overrideFootnote}
                        </p>
                      </div>

                      <div className="space-y-2">
                        <label
                          htmlFor="override-confirm"
                          className="block text-xs font-medium text-red-300"
                        >
                          Type{' '}
                          <span className="font-mono bg-red-500/20 px-1 rounded">
                            OVERRIDE
                          </span>{' '}
                          to confirm:
                        </label>
                        <input
                          id="override-confirm"
                          type="text"
                          value={overrideText}
                          onChange={(e) => setOverrideText(e.target.value)}
                          placeholder="OVERRIDE"
                          className="w-full px-3 py-2 rounded bg-black/50 border border-red-500/30 text-sm text-white placeholder-red-500/40 focus:border-red-500 focus:outline-none"
                        />
                        {isOverrideConfirmed && (
                          <p className="text-xs text-green-400">
                            ✓ Override confirmed - you may now proceed
                          </p>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {saveError && (
                <div
                  role="alert"
                  className="mt-4 rounded border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-200"
                >
                  {saveError}
                </div>
              )}
            </div>

            {/* Footer Buttons */}
            <div className="flex shrink-0 items-center gap-3 px-8 py-4">
              {disableConfirm && confirmDisabledReason && (
                <span
                  data-testid="edit-contract-confirm-disabled-reason"
                  className="mr-auto text-xs text-amber-300/80"
                >
                  {confirmDisabledReason}
                </span>
              )}
              <button
                onClick={onClose}
                disabled={isSubmitting}
                className="ml-auto px-4 py-2 text-sm font-medium rounded bg-white/5 hover:bg-white/10 text-white transition-colors"
              >
                Cancel
              </button>
              <button
                data-testid="edit-contract-confirm-action-button"
                onClick={handleConfirm}
                disabled={disableConfirm}
                aria-disabled={disableConfirm}
                title={
                  disableConfirm
                    ? (confirmDisabledReason ?? undefined)
                    : undefined
                }
                className={`px-6 py-2 text-sm font-bold rounded shadow-lg transition-all ${
                  disableConfirm
                    ? 'cursor-not-allowed bg-white/[0.06] text-white/35 shadow-none ring-1 ring-inset ring-white/10'
                    : isOverrideConfirmed
                      ? 'bg-red-600 hover:bg-red-500 text-white shadow-red-900/20'
                      : 'bg-orange-600 hover:bg-orange-500 text-white shadow-orange-900/20'
                }`}
              >
                {confirmButtonLabel}
              </button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};

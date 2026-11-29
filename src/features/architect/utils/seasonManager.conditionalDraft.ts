import {
  nativeLifecycle,
  requireNativeSelectionTradeAdmission,
} from './draftReview/nativeTrading';
import { assertSavedWorldWrite } from '@/features/architect/workspace/workspaceRegistry';
import { prepareSwapDraft } from './draftReview/swapDraft';
import { preparePenaltyDraft } from './draftReview/penaltyDraft';
import { placementLine } from './draftReview/penaltyPlacement';
import { DraftPenaltyPlacementReceiptZ } from '@/schemas/draftPenaltyPlacement';
import { mutationSnapshotDigest } from './mutationPipeline.snapshotDigest';
import { DraftSwapReceiptZ } from '@/schemas/draftSwapReceipt';
import { DraftConditionalReceiptZ } from '@/schemas/draftConditionalReceipt';
/** Draft transition owned by Season Manager; no source writes or production authority. */
import { doc, runTransaction, serverTimestamp } from 'firebase/firestore';
import { db, isSyntheticDraftReviewEnvironment } from '@/firebaseConfig';
import {
  ARCHITECT_WORLD_EVENTS_SUBCOLLECTION,
  ARCHITECT_WORLD_TEAMS_SUBCOLLECTION,
  ARCHITECT_WORLD_ENTITLEMENTS_SUBCOLLECTION,
} from '@/constants/collections';
import { loadConditionalWorld } from './draftReview/conditionalWorld';
import {
  activeConditionalStage,
  conditionalProtectionLadder,
  resolveConditionalDraft,
} from './draftReview/conditionalProgram';
import {
  retainedSimulationEntitlement,
  assertSimulationInventory,
} from './draftReview/simulationInventory';
import { mutationSnapshotText } from './mutationPipeline.snapshotDigest';
import {
  assertPersistableOrThrow,
  PERSISTENCE_CONTRACTS,
} from './persistenceContracts';

export async function advanceConditionalDraftInWorld(
  worldId: string,
  request: {
    operationId: string;
    expectedRevision: number;
    draftYear: number;
    positions: Record<string, number>;
    elections?: Record<string, boolean>;
    expectedDraftStateDigest?: string;
  }
) {
  assertSavedWorldWrite(worldId, 'Running the draft');
  if (
    !isSyntheticDraftReviewEnvironment() ||
    !/^[A-Za-z0-9_-]{1,100}$/.test(request.operationId)
  )
    throw new Error('An exact protected draft operation is required.');
  const state = await loadConditionalWorld(worldId);
  const { metadata, programs, entitlements, teams } = state;
  if (
    programs.length &&
    (request.expectedDraftStateDigest !==
      mutationSnapshotDigest(state.snapshots) ||
      Object.keys(request.elections ?? {}).length > 0)
  )
    throw new Error(
      'Conditional draft inputs changed; reload the draft before resolving it.'
    );
  if (
    state.revision !== request.expectedRevision ||
    metadata.currentSeason !==
      `${request.draftYear - 1}-${String(request.draftYear % 100).padStart(2, '0')}`
  )
    throw new Error(
      'The draft operation is stale or belongs to another season.'
    );
  const calendar = metadata.draftSimulationCalendar;
  if (
    !Array.isArray(calendar) ||
    calendar.filter((c) => c.year === request.draftYear).length !== 1
  )
    throw new Error('The governed test draft date is missing or conflicting.');
  const draftDate = calendar.find((c) => c.year === request.draftYear)?.date;
  const lifecycle =
    metadata.draftNativeLifecycle === undefined
      ? null
      : nativeLifecycle(metadata.draftNativeLifecycle, request.draftYear);
  if (
    lifecycle &&
    (!state.swap ||
      state.swap.kind === 'ordered-swap-pool-v1' ||
      lifecycle.tradingWindow.firstFutureDraftStartsAt.slice(0, 10) !==
        draftDate ||
      (metadata.draftNativeTransfers?.length ?? 0))
  )
    throw new Error(
      'The pre-draft lifecycle must precede all selection transfers and match the draft calendar.'
    );
  if (lifecycle && state.swap) requireNativeSelectionTradeAdmission(state.swap);
  const date = lifecycle?.claimsEffectiveDate ?? draftDate;
  if (
    typeof date !== 'string' ||
    !new RegExp(`^${request.draftYear}-06-(0[1-9]|[12][0-9]|30)$`).test(date) ||
    date < metadata.asOfDate
  )
    throw new Error(
      'The draft date must advance this test world without changing seasons.'
    );
  if (
    state.swap &&
    state.swap.kind !== 'ordered-swap-pool-v1' &&
    request.expectedDraftStateDigest !== mutationSnapshotDigest(state.snapshots)
  )
    throw new Error('Native claim inputs changed; prepare the draft again.');
  const swap = state.swap
    ? prepareSwapDraft(
        state,
        request.positions,
        request.elections ?? {},
        request.draftYear
      )
    : null;
  const penalty = state.apron ? preparePenaltyDraft(state) : null;
  if (
    penalty &&
    (metadata.draftPenaltyReceipt !== undefined ||
      request.expectedDraftStateDigest !==
        mutationSnapshotDigest(state.snapshots) ||
      Object.keys(request.positions).length ||
      Object.keys(request.elections ?? {}).length)
  )
    throw new Error(
      'The draft is already finalized or its reviewed inputs changed. Reload the draft.'
    );
  const due = programs.filter(
    (p) => activeConditionalStage(p)?.year === request.draftYear
  );
  if (
    !swap &&
    !penalty &&
    (!due.length ||
      programs.some(
        (p) => (activeConditionalStage(p)?.year ?? Infinity) < request.draftYear
      ) ||
      mutationSnapshotText(Object.keys(request.positions).sort()) !==
        mutationSnapshotText(
          [...new Set(due.map((p) => p.originalTeam))].sort()
        ) ||
      new Set(Object.values(request.positions)).size !==
        Object.values(request.positions).length)
  )
    throw new Error(
      'Supply exactly the due draft positions without duplicates or skipped obligations.'
    );
  const updated = programs.map((p) =>
    due.includes(p)
      ? resolveConditionalDraft(p, request.positions[p.originalTeam])
      : p
  );
  const nextEntitlements = swap?.entitlements ?? structuredClone(entitlements);
  const lines: string[] =
    penalty?.positions.map(placementLine) ?? swap?.lines ?? [];
  const affected = penalty
    ? new Set(Object.keys(teams))
    : (swap?.affected ?? new Set<string>());
  for (const program of due) {
    const stage = activeConditionalStage(program)!;
    const beneficiary = String(entitlements[stage.entitlementId].holderTeam);
    const nextProgram = updated.find((p) => p.id === program.id)!;
    const next = activeConditionalStage(nextProgram);
    const outcome = nextProgram.results.at(-1)!;
    if (beneficiary === program.originalTeam)
      throw new Error('Trade the conditional obligation before resolving it.');
    affected.add(program.originalTeam);
    affected.add(beneficiary);
    nextEntitlements[stage.entitlementId] = {
      ...retainedSimulationEntitlement(
        state.catalogue,
        stage.entitlementId,
        state.sources[stage.entitlementId]
      ),
      holderTeam: next ? program.originalTeam : beneficiary,
    };
    if (next)
      nextEntitlements[next.entitlementId] = {
        ...nextEntitlements[next.entitlementId],
        holderTeam: beneficiary,
        protectionLadder: conditionalProtectionLadder(nextProgram),
      };
    lines.push(
      `${program.originalTeam}: ${stage.year} first-round pick ${outcome.outcome} at pick ${outcome.position}${next ? `; ${next.year} first owed to ${beneficiary}` : ` to ${beneficiary}`}`
    );
    lines.push(
      `${beneficiary}: ${outcome.outcome === 'deferred' ? `in ${next!.year} conditional first-round obligation` : `in ${stage.year} conveyed first-round pick`} from ${program.originalTeam}`
    );
  }
  const nextTeams = Object.fromEntries(
    Object.entries(teams).map(([team, data]) => [
      team,
      {
        ...data,
        entitlementIds: Object.entries(nextEntitlements)
          .filter(([, e]) => e.holderTeam === team)
          .map(([id]) => id),
      },
    ])
  );
  const penaltyReceipt = penalty
    ? DraftPenaltyPlacementReceiptZ.parse({
        scope: 'governed-simulation-only',
        worldId,
        operationId: request.operationId,
        catalogueSha256: metadata.draftSimulationCatalogue,
        ...penalty,
      })
    : null;
  const programMetadata = penaltyReceipt
    ? { draftPenaltyReceipt: penaltyReceipt }
    : swap
      ? { draftSwapProgram: swap.updated }
      : { draftConditionalPrograms: updated };
  assertSimulationInventory(
    state.catalogue,
    { ...metadata, asOfDate: date, ...programMetadata },
    nextTeams,
    nextEntitlements,
    state.sources
  );
  const movements = Object.entries(nextEntitlements).flatMap(([id, value]) => {
    if (value.holderTeam === entitlements[id].holderTeam) return [];
    const pick = state.catalogue.data.records.find(
      (r) => r.entitlementId === id
    )!.originalPick!;
    return [
      {
        entitlementId: id,
        originalTeam: pick.originalTeam,
        year: pick.draftYear,
        round: 1 as const,
        fromTeam: String(entitlements[id].holderTeam),
        toTeam: String(value.holderTeam),
      },
    ];
  });
  const eventId = `${penalty ? 'penaltyDraft' : swap ? 'swapDraft' : 'conditionalDraft'}__${request.draftYear}`;
  const eventRef = doc(
    state.root,
    ARCHITECT_WORLD_EVENTS_SUBCOLLECTION,
    eventId
  );
  const occurredAt = new Date().toISOString();
  // Every governed participant's trade receipt carries the complete program.
  // Its history needs the transition even when this outcome moves no asset for
  // that team. Custody writes below remain limited to actually affected holders.
  const historyTeams = [
    ...new Set([
      ...affected,
      ...(lifecycle?.originalSelections ?? []).flatMap((s) => [
        s.holderTeam,
        s.originalTeam,
      ]),
      ...(programs.length || swap ? (metadata.draftSimulationTeams ?? []) : []),
    ]),
  ];
  const event = {
    eventId,
    type: 'draftConveyance',
    mutationType: 'draftConveyance',
    operationId: request.operationId,
    worldId,
    seasonId: metadata.currentSeason,
    timestamp: occurredAt,
    occurredAt,
    teamsAffected: historyTeams,
    teamCodes: historyTeams,
    metadata: {
      type: 'draftConveyance',
      summary: penalty
        ? `${request.draftYear} final first-round positions saved after draft-pick penalties`
        : swap
          ? `${request.draftYear} swap pool resolved; selections allocated to every participant`
          : lines.filter((_, index) => index % 2 === 0).join(' · '),
      picksTraded: lines,
      ...(penaltyReceipt
        ? { penaltyDraftReceipt: penaltyReceipt }
        : swap
          ? {
              swapDraftReceipt: DraftSwapReceiptZ.parse({
                worldId,
                operationId: request.operationId,
                scope: 'governed-simulation-only',
                catalogueSha256: metadata.draftSimulationCatalogue,
                before: state.swap,
                after: swap.updated,
                movements: swap.movements,
                draftYear: request.draftYear,
                date,
                ...(lifecycle ? { nativeLifecycle: lifecycle } : {}),
              }),
            }
          : {
              conditionalDraftReceipt: DraftConditionalReceiptZ.parse({
                worldId,
                operationId: request.operationId,
                movements,
                scope: 'governed-simulation-only',
                catalogueSha256: metadata.draftSimulationCatalogue,
                before: programs,
                after: updated,
                positions: request.positions,
                draftYear: request.draftYear,
                date,
                ...(lifecycle ? { nativeLifecycle: lifecycle } : {}),
              }),
            }),
    },
  };
  assertPersistableOrThrow({
    obj: event,
    contract: PERSISTENCE_CONTRACTS.EVENT,
    label: 'EVENT',
  });
  await runTransaction(db, async (transaction) => {
    const entries = Object.entries(state.snapshots);
    const current = await Promise.all(
      entries.map(([path]) => transaction.get(doc(db, path)))
    );
    const existing = await transaction.get(eventRef);
    if (existing.exists()) throw new Error('This draft was already applied.');
    if (
      current.some(
        (s, i) =>
          !s.exists() || mutationSnapshotText(s.data()) !== entries[i][1]
      )
    )
      throw new Error(
        'Stale/concurrent draft transaction. Prepare the current world again.'
      );
    for (const team of affected)
      transaction.update(
        doc(state.root, ARCHITECT_WORLD_TEAMS_SUBCOLLECTION, team),
        { entitlementIds: nextTeams[team].entitlementIds }
      );
    for (const [id, entitlement] of Object.entries(nextEntitlements))
      if (
        mutationSnapshotText(entitlement) !==
        mutationSnapshotText(entitlements[id])
      )
        transaction.set(
          doc(state.root, ARCHITECT_WORLD_ENTITLEMENTS_SUBCOLLECTION, id),
          entitlement
        );
    transaction.set(eventRef, event);
    transaction.update(state.root, {
      ...programMetadata,
      draftInventoryRevision: state.revision + 1,
      actionCount: Number(metadata.actionCount ?? 0) + 1,
      asOfDate: date,
      lastModifiedAt: serverTimestamp(),
      lastModifiedTeams: [...affected],
    });
  });
  return {
    eventId,
    programs: updated,
    swap: swap?.updated,
    penalty: penaltyReceipt,
  };
}

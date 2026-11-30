/** Read-only bridge from immutable governed Contract baselines to waiver actions. */

import type { ContractEventLedgerPayload } from '@/schemas/contractEventLedger';
import {
  createContractEventLedger,
  walkChain,
} from '@/features/architect/utils/contractHistory';
import { listWorldContractBaselines } from '@/features/architect/utils/contractSource/worldContractBaseline';
import { resolveContractBaselineWorldCompatibility } from '@/features/architect/utils/contractSource/contractSourceRelease';
import { getWorldMetadata } from '@/features/architect/utils/worldManager.core';
import {
  resolveGovernedOptionLedgerAuthority,
  type GovernedOptionLedgerAuthority,
} from '@/features/architect/utils/optionDecisions';
import {
  inspectGovernedWaiver,
  type GovernedWaiverAvailability,
} from './governedWaiver';
import type { GovernedWaiverLifecycle } from '@/schemas/governedWaiver';

export interface WorldGovernedWaiverEntry {
  readonly playerId: string;
  readonly contractId: string;
  readonly authority: GovernedOptionLedgerAuthority;
  readonly availability: GovernedWaiverAvailability;
}

function latestState(ledgerInput: ContractEventLedgerPayload) {
  const ledger = createContractEventLedger(ledgerInput);
  const chain = walkChain(
    ledger.events.filter((event) => event.recordStatus === 'current')
  );
  return chain?.at(-1)?.resultingState ?? null;
}

/**
 * A waiver ends the player's Contract, and with it any later Contract he has
 * already signed (a signed extension that has not started yet). Those later
 * seasons' protected compensation is not counted by the waiver, so it would
 * silently leave the books. Until it is, a waiver of a player with another
 * current Contract stops before anything is written.
 */
type ContractSpan = { contractId: string; first: string; last: string };

/** Each player's current Contracts and their season spans, read once per load. */
function contractSpansByPlayer(
  ledgers: readonly ContractEventLedgerPayload[]
): Map<string, ContractSpan[]> {
  const byPlayer = new Map<string, ContractSpan[]>();
  for (const ledger of ledgers) {
    let state;
    try {
      state = latestState(ledger);
    } catch {
      continue;
    }
    if (!state) continue;
    const seasons = state.terms.salaries.map((row) => row.season).sort();
    const first = seasons[0];
    const last = seasons.at(-1);
    if (!first || !last) continue;
    const spans = byPlayer.get(state.playerId) ?? [];
    spans.push({ contractId: state.contractId, first, last });
    byPlayer.set(state.playerId, spans);
  }
  return byPlayer;
}

function laterSignedContractReason(
  spansByPlayer: ReadonlyMap<string, readonly ContractSpan[]>,
  playerId: string,
  contractId: string
): string | null {
  const spans = spansByPlayer.get(playerId) ?? [];
  const waived = spans.find((span) => span.contractId === contractId);
  if (!waived) return null;
  return spans.some(
    (span) => span.contractId !== contractId && span.first > waived.last
  )
    ? 'This player also has a signed later Contract (an extension). A waiver would end it too, and its protected salary is not counted yet, so this waiver is not available.'
    : null;
}

function waiverLedgers(
  ledgers: readonly ContractEventLedgerPayload[],
  overlays: readonly ContractEventLedgerPayload[] | null | undefined
) {
  const overlayIds = new Set((overlays ?? []).map((ledger) => ledger.ledgerId));
  return [
    ...ledgers.filter((ledger) => !overlayIds.has(ledger.ledgerId)),
    ...(overlays ?? []),
  ];
}

async function baselineContext(worldId: string) {
  const [documents, metadata] = await Promise.all([
    listWorldContractBaselines(worldId),
    getWorldMetadata(worldId),
  ]);
  const compatibility = resolveContractBaselineWorldCompatibility(metadata);
  if (!compatibility.compatible) throw new Error(compatibility.message);
  return {
    ledgers: documents.flatMap((document) => document.ledgers),
    baselineSalaryCapYear: compatibility.metadata.contractBaselineSalaryCapYear,
  };
}

export async function loadWorldGovernedWaiverEntries({
  worldId,
  teamId,
  overlays = [],
  existingLifecycles = [],
  worldAsOfDate,
}: {
  worldId: string;
  teamId: string;
  overlays?: readonly ContractEventLedgerPayload[] | null;
  existingLifecycles?: readonly GovernedWaiverLifecycle[] | null;
  worldAsOfDate: string;
}): Promise<readonly WorldGovernedWaiverEntry[]> {
  const context = await baselineContext(worldId);
  const overlayByLedgerId = new Map(
    (overlays ?? []).map((ledger) => [ledger.ledgerId, ledger] as const)
  );
  const entries: WorldGovernedWaiverEntry[] = [];
  const spansByPlayer = contractSpansByPlayer(
    waiverLedgers(context.ledgers, overlays)
  );
  for (const baselineLedger of context.ledgers) {
    let authority: GovernedOptionLedgerAuthority;
    let overlayError: string | null = null;
    try {
      authority = resolveGovernedOptionLedgerAuthority({
        baselineLedger,
        overlayLedger: overlayByLedgerId.get(baselineLedger.ledgerId),
        baselineSalaryCapYear: context.baselineSalaryCapYear,
      });
    } catch (error) {
      overlayError =
        error instanceof Error
          ? error.message
          : 'The saved Contract history cannot be read.';
      try {
        authority = resolveGovernedOptionLedgerAuthority({
          baselineLedger,
          baselineSalaryCapYear: context.baselineSalaryCapYear,
        });
      } catch {
        continue;
      }
    }
    const state = latestState(authority.currentLedger);
    if (!state || state.teamId !== teamId) continue;
    const laterContract = laterSignedContractReason(
      spansByPlayer,
      state.playerId,
      state.contractId
    );
    entries.push(
      Object.freeze({
        playerId: state.playerId,
        contractId: state.contractId,
        authority,
        availability: laterContract
          ? Object.freeze({
              status: 'needs-input' as const,
              playerId: state.playerId,
              contractId: state.contractId,
              reasons: Object.freeze([laterContract]),
            })
          : overlayError
            ? Object.freeze({
                status: 'incompatible' as const,
                playerId: state.playerId,
                contractId: state.contractId,
                reasons: Object.freeze([
                  `Saved Contract history is incompatible: ${overlayError}`,
                ]),
              })
            : inspectGovernedWaiver({
                authority,
                existingLifecycles,
                worldId,
                teamId,
                playerId: state.playerId,
                contractId: state.contractId,
                worldAsOfDate,
                resolvedState: state,
              }),
      })
    );
  }
  return Object.freeze(entries);
}

export async function loadWorldGovernedWaiverAuthority({
  worldId,
  contractId,
  overlays = [],
}: {
  worldId: string;
  contractId: string;
  overlays?: readonly ContractEventLedgerPayload[] | null;
}): Promise<GovernedOptionLedgerAuthority> {
  const context = await baselineContext(worldId);
  const baselineLedger = context.ledgers.find((ledger) =>
    ledger.events.some((event) => event.contractId === contractId)
  );
  if (!baselineLedger) {
    throw new Error(
      `Required Contract ${contractId} is missing from this Team Plan.`
    );
  }
  const overlay = (overlays ?? []).find(
    (ledger) => ledger.ledgerId === baselineLedger.ledgerId
  );
  const state = latestState(overlay ?? baselineLedger);
  const laterContract = state
    ? laterSignedContractReason(
        contractSpansByPlayer(waiverLedgers(context.ledgers, overlays)),
        state.playerId,
        state.contractId
      )
    : null;
  if (laterContract) throw new Error(laterContract);
  return resolveGovernedOptionLedgerAuthority({
    baselineLedger,
    overlayLedger: overlay,
    baselineSalaryCapYear: context.baselineSalaryCapYear,
  });
}

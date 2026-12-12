/**
 * Records a paid trade bonus on the traded Contract (CBA2-A04.15).
 *
 * The validated trade bonus allocations (tradeBonusAllocation.ts) become
 * Salary in each allocated Salary Cap Year. This appends one immutable
 * `amendment` event to the Contract's governed history: each allocated row's
 * `tradeBonus` grows by its allocation and its cap hit by the same amount.
 * Fails closed when the history no longer matches the version the trade check
 * used.
 */

import type { ContractEventLedgerPayload } from '@/schemas/contractEventLedger';
import type {
  ContractSalaryTerm,
  GovernedContractState,
} from '@/schemas/governedContractState';
import type { GovernedTradeSalaryBasis } from '@/schemas/governedTradeSalaryBasis';
import { waiveTradeBonus } from './tradeBonusWaiver';
import {
  appendContractEvents,
  createContractEventLedger,
  encodeContractFieldEvidence,
  projectContractStateAsOf,
  toContractEventLedgerPayload,
} from '@/features/architect/utils/contractHistory';
import { deterministicStateDigest } from '@/features/architect/utils/contractSource/deterministicDigest';
import { toSeasonCode } from '@/features/architect/utils/seasonFormat';

/** The roster field the trade state loader puts the current Contract history on. */
export const GOVERNED_TRADE_BONUS_LEDGER_FIELD = 'governedTradeBonusLedger';
/**
 * The roster field for the history of a signed Extension still to start that
 * the trade bonus also covers (CBA2-A04.25).
 */
export const GOVERNED_TRADE_BONUS_EXTENSION_LEDGER_FIELD =
  'governedTradeBonusExtensionLedger';

export const TRADE_BONUS_AMENDMENT_LEAVES = Object.freeze([
  'CBA2-A04.3',
  'CBA2-A04.15',
  'CBA2-A04.22',
  'CBA2-A04.23',
]);

export type TradeBonusAmendment =
  | {
      ok: true;
      ledger: ContractEventLedgerPayload;
      allocations: ReadonlyArray<{ season: string; amount: number }>;
    }
  | { ok: false; error: string };

/** Adds each allocation to its row's trade bonus and cap hit. */
export function applyTradeBonusToRows<
  TRow extends {
    season?: string | null;
    salary?: number | null;
    capHit?: number | null;
    tradeBonus?: number | null;
    incentives?: { likely?: number | null } | null;
  },
>(
  rows: readonly TRow[],
  allocations: ReadonlyArray<{ season: string; amount: number }>
): TRow[] | null {
  const next = rows.map((row) => ({ ...row }));
  for (const { season, amount } of allocations) {
    if (amount <= 0) continue;
    const matches = next.filter((row) => row.season === season);
    if (matches.length !== 1) return null;
    const row = matches[0];
    const salary = row.salary;
    if (typeof salary !== 'number' || !Number.isSafeInteger(salary)) {
      return null;
    }
    const likely = row.incentives?.likely ?? 0;
    const capHit =
      typeof row.capHit === 'number' ? row.capHit : salary + likely;
    row.tradeBonus = (row.tradeBonus ?? 0) + amount;
    row.capHit = capHit + amount;
  }
  return next;
}

export function buildTradeBonusAmendment({
  ledger,
  basis,
  transactionId,
  executedAt,
  recordedAt,
}: {
  ledger: unknown;
  basis: GovernedTradeSalaryBasis;
  transactionId: string;
  /** Zoned instant of the trade, e.g. `2026-12-15T23:59:59Z`. */
  executedAt: string;
  /** Zoned instant the trade was saved; never before `executedAt`. */
  recordedAt: string;
}): TradeBonusAmendment {
  const tradeBonus = basis.tradeBonus;
  const contractId = basis.contractId;
  if (!tradeBonus || !contractId || !basis.proof) {
    return {
      ok: false,
      error: 'The trade bonus has no governed Contract to record it on.',
    };
  }
  const allocations = tradeBonus.allocations.filter(
    (entry) => entry.amount > 0
  );
  let current;
  try {
    current = createContractEventLedger(
      ledger as Parameters<typeof createContractEventLedger>[0]
    );
  } catch {
    return {
      ok: false,
      error: `The Contract history for ${basis.playerId} cannot be read.`,
    };
  }
  if (
    current.ledgerId !== basis.proof.ledgerId ||
    current.ledgerVersion !== basis.proof.ledgerVersion
  ) {
    return {
      ok: false,
      error: `The Contract history for ${basis.playerId} changed since the trade check. Reload and try again.`,
    };
  }
  const projection = projectContractStateAsOf({
    ledger: current,
    worldId: basis.worldId,
    contractId,
    asOfDate: executedAt,
    salaryCapYear: basis.salaryCapYear,
  });
  if (
    projection.state !== 'projected' ||
    !projection.contractState ||
    !projection.effectiveEvent ||
    projection.contractState.contractVersion !== basis.proof.contractVersion ||
    projection.contractState.stateDigest !== basis.proof.stateDigest
  ) {
    return {
      ok: false,
      error: `The Contract for ${basis.playerId} changed since the trade check. Reload and try again.`,
    };
  }
  const previous = projection.contractState;
  const salaries = applyTradeBonusToRows<ContractSalaryTerm>(
    previous.terms.salaries,
    allocations
  );
  if (!salaries) {
    return {
      ok: false,
      error: `A trade bonus season is missing or ambiguous on ${basis.playerId}'s Contract.`,
    };
  }
  const nextVersion = previous.contractVersion + 1;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { stateDigest: _previousDigest, ...withoutDigest } = previous;
  const stateWithoutDigest: Omit<GovernedContractState, 'stateDigest'> = {
    ...withoutDigest,
    contractVersion: nextVersion,
    terms: { ...previous.terms, salaries },
    evidence: [
      ...previous.evidence,
      encodeContractFieldEvidence({
        fieldPath: 'terms.salaries.tradeBonus',
        status: 'known',
        sourcePath: `trade:${transactionId}`,
        // CBA2-A04.5: a reduced bonus names the amount the player gave up.
        transformationId:
          tradeBonus.waivedAmount === undefined
            ? 'governed-trade-bonus-v1'
            : `governed-trade-bonus-waiver-v1:${tradeBonus.waivedAmount}`,
        limitationIds: [],
      }),
    ],
  };
  const resultingState: GovernedContractState = Object.freeze({
    ...stateWithoutDigest,
    stateDigest: deterministicStateDigest(stateWithoutDigest),
  });
  let nextLedger;
  try {
    nextLedger = appendContractEvents(current, [
      {
        eventId: `${contractId}:amendment:trade-bonus:v${nextVersion}`,
        eventVersion: 1,
        eventKind: 'amendment',
        worldId: basis.worldId,
        contractId,
        playerId: previous.playerId,
        teamId: previous.teamId,
        executedAt,
        effectiveAt: executedAt,
        recordedAt:
          Date.parse(recordedAt) < Date.parse(executedAt)
            ? executedAt
            : recordedAt,
        predecessorContractVersion: previous.contractVersion,
        resultingContractVersion: nextVersion,
        predecessorEventId: projection.effectiveEvent.eventId,
        sourceTransactionId: transactionId,
        authoringIdentity: null,
        recordStatus: 'current',
        supersedesEventVersion: null,
        canonLeafIds: [
          ...TRADE_BONUS_AMENDMENT_LEAVES,
          ...(tradeBonus.waivedAmount === undefined ? [] : ['CBA2-A04.5']),
        ],
        resultingState,
      },
    ]);
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof Error
          ? error.message
          : 'The trade bonus could not be added to the Contract history.',
    };
  }
  const payload = toContractEventLedgerPayload(nextLedger);
  const replay = projectContractStateAsOf({
    ledger: payload,
    worldId: basis.worldId,
    contractId,
    asOfDate: executedAt,
    salaryCapYear: basis.salaryCapYear,
  });
  if (
    replay.state !== 'projected' ||
    replay.contractState?.stateDigest !== resultingState.stateDigest
  ) {
    return {
      ok: false,
      error:
        'The recorded trade bonus did not replay to the expected Contract.',
    };
  }
  return { ok: true, ledger: payload, allocations };
}

/**
 * The trade-bonus amendments for one traded player: the current Contract's
 * history, and, when the bonus also covers a signed Extension still to start
 * (CBA2-A04.25), the Extension's history for its Seasons. A history with no
 * positive allocation is left unchanged.
 */
export function buildTradeBonusAmendments({
  player,
  basis,
  transactionId,
  executedAt,
  recordedAt,
}: {
  player: Record<string, unknown>;
  basis: GovernedTradeSalaryBasis;
  transactionId: string;
  executedAt: string;
  recordedAt: string;
}):
  | {
      ok: true;
      ledgers: ContractEventLedgerPayload[];
      allocations: Array<{ season: string; amount: number }>;
    }
  | { ok: false; error: string } {
  const tradeBonus = basis.tradeBonus;
  if (!tradeBonus) {
    return { ok: false, error: 'The trade bonus is missing.' };
  }
  const extension = tradeBonus.extension;
  const paid = tradeBonus.allocations.filter((entry) => entry.amount > 0);
  const onExtension = (season: string) =>
    extension !== undefined && season >= extension.firstSeason;
  const own = paid.filter((entry) => !onExtension(entry.season));
  const extended = paid.filter((entry) => onExtension(entry.season));
  const ledgers: ContractEventLedgerPayload[] = [];
  const allocations: Array<{ season: string; amount: number }> = [];
  if (own.length) {
    const amendment = buildTradeBonusAmendment({
      ledger: player[GOVERNED_TRADE_BONUS_LEDGER_FIELD],
      basis: { ...basis, tradeBonus: { ...tradeBonus, allocations: own } },
      transactionId,
      executedAt,
      recordedAt,
    });
    if (!amendment.ok) return amendment;
    ledgers.push(amendment.ledger);
    allocations.push(...amendment.allocations);
  }
  if (extended.length) {
    if (!extension || !basis.proof) {
      return {
        ok: false,
        error:
          'The Extension the trade bonus covers has no governed Contract to record it on.',
      };
    }
    const amendment = buildTradeBonusAmendment({
      ledger: player[GOVERNED_TRADE_BONUS_EXTENSION_LEDGER_FIELD],
      basis: {
        ...basis,
        contractId: extension.contractId,
        proof: {
          ...basis.proof,
          ledgerId: extension.ledgerId,
          ledgerVersion: extension.ledgerVersion,
          contractVersion: extension.contractVersion,
          stateDigest: extension.stateDigest,
        },
        tradeBonus: { ...tradeBonus, allocations: extended },
      },
      transactionId,
      executedAt,
      recordedAt,
    });
    if (!amendment.ok) return amendment;
    ledgers.push(amendment.ledger);
    allocations.push(...amendment.allocations);
  }
  return { ok: true, ledgers, allocations };
}

type TeamUpdateWithHistory = {
  teamCode: string | null;
  team:
    | {
        contractEventLedgers?: ContractEventLedgerPayload[] | null;
        players?: unknown[] | null;
      }
    | null
    | undefined;
};

const rowSeason = (row: Record<string, unknown>): string | null =>
  typeof row.season === 'string' && row.season.trim()
    ? row.season.trim()
    : typeof row.year === 'number'
      ? toSeasonCode(row.year)
      : null;

const playerIdOf = (player: Record<string, unknown>): string | null => {
  const id = player.player_id ?? player.playerId ?? player.id;
  return id == null ? null : String(id);
};

/**
 * Records every payable trade bonus of the traded players on their Contract
 * history and on the receiving team's copy of the Contract. Runs after the
 * histories moved with the players. Returns an error, or null after updating
 * `teamUpdates` in place.
 */
export function recordTradeBonuses({
  sentPlayerIds,
  currentTeams,
  teamUpdates,
  transactionId,
  recordedAt,
  waivedAmounts = new Map(),
}: {
  sentPlayerIds: ReadonlySet<string>;
  /** CBA2-A04.5 waived amount for a traded player, by player id. */
  waivedAmounts?: ReadonlyMap<string, number>;
  currentTeams: ReadonlyArray<{ team?: unknown }>;
  teamUpdates: readonly TeamUpdateWithHistory[];
  transactionId: string;
  recordedAt: string;
}): string | null {
  for (const entry of currentTeams) {
    const players = (entry.team as { players?: unknown } | undefined)?.players;
    if (!Array.isArray(players)) continue;
    for (const player of players as Record<string, unknown>[]) {
      const playerId = playerIdOf(player);
      if (!playerId || !sentPlayerIds.has(playerId)) continue;
      const loaded = player.governedTradeSalaryBasis as
        | GovernedTradeSalaryBasis
        | undefined;
      const waived = waivedAmounts.get(playerId);
      let basis = loaded;
      if (waived !== undefined) {
        const result = waiveTradeBonus(loaded, waived);
        if (!result.ok) {
          return `${String(player.name ?? player.displayName ?? playerId)}'s trade-bonus waiver: ${result.error}`;
        }
        basis = result.basis;
      }
      const payable = (basis?.tradeBonus?.allocations ?? []).reduce(
        (sum, allocation) => sum + Math.max(0, allocation.amount),
        0
      );
      if (!basis || payable <= 0) continue;
      const name = String(player.name ?? player.displayName ?? playerId);
      if (basis.status !== 'ready') {
        return `${name}'s trade bonus cannot be saved because the trade Salary is not settled.`;
      }
      const amendments = buildTradeBonusAmendments({
        player,
        basis,
        transactionId,
        executedAt: `${basis.asOfDate}T23:59:59Z`,
        recordedAt,
      });
      if (!amendments.ok) return `${name}'s trade bonus: ${amendments.error}`;
      const destinations = teamUpdates.filter((update) =>
        (update.team?.players ?? []).some(
          (candidate) =>
            candidate !== null &&
            typeof candidate === 'object' &&
            playerIdOf(candidate as Record<string, unknown>) === playerId
        )
      );
      const destination = destinations.find(
        (update) =>
          update.teamCode?.toUpperCase() !== basis.teamId.toUpperCase()
      );
      if (destinations.length !== 1 || !destination?.team) {
        return `${name}'s trade bonus: the receiving team could not be found.`;
      }
      // The amended histories belong to the receiving team only.
      const amendedIds = new Set(
        amendments.ledgers.map((ledger) => ledger.ledgerId)
      );
      for (const update of teamUpdates) {
        if (!update.team || update === destination) continue;
        update.team.contractEventLedgers = (
          update.team.contractEventLedgers ?? []
        ).filter((ledger) => !amendedIds.has(ledger.ledgerId));
      }
      destination.team.contractEventLedgers = [
        ...(destination.team.contractEventLedgers ?? []).filter(
          (ledger) => !amendedIds.has(ledger.ledgerId)
        ),
        ...amendments.ledgers,
      ];
      const receiving = (destination.team.players ?? []).find(
        (candidate) =>
          candidate !== null &&
          typeof candidate === 'object' &&
          playerIdOf(candidate as Record<string, unknown>) === playerId
      ) as Record<string, unknown>;
      const error = applyTradeBonusToPlayerContract(
        receiving,
        amendments.allocations
      );
      if (error) return `${name}'s trade bonus: ${error}`;
    }
  }
  return null;
}

/** Updates the receiving team's copy of the Contract rows in place. */
function applyTradeBonusToPlayerContract(
  player: Record<string, unknown>,
  allocations: ReadonlyArray<{ season: string; amount: number }>
): string | null {
  const contracts = [player.contract, player.futureContract].filter(
    (value): value is Record<string, unknown> =>
      value !== null && typeof value === 'object' && !Array.isArray(value)
  );
  const rows = contracts.flatMap((contract) =>
    Array.isArray(contract.salariesByYear)
      ? (contract.salariesByYear as unknown[]).filter(
          (row): row is Record<string, unknown> =>
            row !== null && typeof row === 'object' && !Array.isArray(row)
        )
      : []
  );
  const futureRows = new Set(
    rows.filter((row) =>
      (
        (player.futureContract as { salariesByYear?: unknown } | undefined)
          ?.salariesByYear as unknown[] | undefined
      )?.includes(row)
    )
  );
  for (const { season, amount } of allocations) {
    if (amount <= 0) continue;
    let matches = rows.filter(
      (row) => rowSeason(row) === season && row.voidedByExtension !== true
    );
    // A Season the signed Extension also covers belongs to the Extension.
    if (matches.length > 1) {
      matches = matches.filter((row) => futureRows.has(row));
    }
    if (matches.length !== 1) {
      return `the team's Contract copy has no single ${season} row.`;
    }
    const row = matches[0];
    const salary = row.salary;
    const incentives = row.incentives as { likely?: unknown } | undefined;
    const likely =
      typeof incentives?.likely === 'number' ? incentives.likely : 0;
    if (typeof salary !== 'number' || !Number.isSafeInteger(salary)) {
      return `the team's Contract copy has no exact ${season} Salary.`;
    }
    const capHit =
      typeof row.capHit === 'number' ? row.capHit : salary + likely;
    const prior = typeof row.tradeBonus === 'number' ? row.tradeBonus : 0;
    row.tradeBonus = prior + amount;
    row.capHit = capHit + amount;
  }
  return null;
}

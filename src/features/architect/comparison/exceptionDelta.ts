import { tradeExceptionAtCreation } from '@/features/architect/utils/exceptionHistory/creationBalance';
import type { TradeException } from '@/schemas/architect';
import type { Stage3ExceptionDelta } from './types';

type SavedMove = { operationId?: string | null; occurredAt: string | null };

const money = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** Join the saved team ledger to the same world's committed moves. */
export function deriveExceptionDelta({
  worldId,
  teamCode,
  season,
  moves,
  history,
  balances,
}: {
  worldId: string;
  teamCode: string;
  season: string | null;
  moves: SavedMove[];
  history?: readonly unknown[] | null;
  balances?: readonly TradeException[] | null;
}): Stage3ExceptionDelta {
  const savedMoves = new Map(moves.map(({ operationId, occurredAt }) => [operationId, occurredAt]));
  const entries: Extract<Stage3ExceptionDelta, { status: 'available' }>['entries'] = [];
  const seen = new Set<string>();
  // Undefined leaves legacy usage to the recorded draw. A conflict stays
  // unavailable even if a later row happens to agree with the current total.
  const verified = new Set<string>();
  const latestRemaining = new Map<string, number | null>();
  for (const value of history ?? []) {
    if (!value || typeof value !== 'object') continue;
    const entry = value as Record<string, unknown>;
    const kind =
      entry.type === 'TPE_CREATED' ? 'created' :
        entry.type === 'TPE_CONSUMED' ? 'used' : null;
    const amount = kind === 'created' ? entry.amountCreated : entry.amountConsumed;
    if (
      !kind || entry.worldId !== worldId || entry.teamCode !== teamCode ||
      !season || entry.seasonId !== season || !money(amount) || amount === 0 ||
      typeof entry.mutationId !== 'string' || !savedMoves.has(entry.mutationId) ||
      typeof entry.historyKey !== 'string' || seen.has(entry.historyKey) ||
      typeof entry.tpeId !== 'string' || !entry.tpeId
    ) continue;
    seen.add(entry.historyKey);
    const opening = kind === 'created'
      ? tradeExceptionAtCreation(entry.tpeId, amount, entry, balances)
      : undefined;
    const remaining = kind === 'used' ? entry.remainingAmountAfter
      : opening === undefined ? amount : opening?.remaining;
    const previous = latestRemaining.get(entry.tpeId);
    if (opening !== undefined) verified.add(entry.tpeId);
    const conflict = verified.has(entry.tpeId) && (
      previous === null || opening === null ||
      (kind === 'created' && previous !== undefined) ||
      (kind === 'used' && (!money(previous) || previous - amount !== remaining))
    );
    latestRemaining.set(entry.tpeId, !conflict && money(remaining) ? remaining : null);
    entries.push({
      key: entry.historyKey,
      exceptionId: entry.tpeId,
      kind,
      amount,
      ...(opening?.used ? { usedAtCreation: opening.used } : {}),
      occurredAt: opening?.createdOn ?? savedMoves.get(entry.mutationId) ?? null,
    });
  }
  if (!entries.length) {
    return { status: 'deferred', reason: 'No trade exception changes are recorded for these saved moves.' };
  }

  return {
    status: 'available',
    entries,
    balances: [...new Set(entries.map(({ exceptionId }) => exceptionId))].map((id) => {
      const matches = balances?.filter((balance) => balance.id === id);
      const current = matches?.length === 1 ? matches[0] : undefined;
      return {
        exceptionId: id,
        label: current?.createdFrom ?? null,
        remaining: money(current?.remainingAmount) &&
          current.remainingAmount === latestRemaining.get(id) ? current.remainingAmount : null,
      };
    }),
  };
}

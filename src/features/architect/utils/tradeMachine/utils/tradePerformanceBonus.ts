/**
 * CBA2-C06.2 / CBA2-C06.3 / CBA2-C07.2: Unlikely Performance Bonuses in trades.
 *
 * An Unlikely Bonus is not part of Salary or Team Salary (CBA2-C06.2), but it
 * counts in Apron Team Salary (CBA2-C06.3, CBA2-C07.2). Team books carry it as
 * an Apron row tied to one player. When that player is traded, the row moves
 * with the Contract: the sender stops counting it and the receiver counts it
 * from the trade day. Tax Salary treats an unearned Unlikely Bonus as $0
 * (CBA2-C08.3), so no Tax row moves.
 *
 * A row belongs to a player when its source reference ends with
 * `;player:<id>` (trade transfers) or when it is a SIMULATION baseline roster
 * row `apron-team-salary:simulation:<team>:performance-bonus:<id>`. A traded
 * player whose Contract carries an Unlikely Bonus this season must have exactly
 * that amount in such rows; otherwise the move is blocked, because the books
 * cannot say which row is his (for example an in-world signing row).
 */
import type { TeamSalaryBookInputs } from '@/schemas/salaryBooks';
import { toEndYear } from '@/features/architect/utils/seasonFormat';
import { tradeDayStart } from './tradeMinimumUplift';

type LedgerLine = Extract<
  TeamSalaryBookInputs['apronAdjustments'],
  { status: 'ready' }
>['lineItems'][number];

export const PERFORMANCE_BONUS_LEAF = 'CBA2-C07.2';

const PLAYER_REFERENCE = /;player:([^;]+)$/;
const BASELINE_ROW_ID =
  /^apron-team-salary:simulation:[^:]+:performance-bonus:([^:]+)$/;

function rowPlayerId(line: LedgerLine): string | null {
  const reference = String(line.source?.reference ?? '');
  const fromReference = PLAYER_REFERENCE.exec(reference)?.[1];
  if (fromReference) return fromReference;
  const fromId = BASELINE_ROW_ID.exec(line.id)?.[1];
  return fromId && fromId !== 'none' ? fromId : null;
}

function isActive(line: LedgerLine, at: number): boolean {
  const from = Date.parse(line.effectiveFrom);
  const until = line.effectiveUntil ? Date.parse(line.effectiveUntil) : null;
  return Number.isFinite(from) && from <= at && (until === null || at < until);
}

function isBonusRow(line: LedgerLine): boolean {
  return (line.canonLeafIds ?? []).includes(PERFORMANCE_BONUS_LEAF);
}

function readyApronLines(books: unknown): LedgerLine[] | null {
  const apron = (books as TeamSalaryBookInputs | null | undefined)
    ?.apronAdjustments;
  return apron?.status === 'ready' && Array.isArray(apron.lineItems)
    ? apron.lineItems
    : null;
}

function attributedBonusRows(
  lines: LedgerLine[],
  playerId: string,
  at: number
): LedgerLine[] {
  return lines.filter(
    (line) =>
      isBonusRow(line) &&
      line.amount !== 0 &&
      isActive(line, at) &&
      rowPlayerId(line) === playerId
  );
}

export type TradePerformanceBonus =
  | { status: 'ready'; amount: number; rows: LedgerLine[] }
  | { status: 'blocked'; reason: string };

/**
 * The Unlikely Bonus rows the sending team counts for one outgoing player at
 * the trade day. `contractUnlikelyBonus` is the player's current-season
 * Unlikely Bonus from his Contract; the rows must add up to it exactly.
 */
/**
 * The Contract's Unlikely Bonus for one Salary Cap Year (end year): 0 when the
 * Contract lists none, null when the recorded amount is not exact money.
 */
export function contractUnlikelyBonusFor(
  player: unknown,
  salaryCapYear: number
): number | null {
  const rows = (player as { contract?: { salariesByYear?: unknown } } | null)
    ?.contract?.salariesByYear;
  if (!Array.isArray(rows)) return 0;
  const row = rows.find(
    (entry) =>
      toEndYear((entry as { season?: unknown } | null)?.season as string) ===
      salaryCapYear
  ) as { incentives?: { unlikely?: unknown } | null } | undefined;
  const raw = row?.incentives?.unlikely ?? 0;
  const amount = Number(raw);
  return Number.isSafeInteger(amount) && amount >= 0 ? amount : null;
}

export function tradePerformanceBonusFor(
  books: unknown,
  playerId: string,
  asOfDate: unknown,
  contractUnlikelyBonus: number
): TradePerformanceBonus {
  if (!(contractUnlikelyBonus > 0)) {
    return { status: 'ready', amount: 0, rows: [] };
  }
  const lines = readyApronLines(books);
  // Teams without governed Apron inputs have no Apron rows to move.
  if (!lines) return { status: 'ready', amount: 0, rows: [] };
  const start = tradeDayStart(asOfDate);
  if (!start) {
    return {
      status: 'blocked',
      reason:
        'This player has an Unlikely Bonus, which counts in Apron Team Salary (CBA2-C06.3); moving it needs an exact world date.',
    };
  }
  const rows = attributedBonusRows(lines, playerId, Date.parse(start));
  const amount = rows.reduce((sum, line) => sum + line.amount, 0);
  if (amount !== contractUnlikelyBonus) {
    return {
      status: 'blocked',
      reason: `This player's Unlikely Bonus ($${contractUnlikelyBonus.toLocaleString('en-US')}) is not tied to him in the team's Apron Team Salary books, so it cannot move with him yet (CBA2-C06.3).`,
    };
  }
  return { status: 'ready', amount, rows };
}

/**
 * Moves each traded player's Unlikely Bonus rows from the sender to the
 * receiver. The validator has already checked those rows against each
 * Contract (tradePerformanceBonusFor), so this moves every active row tied to
 * a moved player. Teams whose books do not change are absent from the result.
 */
export function moveTradePerformanceBonuses({
  booksByTeam,
  movements,
  asOfDate,
  transactionId,
}: {
  booksByTeam: ReadonlyMap<string, unknown>;
  movements: ReadonlyArray<{
    playerId: string;
    fromTeam: string;
    toTeam: string;
  }>;
  asOfDate: unknown;
  transactionId: string;
}):
  | { ok: true; books: Map<string, TeamSalaryBookInputs> }
  | { ok: false; error: string } {
  const updated = new Map<string, TeamSalaryBookInputs>();
  const current = (team: string) =>
    (updated.get(team) ?? booksByTeam.get(team)) as
      | TeamSalaryBookInputs
      | null
      | undefined;
  for (const movement of movements) {
    const preTradeLines = readyApronLines(booksByTeam.get(movement.fromTeam));
    if (!preTradeLines) continue;
    const start = tradeDayStart(asOfDate);
    if (!start) {
      if (
        preTradeLines.some(
          (line) =>
            isBonusRow(line) &&
            line.amount !== 0 &&
            rowPlayerId(line) === movement.playerId
        )
      ) {
        return {
          ok: false,
          error:
            'An Unlikely Bonus (CBA2-C06.3) can move only on an exact world date.',
        };
      }
      continue;
    }
    const at = Date.parse(start);
    const rows = attributedBonusRows(preTradeLines, movement.playerId, at);
    if (rows.length === 0) continue;
    if (movement.toTeam === movement.fromTeam) {
      return { ok: false, error: 'A traded player must change teams.' };
    }
    const sender = current(movement.fromTeam);
    const receiver = current(movement.toTeam);
    const receiverLines = readyApronLines(receiver);
    if (!sender || !receiver || !receiverLines) {
      return {
        ok: false,
        error: `The receiving team ${movement.toTeam} needs governed Apron Team Salary inputs to take an Unlikely Bonus (CBA2-C06.3).`,
      };
    }
    const moved = new Set(rows.map((line) => line.id));
    const senderLines = readyApronLines(sender)!.flatMap((line) => {
      if (!moved.has(line.id)) return [line];
      // A row that began before the trade day keeps its history.
      return Date.parse(line.effectiveFrom) < at
        ? [{ ...line, effectiveUntil: start }]
        : [];
    });
    // Team books need C07.2 coverage even with no bonus left (as for C07.3).
    if (
      !senderLines.some((line) => isBonusRow(line) && isActive(line, at))
    ) {
      senderLines.push({
        id: `apron-team-salary:${movement.fromTeam}:performance-bonus:none:${transactionId}`,
        ledger: 'apron-team-salary',
        label: 'No Unlikely Performance Bonuses after this trade',
        amount: 0,
        effectiveFrom: start,
        canonLeafIds: [PERFORMANCE_BONUS_LEAF],
        source: {
          authority: 'team-state',
          reference: `trade-operation:${transactionId}`,
        },
      });
    }
    const rowId = `apron-team-salary:${movement.toTeam}:performance-bonus:trade:${transactionId}:${movement.playerId}`;
    const nextReceiverLines = [
      ...receiverLines,
      ...rows.map((row, index) => ({
        id: rows.length === 1 ? rowId : `${rowId}:${index + 1}`,
        ledger: 'apron-team-salary' as const,
        label: `${row.label} (acquired by trade)`,
        amount: row.amount,
        effectiveFrom: start,
        ...(row.effectiveUntil ? { effectiveUntil: row.effectiveUntil } : {}),
        canonLeafIds: [PERFORMANCE_BONUS_LEAF],
        source: {
          authority: 'team-state' as const,
          reference: `trade-operation:${transactionId}; from ${movement.fromTeam};player:${movement.playerId}`,
        },
      })),
    ];
    updated.set(movement.fromTeam, {
      ...sender,
      apronAdjustments: { status: 'ready', lineItems: senderLines },
    });
    updated.set(movement.toTeam, {
      ...receiver,
      apronAdjustments: { status: 'ready', lineItems: nextReceiverLines },
    });
  }
  return { ok: true, books: updated };
}

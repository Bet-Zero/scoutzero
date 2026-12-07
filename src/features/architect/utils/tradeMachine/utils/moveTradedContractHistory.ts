/**
 * A traded player's contract history goes with him. Each Team snapshot owns
 * the contract histories of its own players (extensions, option decisions);
 * a history left behind would hide those events from the new team, which
 * could then decide the same option or extend the same contract again.
 */
import type { ContractEventLedgerPayload } from '@/schemas/contractEventLedger';

type TeamWithHistory = {
  contractEventLedgers?: readonly ContractEventLedgerPayload[] | null;
  players?: readonly unknown[] | null;
};

const ledgerPlayerId = (ledger: ContractEventLedgerPayload): string | null =>
  ledger.events.at(-1)?.playerId ?? null;

const playerIds = (team: TeamWithHistory): Set<string> =>
  new Set(
    (team.players ?? []).flatMap((player) => {
      if (!player || typeof player !== 'object') return [];
      const row = player as Record<string, unknown>;
      return [row.id, row.playerId, row.player_id]
        .filter((value) => value != null)
        .map(String);
    })
  );

/**
 * Moves, after a trade, the histories of the players each team sent to the
 * team that now has them. `sentByTeam` lists the player IDs each team sent.
 */
export function moveTradedContractHistories(
  teams: readonly { teamCode: string | null; team: TeamWithHistory | null | undefined }[],
  sentByTeam: ReadonlyMap<string, ReadonlySet<string>>
): void {
  for (const source of teams) {
    if (!source.teamCode || !source.team) continue;
    const sent = sentByTeam.get(source.teamCode);
    if (!sent?.size) continue;
    const keep: ContractEventLedgerPayload[] = [];
    for (const ledger of source.team.contractEventLedgers ?? []) {
      const playerId = ledgerPlayerId(ledger);
      const destination =
        playerId && sent.has(playerId)
          ? teams.find(
              (entry) =>
                entry !== source && entry.team && playerIds(entry.team).has(playerId)
            )
          : undefined;
      if (!destination?.team) {
        keep.push(ledger);
        continue;
      }
      destination.team.contractEventLedgers = [
        ...(destination.team.contractEventLedgers ?? []).filter(
          (existing) => existing.ledgerId !== ledger.ledgerId
        ),
        ledger,
      ];
    }
    source.team.contractEventLedgers = keep;
  }
}

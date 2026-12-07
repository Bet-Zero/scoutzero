import { describe, expect, it } from 'vitest';
import { moveTradedContractHistories } from '@/features/architect/utils/tradeMachine/utils/moveTradedContractHistory';
import type { ContractEventLedgerPayload } from '@/schemas/contractEventLedger';

const ledger = (ledgerId: string, playerId: string) =>
  ({ payloadVersion: 1, ledgerId, ledgerVersion: 2, events: [{ playerId }] }) as unknown as ContractEventLedgerPayload;

describe('moveTradedContractHistories', () => {
  it('moves only the sent players’ histories to the team that now has them', () => {
    const cha = {
      players: [{ id: 'kept' }],
      contractEventLedgers: [ledger('a', 'allen'), ledger('k', 'kept'), ledger('w', 'waived')],
    };
    const atl = { players: [{ player_id: 'allen' }, { id: 'waived' }], contractEventLedgers: [ledger('o', 'other')] };
    moveTradedContractHistories(
      [
        { teamCode: 'CHA', team: cha },
        { teamCode: 'ATL', team: atl },
      ],
      new Map([['CHA', new Set(['allen'])], ['ATL', new Set(['okongwu'])]])
    );
    expect(cha.contractEventLedgers.map((l) => l.ledgerId)).toEqual(['k', 'w']);
    expect(atl.contractEventLedgers.map((l) => l.ledgerId)).toEqual(['o', 'a']);
  });

  it('keeps a sent player’s history when no team in the trade has him', () => {
    const cha = { players: [], contractEventLedgers: [ledger('a', 'allen')] };
    const atl = { players: [], contractEventLedgers: [] };
    moveTradedContractHistories(
      [
        { teamCode: 'CHA', team: cha },
        { teamCode: 'ATL', team: atl },
      ],
      new Map([['CHA', new Set(['allen'])]])
    );
    expect(cha.contractEventLedgers.map((l) => l.ledgerId)).toEqual(['a']);
    expect(atl.contractEventLedgers).toEqual([]);
  });
});

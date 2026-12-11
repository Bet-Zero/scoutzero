// @vitest-environment jsdom
/**
 * FILE: src/tests/trade/TradeBonusWaiverInput.behavior.test.tsx
 * PURPOSE: The trade-bonus waiver control (CBA2-A04.5) shows only the waiver
 *          the trade holds, and forgets a "Waive part" choice once its player
 *          leaves the trade.
 * OWNERSHIP: Test suite (Trade Machine)
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { TradeBonusWaiverInput } from '@/features/architect/tradeMachine/TradeBonusWaiverInput';

const basis = {
  authorityVersion: 1,
  status: 'ready',
  worldId: 'w',
  teamId: 'BOS',
  playerId: 'p1',
  contractId: 'c1',
  asOfDate: '2026-12-15',
  salaryCapYear: 2027,
  method: 'ordinary-protection',
  currentSalary: 30_000_000,
  outgoingSalary: 30_000_000,
  incomingSalary: 33_000_000,
  poisonPillIncomingSalary: null,
  tradeBonus: {
    percent: 15,
    calculationBasis: 30_000_000,
    statedBonus: 4_500_000,
    allocations: [
      { season: '2026-27', amount: 3_000_000 },
      { season: '2027-28', amount: 1_500_000 },
    ],
    tradeYearAllocation: 3_000_000,
    maximumReduction: 0,
    allocationWeights: [
      { season: '2026-27', weight: 2 },
      { season: '2027-28', weight: 1 },
    ],
    tradeYearRoom: null,
  },
  canonLeafIds: ['CBA2-A04.3'],
  reasons: [],
  proof: {
    ledgerId: 'l1',
    ledgerVersion: 1,
    contractVersion: 1,
    stateDigest: 'fnv1a64:0123456789abcdef',
    calendarRecordId: 'cal',
    calendarRecordVersion: 1,
    calendarSourceRecordId: 'src',
    calendarSourceRecordVersion: 1,
  },
};
const player = {
  player_id: 'p1',
  name: 'Example Player',
  governedTradeSalaryBasis: basis,
};

afterEach(cleanup);

describe('TradeBonusWaiverInput', () => {
  it('shows the bonus, paid in full by default, and what the receiver adds', () => {
    render(
      <TradeBonusWaiverInput
        teamLabel="BOS"
        outgoingPlayers={[player]}
        waivers={[]}
        disabled={false}
        onChange={() => {}}
      />
    );
    expect(screen.getByText('$4,500,000')).toBeInTheDocument();
    expect(screen.getByLabelText('Example Player trade bonus')).toHaveValue(
      'paid'
    );
    expect(
      screen.getByText('Receiving team adds $3,000,000 this season')
    ).toBeInTheDocument();
  });

  it('shows the lower amount for a partial waiver and sends a full waiver', () => {
    const onChange = vi.fn();
    render(
      <TradeBonusWaiverInput
        teamLabel="BOS"
        outgoingPlayers={[player]}
        waivers={[{ playerId: 'p1', waivedAmount: 1_500_000 }]}
        disabled={false}
        onChange={onChange}
      />
    );
    expect(screen.getByLabelText('Example Player trade bonus')).toHaveValue(
      'part'
    );
    expect(
      screen.getByText('Receiving team adds $2,000,000 this season')
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Example Player trade bonus'), {
      target: { value: 'all' },
    });
    expect(onChange).toHaveBeenLastCalledWith('p1', 4_500_000);
  });

  it('forgets "Waive part" when the player leaves the trade and comes back', () => {
    const props = {
      teamLabel: 'BOS',
      waivers: [],
      disabled: false,
      onChange: () => {},
    };
    const { rerender } = render(
      <TradeBonusWaiverInput {...props} outgoingPlayers={[player]} />
    );
    fireEvent.change(screen.getByLabelText('Example Player trade bonus'), {
      target: { value: 'part' },
    });
    expect(screen.getByLabelText('Example Player trade bonus')).toHaveValue(
      'part'
    );
    rerender(<TradeBonusWaiverInput {...props} outgoingPlayers={[]} />);
    expect(screen.queryByLabelText('Example Player trade bonus')).toBeNull();
    rerender(<TradeBonusWaiverInput {...props} outgoingPlayers={[player]} />);
    expect(screen.getByLabelText('Example Player trade bonus')).toHaveValue(
      'paid'
    );
  });
});

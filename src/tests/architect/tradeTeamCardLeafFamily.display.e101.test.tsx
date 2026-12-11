/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { CapImpactTiles } from '@/features/architect/tradeMachine/CapImpactTiles';
import { SelectTeamCard } from '@/features/architect/tradeMachine/SelectTeamCard';
import { TradeExceptionManager } from '@/features/architect/tradeMachine/TradeExceptionManager';

const {
  mockComputeTeamCapTotals,
  mockGetSalaryForYear,
  mockIsHardCappedAtFirstApron,
  mockIsHardCappedAtSecondApron,
  mockGetFirstApronHardCapReason,
} = vi.hoisted(() => ({
  mockComputeTeamCapTotals: vi.fn(),
  mockGetSalaryForYear: vi.fn(),
  mockIsHardCappedAtFirstApron: vi.fn(),
  mockIsHardCappedAtSecondApron: vi.fn(),
  mockGetFirstApronHardCapReason: vi.fn(),
}));

vi.mock('@/features/architect/utils/capTotals', () => ({
  computeTeamCapTotals: mockComputeTeamCapTotals,
  createCanonicalTeamTotalsSnapshot: (...args: unknown[]) => {
    const totals = mockComputeTeamCapTotals(...args);
    return {
      ...totals,
      teamSalary: totals?.teamSalary ?? totals?.totalCapAllocations ?? null,
      apronTeamSalary:
        totals?.apronTeamSalary ?? totals?.totalCapAllocations ?? null,
      taxSalary: totals?.taxSalary ?? totals?.totalCapAllocations ?? null,
    };
  },
}));

vi.mock('@/features/architect/utils/tradeHelpers', async () => {
  const actual =
    await vi.importActual<typeof import('@/features/architect/utils/tradeHelpers')>(
      '@/features/architect/utils/tradeHelpers'
    );

  return {
    ...actual,
    getSalaryForYear: mockGetSalaryForYear,
  };
});

vi.mock('@/features/architect/utils/hardCapUtils', () => ({
  isHardCappedAtFirstApron: mockIsHardCappedAtFirstApron,
  isHardCappedAtSecondApron: mockIsHardCappedAtSecondApron,
  getFirstApronHardCapReason: mockGetFirstApronHardCapReason,
}));

vi.mock('@/shared/components/TeamLogo', () => ({
  __esModule: true,
  TeamLogo: ({
    teamId,
    className,
  }: {
    teamId?: string;
    className?: string;
  }) => <div data-testid="team-logo" data-team-id={teamId} className={className} />,
}));

describe('E101 Trade Team Card leaf-family display surfaces', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockComputeTeamCapTotals.mockReturnValue({
      salaryCap: 140_000_000,
      firstApron: 150_000_000,
      secondApron: 160_000_000,
      capHoldsTotal: 5_000_000,
      totalCapAllocations: 120_000_000,
    });
    mockGetSalaryForYear.mockImplementation((assets: Array<{ amount?: number }> = []) =>
      assets.reduce((sum, asset) => sum + (asset.amount || 0), 0)
    );
    mockIsHardCappedAtFirstApron.mockReturnValue(false);
    mockIsHardCappedAtSecondApron.mockReturnValue(false);
    mockGetFirstApronHardCapReason.mockReturnValue('');
  });

  afterEach(() => {
    cleanup();
  });

  it('CapImpactTiles preserves governed salary-book order and Team Salary math', () => {
    render(
      <CapImpactTiles
        team={{ id: 'LAL' }}
        sends={[{ amount: 10_000_000 }]}
        incomingPlayers={[{ amount: 4_000_000 }]}
        yearKey={2026}
      />
    );

    const teamSalaryLabel = screen.getByText('TEAM SALARY');
    const capSpaceLabel = screen.getByText('CAP SPACE');
    const apronTeamSalaryLabel = screen.getByText('APRON TEAM SALARY');
    const taxSalaryLabel = screen.getByText('TAX SALARY');

    expect(
      teamSalaryLabel.compareDocumentPosition(capSpaceLabel) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      capSpaceLabel.compareDocumentPosition(apronTeamSalaryLabel) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      apronTeamSalaryLabel.compareDocumentPosition(taxSalaryLabel) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    expect(screen.getByText('$114.0M')).toBeInTheDocument();
    expect(screen.getByText('$26.0M')).toBeInTheDocument();
    expect(screen.getAllByText('$120.0M')).toHaveLength(2);
    expect(
      screen.getByText('Free Agent Amounts included in Team Salary: $5.0M')
    ).toBeInTheDocument();
  });

  it('forwards the governed world date to the shared Team Salary boundary', () => {
    render(
      <CapImpactTiles
        team={{ id: 'LAL' }}
        yearKey={2027}
        asOfDate="2026-07-01T12:00:00-04:00"
      />
    );

    expect(mockComputeTeamCapTotals).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'LAL' }),
      2027,
      { asOfDate: '2026-07-01T12:00:00-04:00' }
    );
  });

  it('CapImpactTiles keeps governed salary books authoritative while validating', () => {
    render(
      <CapImpactTiles
        team={{ id: 'LAL', teamTotalSalary: 136_000_000 }}
        sends={[{ amount: 10_000_000 }]}
        incomingPlayers={[{ amount: 4_000_000 }]}
        yearKey={2026}
        snapshot={{ projectedSalary: 130_000_000 }}
        isValidating
      />
    );

    expect(screen.getByText('$114.0M')).toBeInTheDocument();
    expect(screen.getByText('$26.0M')).toBeInTheDocument();
    expect(screen.getByText('Validating...')).toBeInTheDocument();
  });

  it('CapImpactTiles shows the validated Apron Team Salary after the trade', () => {
    render(
      <CapImpactTiles
        team={{ id: 'LAL' }}
        sends={[{ amount: 10_000_000 }]}
        incomingPlayers={[{ amount: 4_000_000 }]}
        yearKey={2026}
        snapshot={{
          preTradeApronTeamSalary: 120_000_000,
          projectedSalary: 113_500_000,
        }}
      />
    );

    expect(screen.getByTestId('cap-impact-apron-value')).toHaveTextContent(
      '$113.5M'
    );
    expect(screen.getByTestId('cap-impact-apron-basis')).toHaveTextContent(
      'After trade'
    );
  });

  it('CapImpactTiles labels the Apron Team Salary as before-trade until validated', () => {
    const { rerender } = render(
      <CapImpactTiles
        team={{ id: 'LAL' }}
        sends={[{ amount: 10_000_000 }]}
        yearKey={2026}
      />
    );
    expect(screen.getByTestId('cap-impact-apron-value')).toHaveTextContent(
      '$120.0M'
    );
    expect(screen.getByTestId('cap-impact-apron-basis')).toHaveTextContent(
      'Before trade · validate to update'
    );

    // An incomplete pre-trade book makes the validator's projection unusable.
    rerender(
      <CapImpactTiles
        team={{ id: 'LAL' }}
        sends={[{ amount: 10_000_000 }]}
        yearKey={2026}
        snapshot={{ preTradeApronTeamSalary: null, projectedSalary: Number.NaN }}
      />
    );
    expect(screen.getByTestId('cap-impact-apron-value')).toHaveTextContent(
      '$120.0M'
    );

    // While a new check runs, the last projection is not shown as current.
    rerender(
      <CapImpactTiles
        team={{ id: 'LAL' }}
        sends={[{ amount: 10_000_000 }]}
        yearKey={2026}
        snapshot={{
          preTradeApronTeamSalary: 120_000_000,
          projectedSalary: 110_000_000,
        }}
        isValidating
      />
    );
    expect(screen.getByTestId('cap-impact-apron-value')).toHaveTextContent(
      '$120.0M'
    );

    // No trade staged: no basis label.
    rerender(<CapImpactTiles team={{ id: 'LAL' }} yearKey={2026} />);
    expect(screen.queryByTestId('cap-impact-apron-basis')).not.toBeInTheDocument();
  });

  it('CapImpactTiles shows when Tax Salary is measured, like the header', () => {
    const books = (asOfDate: string) => ({
      version: 1,
      status: 'needs-input',
      context: { asOfDate, salaryCapYear: 2027, teamId: 'CHI' },
      governedInputs: null,
      ledgers: {
        teamSalary: { kind: 'team-salary', status: 'complete', total: 180_000_000, lineItems: [] },
        apronTeamSalary: { kind: 'apron-team-salary', status: 'complete', total: 181_000_000, lineItems: [] },
        taxSalary: {
          kind: 'tax-salary',
          status: 'needs-input',
          total: null,
          lineItems: [],
          reason: 'Start of last regular-season game',
          missingInputs: ['baseline'],
        },
      },
    });
    const totals = (asOfDate: string) => ({
      salaryCap: 165_000_000,
      capHoldsTotal: 0,
      teamSalary: 180_000_000,
      apronTeamSalary: 181_000_000,
      salaryBooks: books(asOfDate),
    });

    mockComputeTeamCapTotals.mockReturnValue(totals('2026-11-14T00:00:00-05:00'));
    const { container, unmount } = render(
      <CapImpactTiles team={{ id: 'CHI' }} yearKey={2027} />
    );
    expect(screen.getByText('Measured Apr 11, 2027')).toBeInTheDocument();
    expect(container.firstElementChild).toHaveAttribute('data-tax-salary', 'needs-input');
    unmount();

    // On or after the last Regular Season game, a missing value is missing input.
    mockComputeTeamCapTotals.mockReturnValue(totals('2027-04-11T00:00:00-04:00'));
    render(<CapImpactTiles team={{ id: 'CHI' }} yearKey={2027} />);
    expect(screen.queryByText(/^Measured/)).not.toBeInTheDocument();
    expect(screen.getByText('Needs input')).toBeInTheDocument();
  });

  it('SelectTeamCard preserves visible wording plus select/remove wiring', () => {
    const onSelectTeam = vi.fn();
    const onRemove = vi.fn();

    render(
      <SelectTeamCard onSelectTeam={onSelectTeam} onRemove={onRemove} />
    );

    expect(screen.getByText('Select Team', { selector: 'label' })).toBeInTheDocument();
    expect(screen.getAllByRole('option')[0]).toHaveTextContent('Select Team');

    fireEvent.change(screen.getByRole('combobox'), {
      target: { value: 'hawks' },
    });
    fireEvent.click(screen.getByRole('button', { name: '✕' }));

    expect(onSelectTeam).toHaveBeenCalledWith('hawks');
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it('TradeExceptionManager preserves active/expired wording, filtering, and ordering', () => {
    render(
      <TradeExceptionManager
        teamId="LAL"
        exceptions={[
          {
            id: 'active-exception',
            name: 'Active Exception',
            amount: '5000000',
            expirationDate: '2099-01-01',
          },
          {
            id: 'expired-exception',
            name: 'Expired Exception',
            amount: 2_500_000,
            expirationDate: '2000-01-01',
          },
          {
            id: 'used-exception',
            name: 'Used Exception',
            amount: 1_000_000,
            expirationDate: '2099-01-01',
            isUsed: true,
          },
        ]}
      />
    );

    const activeRow = screen.getByText('Active Exception');
    const expiredHeading = screen.getByText('Expired');
    const expiredRow = screen.getByText('Expired Exception');

    expect(screen.getByText('Available Trade Exceptions')).toBeInTheDocument();
    expect(screen.getByText('$5,000,000')).toBeInTheDocument();
    expect(screen.queryByText('Used Exception')).not.toBeInTheDocument();
    expect(
      activeRow.compareDocumentPosition(expiredHeading) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      expiredHeading.compareDocumentPosition(expiredRow) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      screen.getByText(
        'Trade exceptions allow acquiring players without matching salary.'
      )
    ).toBeInTheDocument();
  });
});

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import {
  render,
  screen,
  fireEvent,
  cleanup,
  waitFor,
} from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { withGovernedSalaryBooks } from '@/tests/fixtures/governedSalaryBookInputs';
import { EditContractModal } from '@/shared/components/EditContractModal';

import {
  RIGHTS_FIXTURE_AS_OF_DATE,
  RIGHTS_FIXTURE_PLAYER_ID,
  RIGHTS_FIXTURE_TEAM_ID,
  RIGHTS_FIXTURE_WORLD_ID,
  makeRightsEstablishedEvent,
  makeRightsLedger,
} from '../fixtures/architect/rightsHistory';

type TeamSelectDropdownProps = {
  selectedTeamId?: string | null;
  onChange: (teamId: string) => void;
};

// Stub TeamSelectDropdown so the S&T destination picker is testable
vi.mock('@/shared/components/TeamSelectDropdown', () => {
  const TeamSelectDropdown = ({
    selectedTeamId,
    onChange,
  }: TeamSelectDropdownProps) => (
    <select
      data-testid="team-select"
      value={selectedTeamId || ''}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">Select Team</option>
      <option value="BOS">Boston Celtics</option>
    </select>
  );
  return { default: TeamSelectDropdown, TeamSelectDropdown };
});

// Mock environment variable to enable override functionality for tests
// In production, this would be false to prevent illegal state creation
beforeEach(() => {
  vi.stubEnv('VITE_ENABLE_CBA_OVERRIDE', 'true');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const BASE_PLAYER = {
  name: 'Test Player',
  playerId: 'test_player',
  contract: {
    contractType: 'Standard',
    originalLength: 3,
    salariesByYear: [
      {
        season: '2024-25',
        salary: 12_000_000,
        capHit: 12_000_000,
        guaranteed: true,
      },
    ],
    freeAgency: {
      type: 'Unrestricted',
      year: 2025,
    },
  },
};

const TEAM_CAP_SHEET = {
  teamCode: 'TST',
  players: [BASE_PLAYER],
};

const INELIGIBLE_PROFILE = {
  extensionEligibility: {
    isEligible: false,
    reason: 'Not extension eligible',
  },
  extensionTerms: null,
  birdRights: {},
  restrictedFreeAgency: {},
  contractSummary: {},
};

const ELIGIBLE_PROFILE = {
  extensionEligibility: {
    isEligible: true,
    reason: 'Eligible',
    extensionType: 'Veteran Extension',
  },
  // Terms must be coherent with BASE_PLAYER's $12M salary: the form clamps
  // the prefill to the extension-mutation first-year max (currentSalary ×
  // 1.05 = $12.6M, mirroring extensionRules.ts), so a real profile for this
  // player could never carry a $15M floor.
  extensionTerms: {
    maxYears: 3,
    maxFirstYearSalary: 12_500_000,
    minFirstYearSalary: 10_000_000,
    raisePercentage: 0.08,
    extensionType: 'Veteran Extension',
    basedOn: 'Test range',
    notes: 'Profile-driven terms',
  },
  birdRights: {},
  restrictedFreeAgency: {},
  contractSummary: {},
};

const READY_EXTENSION_AVAILABILITY = {
  status: 'ready' as const,
  playerId: 'test_player',
  contractId: 'contract-test-player',
  reasons: [],
  suggestedRoute: 'veteran' as const,
  allowedRoutes: ['veteran' as const],
  firstExtendedSeason: '2025-26',
};

const READY_ROOKIE_EXTENSION_AVAILABILITY = {
  ...READY_EXTENSION_AVAILABILITY,
  suggestedRoute: 'rookie-scale' as const,
  allowedRoutes: ['rookie-scale' as const],
};

const RFA_PROFILE = {
  extensionEligibility: {
    isEligible: false,
    reason: 'RFA timing',
  },
  extensionTerms: null,
  birdRights: {
    type: 'Early Bird',
    signingAbilities: {
      maxFirstYearSalary: 20_000_000,
    },
  },
  restrictedFreeAgency: {
    isRFA: true,
    qualifyingOfferEligible: true,
    qualifyingOfferAmount: 8_000_000,
    reason: 'Qualifying offer required',
  },
  contractSummary: {
    freeAgencyYear: 2025,
    freeAgencyType: 'Restricted',
  },
};

const RFA_PLAYER = {
  name: 'RFA Player',
  playerId: 'rfa_player',
  freeAgentYear: 2025,
};

describe('EditContractModal — PlayerRulesProfile integration', () => {
  afterEach(() => cleanup());

  it('disables extend action and confirm when governed evidence is absent', async () => {
    render(
      <EditContractModal
        isOpen
        onClose={() => {}}
        player={BASE_PLAYER}
        teamCapSheet={TEAM_CAP_SHEET}
        currentYear={2025}
        worldAsOfDate="2024-07-08"
        initialAction="extend"
        playerRulesProfile={INELIGIBLE_PROFILE}
      />
    );

    const extendOption = screen.getByLabelText(/extend contract/i);
    expect(extendOption).toBeDisabled();

    const confirmButton = screen.getByRole('button', {
      name: /authoritative preflight pending/i,
    });
    await waitFor(() => {
      expect(confirmButton).toBeDisabled();
    });
    expect(
      screen.getAllByText(/required contract and league information/i).length
    ).toBeGreaterThan(0);
  });

  it('does not treat a legacy rules profile as governed extension authority', async () => {
    render(
      <EditContractModal
        isOpen
        onClose={() => {}}
        player={BASE_PLAYER}
        teamCapSheet={TEAM_CAP_SHEET}
        currentYear={2025}
        worldAsOfDate="2024-07-08"
        initialAction="extend"
        playerRulesProfile={ELIGIBLE_PROFILE}
      />
    );

    const confirmButton = screen.getByRole('button', {
      name: /authoritative preflight pending/i,
    });
    await waitFor(() => {
      expect(confirmButton).toBeDisabled();
    });
    expect(screen.queryByText(/Advanced: Override Validation/i)).toBeNull();
  });

  it('shows extension disabled when player is not extension eligible (baseline rules)', async () => {
    // When no rulesProfile is provided, the component uses baseline rules
    // A player in their free agency year is not extension eligible - they need to sign a new contract
    render(
      <EditContractModal
        isOpen
        onClose={() => {}}
        player={BASE_PLAYER}
        teamCapSheet={TEAM_CAP_SHEET}
        currentYear={2025}
        worldAsOfDate="2024-07-08"
        initialAction="extend"
      />
    );

    const extendOption = screen.getByLabelText(/extend contract/i);
    // Extension should be disabled for a player in their free agency year
    await waitFor(() => {
      expect(extendOption).toBeDisabled();
    });

    // But the modal should still render and other options should work
    const waiveOption = screen.getByLabelText(/waive player/i);
    expect(waiveOption).toBeEnabled();
  });

  it('uses the same dated floor for cap room and MLE while only Minimum fixes the exact salary', () => {
    render(
      <EditContractModal
        isOpen
        onClose={vi.fn()}
        onSignFreeAgent={vi.fn()}
        player={{ name: 'Test Guard', player_id: 'guard', yearsOfService: 7 }}
        teamCapSheet={withGovernedSalaryBooks({
          teamCode: 'POR',
          players: [],
          exceptions: {
            mle: {
              enabled: true, available: true, amount: 15_044_000,
              maxAmount: 15_044_000, totalAmount: 15_044_000, usedAmount: 0,
              remainingAmount: 15_044_000,
            },
          },
        }, { salaryCapYear: 2027, asOfDate: '2026-07-01T00:00:00Z', teamSalary: 185_000_000 })}
        currentYear={2027}
        worldAsOfDate="2026-12-22"
        initialAction="signNew"
        actionContext="freeAgent"
        actionsOverride={['signNew']}
      />
    );
    fireEvent.click(screen.getByLabelText(/sign new contract/i));
    const range = () => screen.getByText(/first-year range/i);
    const method = screen.getByLabelText('Signing mechanism');
    expect(screen.getByRole('option', { name: 'Full MLE' })).toBeEnabled();
    expect(range()).toHaveTextContent('$2,096,496 - ');
    fireEvent.change(method, { target: { value: 'Full MLE' } });
    expect(range()).toHaveTextContent('$2,096,496 - $15,044,000');
    expect(screen.getByTestId('contract-years')).toHaveValue('1');
    const salary = screen.getByLabelText('Salary for 2026-27') as HTMLInputElement;
    fireEvent.change(salary, { target: { value: '' } });
    fireEvent.change(salary, { target: { value: '5' } });
    expect(salary.value).toBe('$5');
    expect(screen.getByTestId('edit-contract-confirm-action-button')).toBeDisabled();
    for (const digit of '000000') {
      fireEvent.change(salary, { target: { value: salary.value + digit } });
    }
    expect(screen.getByText('No active contract')).toBeVisible();
    expect(screen.queryByText('Total Contract')).toBeNull();
    expect(screen.queryByText('Remaining')).toBeNull();
    expect(salary.value).toBe('$5,000,000');
    expect(screen.getByTestId('edit-contract-confirm-action-button')).toBeEnabled();
    fireEvent.change(method, { target: { value: 'Minimum' } });
    expect(range()).toHaveTextContent('$2,096,496 - $2,096,496');
    fireEvent.change(screen.getByLabelText('Contract type'), { target: { value: 'Rookie Scale' } });
    expect(range()).not.toHaveTextContent('$2,096,496');
  });

  it('flags re-sign offers below qualifying offer when rules profile is present', async () => {
    render(
      <EditContractModal
        isOpen
        onClose={() => {}}
        player={RFA_PLAYER}
        teamCapSheet={TEAM_CAP_SHEET}
        currentYear={2025}
        worldAsOfDate="2024-07-08"
        initialAction="resign"
        playerRulesProfile={RFA_PROFILE}
      />
    );

    expect(screen.getByText(/rights\/exception/i)).toBeInTheDocument();
    expect(screen.getByText(/first-year range/i)).toBeInTheDocument();

    const salaryInput = screen.getAllByPlaceholderText(
      '0'
    )[0] as HTMLInputElement;
    fireEvent.change(salaryInput, { target: { value: '1000000' } });
    await waitFor(() => {
      const parsed = Number(salaryInput.value.replace(/[^0-9]/g, ''));
      expect(parsed).toBeGreaterThanOrEqual(8_000_000);
    });

    fireEvent.change(salaryInput, { target: { value: '20000000' } });
    const secondYearInput = screen.getAllByPlaceholderText(
      '0'
    )[1] as HTMLInputElement;
    fireEvent.change(secondYearInput, { target: { value: '25000000' } });

    await waitFor(() => {
      const parsed = Number(secondYearInput.value.replace(/[^0-9]/g, ''));
      expect(parsed).toBeLessThanOrEqual(21_600_000);
    });
  });
});

describe('EditContractModal — Override validation enforcement', () => {
  afterEach(() => cleanup());

  it('shows authoritative preflight pending when governed evidence is absent', async () => {
    render(
      <EditContractModal
        isOpen
        onClose={() => {}}
        player={BASE_PLAYER}
        teamCapSheet={TEAM_CAP_SHEET}
        currentYear={2025}
        worldAsOfDate="2024-07-08"
        initialAction="extend"
        playerRulesProfile={INELIGIBLE_PROFILE}
      />
    );

    // Try to select the extend action (it's disabled but we test the confirm button)
    const confirmButton = screen.getByRole('button', {
      name: /authoritative preflight pending/i,
    });

    await waitFor(() => {
      expect(confirmButton).toBeDisabled();
      expect(confirmButton).toHaveTextContent(
        /authoritative preflight pending/i
      );
    });
  });

  it('does not expose Advanced Override for governed extension evidence gaps', () => {
    render(
      <EditContractModal
        isOpen
        onClose={() => {}}
        player={BASE_PLAYER}
        teamCapSheet={TEAM_CAP_SHEET}
        currentYear={2025}
        worldAsOfDate="2024-07-08"
        initialAction="extend"
        playerRulesProfile={ELIGIBLE_PROFILE}
      />
    );

    expect(screen.queryByText(/Advanced: Override Validation/i)).toBeNull();
    expect(screen.queryByPlaceholderText('OVERRIDE')).toBeNull();
  });

  it('cannot unlock a governed extension with the development override flag', () => {
    render(
      <EditContractModal
        isOpen
        onClose={() => {}}
        player={BASE_PLAYER}
        teamCapSheet={TEAM_CAP_SHEET}
        currentYear={2025}
        worldAsOfDate="2024-07-08"
        initialAction="extend"
        playerRulesProfile={ELIGIBLE_PROFILE}
      />
    );

    const confirmButton = screen.getByRole('button', {
      name: /authoritative preflight pending/i,
    });
    expect(confirmButton).toBeDisabled();
    expect(
      screen.queryByRole('button', { name: /force override/i })
    ).toBeNull();
  });

  it('does not emit an override audit for a governed evidence block', () => {
    const mockAuditLog = vi.fn();
    const mockOnExtend = vi.fn();
    const mockOnClose = vi.fn();

    render(
      <EditContractModal
        isOpen
        onClose={mockOnClose}
        onExtend={mockOnExtend}
        onAuditLog={mockAuditLog}
        player={BASE_PLAYER}
        teamCapSheet={TEAM_CAP_SHEET}
        currentYear={2025}
        worldAsOfDate="2024-07-08"
        initialAction="extend"
        playerRulesProfile={ELIGIBLE_PROFILE}
      />
    );

    expect(mockAuditLog).not.toHaveBeenCalled();
    expect(mockOnExtend).not.toHaveBeenCalled();
    expect(mockOnClose).not.toHaveBeenCalled();
  });

  it('does not dispatch a governed extension without authority', () => {
    const mockOnExtend = vi.fn();
    const mockOnClose = vi.fn();

    render(
      <EditContractModal
        isOpen
        onClose={mockOnClose}
        onExtend={mockOnExtend}
        player={BASE_PLAYER}
        teamCapSheet={TEAM_CAP_SHEET}
        currentYear={2025}
        worldAsOfDate="2024-07-08"
        initialAction="extend"
        playerRulesProfile={ELIGIBLE_PROFILE}
      />
    );

    expect(mockOnExtend).not.toHaveBeenCalled();
    expect(mockOnClose).not.toHaveBeenCalled();
  });

  it('does not show Advanced Override section when action is legal', async () => {
    render(
      <EditContractModal
        isOpen
        onClose={() => {}}
        player={BASE_PLAYER}
        teamCapSheet={TEAM_CAP_SHEET}
        currentYear={2025}
        worldAsOfDate="2024-07-08"
        initialAction="extend"
        extensionAvailability={READY_EXTENSION_AVAILABILITY}
        playerRulesProfile={ELIGIBLE_PROFILE}
      />
    );

    fireEvent.change(screen.getByTestId('governed-extension-signed-at'), {
      target: { value: '2025-07-08T12:00:00-04:00' },
    });

    // Wait for initial state
    await waitFor(() => {
      // With default prefill from rules profile, should be legal
      const confirmButton = screen.getByRole('button', {
        name: /confirm action/i,
      });
      expect(confirmButton).toBeEnabled();
    });

    // Advanced Override section should NOT be visible
    expect(
      screen.queryByText(/Advanced: Override Validation/i)
    ).not.toBeInTheDocument();
  });

  it('offers the governed fifth Rookie Scale extension Season', () => {
    render(
      <EditContractModal
        isOpen
        onClose={() => {}}
        player={BASE_PLAYER}
        teamCapSheet={TEAM_CAP_SHEET}
        currentYear={2025}
        worldAsOfDate="2024-07-08"
        initialAction="extend"
        extensionAvailability={READY_ROOKIE_EXTENSION_AVAILABILITY}
        playerRulesProfile={ELIGIBLE_PROFILE}
      />
    );

    const years = screen.getByTestId('contract-years') as HTMLSelectElement;
    const fifthYear = [...years.options].find((option) => option.value === '5');
    expect(fifthYear).toBeDefined();
    expect(fifthYear).not.toBeDisabled();
    fireEvent.change(years, { target: { value: '5' } });
    expect(years).toHaveValue('5');
  });
});

describe('EditContractModal — Sign & Trade callback wiring (Gap C guard)', () => {
  afterEach(() => cleanup());

  it('calls onSignAndTrade with (player, contract, destinationTeamId) on confirm', async () => {
    const mockOnSignAndTrade = vi.fn();
    const mockGetSignAndTradePreflight = vi.fn().mockResolvedValue({
      status: 'legal',
      reasons: [],
      warnings: ['Sign-and-trade will hard cap receiving team at First Apron'],
      source: 'authoritative-preflight',
    });
    const faPlayer = {
      name: 'Trade Target',
      player_id: 'tt_1',
      freeAgentYear: 2027,
    };

    const { container } = render(
      <EditContractModal
        isOpen
        onClose={() => {}}
        player={faPlayer}
        teamCapSheet={TEAM_CAP_SHEET}
        currentYear={2027}
        worldAsOfDate="2026-07-15T12:00:00-04:00"
        initialAction="signAndTrade"
        onSignAndTrade={mockOnSignAndTrade}
        getSignAndTradePreflight={mockGetSignAndTradePreflight}
        actionContext="freeAgent"
        actionsOverride={['signAndTrade']}
      />
    );

    // Select Sign & Trade radio
    const satOption = screen.getByLabelText(/sign & trade/i);
    fireEvent.click(satOption);

    // Pick destination team via mocked dropdown
    const teamSelect = screen.getByTestId('team-select');
    fireEvent.change(teamSelect, { target: { value: 'BOS' } });

    const salaryInputs = container.querySelectorAll<HTMLInputElement>(
      'input[inputmode="decimal"]'
    );
    fireEvent.change(salaryInputs[0], { target: { value: '20000000' } });
    fireEvent.change(salaryInputs[1], { target: { value: '21000000' } });
    fireEvent.change(salaryInputs[2], { target: { value: '22000000' } });
    fireEvent.change(screen.getByTestId('governed-sat-transaction-at'), {
      target: { value: '2026-07-15T12:00:00-04:00' },
    });
    fireEvent.change(screen.getByTestId('governed-sat-higher-max'), {
      target: { value: 'not-relied-upon' },
    });
    fireEvent.click(screen.getByTestId('governed-sat-consent'));
    fireEvent.click(screen.getByTestId('governed-sat-exhibit-6'));

    // If validation blocks, unlock via override
    await waitFor(() => {
      const advancedToggle = screen.queryByText(
        /Advanced: Override Validation/i
      );
      if (advancedToggle) {
        fireEvent.click(advancedToggle);
        const input = screen.getByPlaceholderText('OVERRIDE');
        fireEvent.change(input, { target: { value: 'OVERRIDE' } });
      }
    });

    // Click whichever confirm variant is active
    await waitFor(() => {
      const btn =
        screen.queryByRole('button', { name: /confirm action/i }) ||
        screen.queryByRole('button', { name: /force override/i });
      expect(btn).toBeTruthy();
      expect(btn).toBeEnabled();
    });

    const confirmBtn =
      screen.queryByRole('button', { name: /confirm action/i }) ||
      screen.queryByRole('button', { name: /force override/i });
    expect(confirmBtn).not.toBeNull();
    fireEvent.click(confirmBtn as HTMLElement);

    // Verify the real S&T handler was called with all three args
    expect(mockOnSignAndTrade).toHaveBeenCalledTimes(1);
    expect(mockOnSignAndTrade).toHaveBeenCalledWith(
      faPlayer,
      expect.objectContaining({ signAndTrade: true }),
      'BOS'
    );
    expect(mockGetSignAndTradePreflight).toHaveBeenCalledWith(
      faPlayer,
      expect.objectContaining({ signAndTrade: true }),
      'BOS'
    );
  });
});

describe('EditContractModal — explicit sign/resign callbacks', () => {
  afterEach(() => cleanup());

  it('routes resign confirm to onResign instead of generic save handler', async () => {
    const mockOnResign = vi.fn();
    const faPlayer = {
      name: 'Resign Candidate',
      player_id: 're_1',
      freeAgentYear: 2025,
    };

    render(
      <EditContractModal
        isOpen
        onClose={() => {}}
        player={faPlayer}
        teamCapSheet={TEAM_CAP_SHEET}
        currentYear={2025}
        worldAsOfDate="2024-07-08"
        actionContext="freeAgent"
        onResign={mockOnResign}
      />
    );

    fireEvent.click(screen.getByLabelText(/re-sign player/i));
    fireEvent.click(screen.getByRole('button', { name: /confirm action/i }));

    expect(mockOnResign).toHaveBeenCalledTimes(1);
  });
});

describe('Re-sign terms from the active team’s rights history', () => {
  afterEach(() => cleanup());

  function open(
    qualifiedSeasons: number,
    worldId = RIGHTS_FIXTURE_WORLD_ID,
    asOfDate: string | null = RIGHTS_FIXTURE_AS_OF_DATE
  ) {
    const onResign = vi.fn();
    render(
      <EditContractModal
        isOpen
        onClose={() => {}}
        worldId={worldId}
        player={{
          name: 'Test Guard',
          player_id: RIGHTS_FIXTURE_PLAYER_ID,
          freeAgentYear: 2026,
        }}
        teamCapSheet={{
          teamCode: RIGHTS_FIXTURE_TEAM_ID,
          players: [],
          rightsLedger: makeRightsLedger(
            makeRightsEstablishedEvent({
              qualifiedSeasons,
              eventOverrides: { effectiveAt: RIGHTS_FIXTURE_AS_OF_DATE },
            })
          ),
        }}
        currentYear={2027}
        worldAsOfDate={asOfDate}
        actionContext="freeAgent"
        onResign={onResign}
      />
    );
    fireEvent.click(screen.getByLabelText(/re-sign player/i));
    return onResign;
  }

  it.each([
    [1, 'Non-Bird', 1, 4, 5, '$12,000,000'],
    [2, 'Early Bird', 2, 4, 8, '$17,500,000'],
    [3, 'Full Bird', 1, 5, 8, '$30,000,000'],
  ] as const)(
    'uses %s qualifying season(s) for %s terms',
    (count, label, min, max, raise, ceiling) => {
      open(count);
      expect(screen.getByText(/Rights\/Exception:/)).toHaveTextContent(label);
      expect(screen.getByText(/First-year range:/)).toHaveTextContent(
        '$1,500,000 - ' + ceiling
      );
      expect(screen.getByText(/Raises up to/)).toHaveTextContent(raise + '%');
      const years = screen.getByTestId('contract-years') as HTMLSelectElement;
      expect(years.value).toBe(String(min));
      for (const option of Array.from(years.options)) {
        const n = Number(option.value);
        expect(option.disabled).toBe(n < min || n > max);
      }
      if (count === 2)
        expect(screen.getByText(/Average Player Salary/)).toBeVisible();
    }
  );

  it('keeps the amount being typed, blocks an excessive offer and submits the chosen term', () => {
    const save = open(1);
    const input = screen.getAllByPlaceholderText('0')[0];
    const confirm = screen.getByTestId('edit-contract-confirm-action-button');
    fireEvent.change(input, { target: { value: '2' } });
    expect(input).toHaveValue('$2');
    expect(confirm).toBeDisabled();
    fireEvent.change(input, { target: { value: '12000001' } });
    expect(input).toHaveValue('$12,000,001');
    expect(confirm).toBeDisabled();
    fireEvent.change(input, { target: { value: '2420000' } });
    fireEvent.click(confirm);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][1]).toMatchObject({
      years: 1,
      salaries: [2420000],
    });
  });

  it('checks both raises and cuts against the first salary, even after a decrease', () => {
    open(1);
    fireEvent.change(screen.getByTestId('contract-years'), {
      target: { value: '3' },
    });
    const fields = screen.getAllByPlaceholderText('0');
    const enter = (year: number, salary: string) =>
      fireEvent.change(fields[year - 1], { target: { value: salary } });
    const confirm = screen.getByTestId('edit-contract-confirm-action-button');
    enter(1, '4000000');
    enter(2, '3800000');
    enter(3, '4000000');
    expect(confirm).toBeEnabled();
    enter(3, '4000001');
    expect(confirm).toBeDisabled();
    enter(3, '3599999');
    expect(confirm).toBeDisabled();
  });

  it('keeps generic limits hidden until the World date is known', () => {
    open(1, RIGHTS_FIXTURE_WORLD_ID, null);
    expect(
      screen.getByTestId('edit-contract-confirm-action-button')
    ).toBeDisabled();
    expect(screen.queryByText(/Raises up to/)).toBeNull();
    expect(screen.getAllByText(/World date needed/i).length).toBeGreaterThan(0);
  });

  it('does not offer Full Bird terms from another World’s record', () => {
    open(3, 'other-world');
    expect(
      screen.getByTestId('edit-contract-confirm-action-button')
    ).toBeDisabled();
    expect(screen.queryByText(/First-year range/)).toBeNull();
    expect(screen.getByText(/does not match this world/i)).toBeVisible();
  });
});

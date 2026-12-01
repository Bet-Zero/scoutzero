// @vitest-environment jsdom
/**
 * The Free Agency room explains actions that cannot happen on the scenario
 * date (Sandbox and saved Worlds alike) instead of leaving them silently
 * missing: sign-and-trades after the regular-season opening, and offer sheets
 * when nobody in the pool is a restricted free agent.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

vi.mock('@/features/architect/freeAgency/FreeAgentPool', () => ({
  FreeAgentPool: () => <div data-testid="free-agent-pool" />,
}));

import { FreeAgencySection } from '@/features/architect/GMDashboard/sections/FreeAgencySection';
import type { FreeAgencySectionProps } from '@/features/architect/GMDashboard/offerSheetTypes';

const CLOSED =
  'Sign-and-trades are closed on Nov 14, 2026. A sign-and-trade must be ' +
  'completed before the regular season opens, and the 2026-27 regular season ' +
  'opened Oct 20, 2026.';
const NO_RFA =
  'Offer sheets: no restricted free agent is in the pool, so there is no one to make an offer sheet to.';

const actionOwner = (offerSheets: boolean) =>
  ({
    dualPathSigning: { signFreeAgent: vi.fn() },
    worldOnly: null,
    freeAgentModalAvailability: {
      visibleActions: ['signNew'],
      actionLabelsOverride: { signNew: 'Sign Free Agent' },
      standardSigningExposureClassification: 'V1 supported',
      showOfferSheetToggle: offerSheets,
      signAndTradeInitiation: null,
      offerSheetInitiation: null,
    },
    offerSheetSectionAvailability: {
      lifecycleActionOwner: null,
      actionsDisabled: true,
      actionsDisabledReason: null,
    },
  }) as unknown as FreeAgencySectionProps['actionOwner'];

const ufa = { id: 'aaron_holiday', name: 'Aaron Holiday', freeAgentType: 'UFA' };
const rfa = { id: 'some_rfa', name: 'Some Rfa', freeAgentType: 'RFA' };

const renderSection = (props: Partial<FreeAgencySectionProps>) =>
  render(
    <FreeAgencySection
      freeAgents={[ufa] as FreeAgencySectionProps['freeAgents']}
      currentYear={2027}
      worldAsOfDate="2026-11-14"
      teamCapSheet={null}
      actionOwner={actionOwner(true)}
      playersMap={{}}
      outgoingOfferSheets={[]}
      incomingOfferSheets={[]}
      ownFreeAgents={[]}
      onSignAndTradeOwnFreeAgent={vi.fn()}
      signAndTradeClosedReason={CLOSED}
      {...props}
    />
  );

afterEach(() => cleanup());

describe('Free Agency closed-action notices', () => {
  it('explains a closed sign-and-trade window and a pool with no restricted free agent', () => {
    renderSection({});
    const notices = screen.getByTestId('free-agency-closed-actions');
    expect(notices).toHaveTextContent(CLOSED);
    expect(notices).toHaveTextContent(NO_RFA);
  });

  it('says nothing about offer sheets when a restricted free agent is in the pool', () => {
    renderSection({
      freeAgents: [ufa, rfa] as FreeAgencySectionProps['freeAgents'],
      signAndTradeClosedReason: null,
    });
    expect(screen.queryByTestId('free-agency-closed-actions')).toBeNull();
  });

  it('says nothing where neither action is offered (no scenario)', () => {
    renderSection({
      actionOwner: actionOwner(false),
      onSignAndTradeOwnFreeAgent: null,
    });
    expect(screen.queryByTestId('free-agency-closed-actions')).toBeNull();
  });
});

import { describe, expect, it, vi } from 'vitest';
import { toTeamHistoryEventDisplay } from '@/features/architect/history/utils/normalizeWorldEventsForTeamHistory';
import { GOVERNED_DRAFT_WORLD_FIXTURE_PIN } from '@/features/architect/utils/governedDraftWorldPin';

vi.mock('@/firebaseConfig', () => ({
  isGovernedDraftFixtureEnvironment: () => true,
  isSimulationDraftLiveEnabled: () => true,
  isSyntheticDraftReviewEnvironment: () => false,
}));

function receipt(releaseId: string, round: 1 | 2) {
  const ids = { operationId: 'operation123', worldId: 'sandbox-localtest-g1' };
  const row = toTeamHistoryEventDisplay({
    ...ids,
    mutationType: 'executeTrade',
    valid: true,
    metadata: {
      draftReviewReceipt: {
        ...ids,
        scope: 'governed-world-fixture',
        releaseId,
        releaseSha256: 'c'.repeat(64),
        asOfDate: '2026-12-22',
        movements: [{
          entitlementId: 'selection2028', originalTeam: 'CHI',
          year: 2028, round, fromTeam: 'CHI', toTeam: 'WAS',
        }],
      },
    },
  });
  return row.detailSections.find(section => section.title === 'Trade Receipt')?.lines.join(' ');
}

describe('Team History draft receipt', () => {
  it('describes simulated moves without claiming the payroll stayed unchanged', () => {
    const text = receipt('simulation-regular-season', 2);
    expect(text).toContain('2028 second-round pick');
    expect(text).toContain('Simulated trade');
    expect(text).not.toMatch(/fixture|financial state preserved/i);
  });

  it('retains the disclaimer on the pinned software fixture', () => {
    const text = receipt(GOVERNED_DRAFT_WORLD_FIXTURE_PIN.releaseId, 1);
    expect(text).toContain('Software fixture');
    expect(text).toContain('2028 first-round pick');
  });
});

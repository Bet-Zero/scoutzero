import { redateDraftPackage } from '../../scripts/architect/startingDataRefresh';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  applyReviewedPicks,
  atSnapshotDate,
  refreshDraftRights,
  verifyPickRows,
} from '../../scripts/architect/startingDraftRights';
import { simulationPickStatuses } from '@/features/architect/utils/simulationPickStatus';
import { governedDraftHolders } from '@/features/architect/utils/governedDraftWorld.baseline';
import { reviewConnectedTrade } from '@/features/architect/utils/draftReview/connectedTradeReview';

const input = JSON.parse(
  readFileSync(
    'public/architect/sandbox-starts/scoutzero-start-2026-11-14-v3.json',
    'utf8'
  )
).draft;
const date = '2026-12-22T08:00:00.000Z';
const baseline = atSnapshotDate(applyReviewedPicks(input), date);
const holders = governedDraftHolders(baseline, []).holders;
const cle = baseline.records.find(
  (r) => r.ownership.pick.id === 'CLE_2031_1st'
)!.entitlement.id!;
const ny = 'sim-interest:nyk-bkn-nop-2027:';

describe('December starting picks', () => {
  it('conserves custody, including both branches of the Knicks first and the Lakers fallback', () => {
    expect(holders[cle]).toBe('LAC');
    expect(holders[ny + '0']).toBe('BKN');
    expect(holders[ny + '1']).toBe('NOP');
    expect(holders['sim-interest:hou-dal-phx-2029:last']).toBe('NOP');
    expect(holders['sim-interest:lal-mem-2027:counter-BKN']).toBe('NOP');
    expect(holders['sim-interest:delivery-NOP_2033_2nd']).toBe('PHX');
    expect(holders['sim-interest:delivery-SAC_2032_2nd']).toBe('LAC');
    expect(holders['sim-interest:delivery-BKN_2028_2nd']).toBe('NOP');
    expect(
      baseline.connectedPrograms
        ?.find((p) => p.id === 'nyk-bkn-nop-2027')
        ?.possessionCases.map((c) => [c.condition, c.allocation.NYK_2027_1st])
    ).toEqual([
      ['1–16', ny + '0'],
      ['17–30', ny + '1'],
    ]);
    expect(
      baseline.records.filter((r) => r.ownership.pick.id === 'NYK_2027_1st')
    ).toHaveLength(2);
    expect(input.retainedEntitlements[cle].holderTeam).toBe('DEN');
    expect(input.initialTeams.LAC.entitlementIds).not.toContain(cle);
    expect(input.asOf).toContain('2026-11-14');
  });

  it('keeps the existing seven drafts open on refresh without opening the eighth or crossing draft day', () => {
    const statuses = simulationPickStatuses(baseline);
    expect(statuses[ny + '1'].tradeable).toBe(true);
    expect(statuses['sim-interest:delivery-NOP_2033_2nd'].tradeable).toBe(true);
    expect(statuses['ent:BKN:2034:1:own:simulation-boundary'].tradeable).toBe(
      false
    );
    expect(() => atSnapshotDate(input, '2027-06-23T04:00:00.000Z')).toThrow(
      'calendar'
    );
    const broken = structuredClone(input);
    delete broken.stepien.DEN.finiteScope.simulationWindow;
    expect(() => atSnapshotDate(broken, date)).toThrow('calendar');
  });

  it('reviews the updated picks against the dated Stepien window and rejects stale custody', () => {
    const second = 'sim-interest:delivery-BKN_2028_2nd';
    const review = (fromTeam: string) =>
      reviewConnectedTrade({
        baseline,
        holders,
        after: { ...holders, [cle]: 'NOP', [second]: fromTeam },
        movements: [
          { entitlementId: cle, fromTeam, toTeam: 'NOP' },
          { entitlementId: second, fromTeam: 'NOP', toTeam: fromTeam },
        ],
        playerMovements: [],
        teams: [fromTeam, 'NOP'],
        proposalSha256: 'a'.repeat(64),
        stateVersion: 'test',
      });
    expect(review('LAC').flatMap((r) => r.reasons)).toEqual([]);
    expect(
      review('DEN')
        .flatMap((r) => r.reasons)
        .join(' ')
    ).toContain('currently owned');
  });

  it('rejects a partial December feed and surfaces new pick-only moves exactly once', async () => {
    const args = {
      asOf: date,
      slugs: {},
      fetchTrades: async () => {
        throw new Error('unexpected fetch');
      },
    };
    const bytes = (d: unknown) => Buffer.from(JSON.stringify(d));
    await expect(
      refreshDraftRights({ ...args, draftBytes: bytes(input), moves: [] })
    ).rejects.toThrow('Missing or ambiguous');
    const moves = [
      {
        date: '2026-12-22',
        description: 'Additional pick trade',
        includesPicks: true,
      },
    ] as Parameters<typeof refreshDraftRights>[0]['moves'];
    const result = await refreshDraftRights({
      ...args,
      draftBytes: bytes(baseline),
      moves,
    });
    expect(result.changed).toBe(true);
    expect(result.pending).toEqual(['2026-12-22 Additional pick trade']);
    const many = Array.from({ length: 35 }, (_, i) => ({
      ...moves[0],
      description: 'Another reported draft transaction ' + i,
    }));
    const draftBytes = redateDraftPackage(
      bytes(baseline),
      date,
      many.map((m) => m.date + ' ' + m.description)
    );
    expect(
      (await refreshDraftRights({ ...args, draftBytes, moves: many })).changed
    ).toBe(false);
    await expect(
      refreshDraftRights({ ...args, draftBytes, moves: many.slice(1) })
    ).rejects.toThrow('disappeared');
  });

  it('does not reapply a checked release or accept a changed source', async () => {
    expect(() => verifyPickRows('<html></html>', {})).toThrow(
      'changed pick terms'
    );
    expect(() => applyReviewedPicks(baseline)).toThrow('Unexpected starting');
    const result = await refreshDraftRights({
      draftBytes: Buffer.from(JSON.stringify(baseline)),
      moves: [],
      asOf: date,
      slugs: {},
      fetchTrades: async () => {
        throw new Error('unexpected fetch');
      },
    });
    expect(result.changed).toBe(false);
    expect(result.draft).toEqual(baseline);
  });
});

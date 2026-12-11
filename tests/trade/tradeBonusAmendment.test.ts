import { describe, expect, it } from 'vitest';

import type { ContractSalaryTerm } from '@/schemas/governedContractState';
import type { ContractEventLedgerPayload } from '@/schemas/contractEventLedger';
import type { GovernedCalendarResolution } from '@/features/architect/utils/governedSeason';
import {
  createContractEventLedger,
  projectContractStateAsOf,
  toContractEventLedgerPayload,
} from '@/features/architect/utils/contractHistory';
import { resolveGovernedTradeSalaryBasis } from '@/features/architect/utils/tradeMachine/utils/governedTradeSalaryBasis';
import {
  buildTradeBonusAmendment,
  GOVERNED_TRADE_BONUS_LEDGER_FIELD,
  recordTradeBonuses,
} from '@/features/architect/utils/tradeMachine/utils/tradeBonusAmendment';
import {
  makeResultingState,
  signingEvent,
} from '../architect/contractHistory/contractHistoryFixtures';

const WORLD_ID = 'world-bze271';
const CONTRACT_ID = 'contract-0001';
const PLAYER_ID = 'player-0001';
const YEAR = 2027;
const SALARY_CAP = 164_961_000;

const calendar: GovernedCalendarResolution = {
  state: 'available',
  seasonKey: '2026-27',
  regularSeasonOpening: {
    value: '2026-10-20',
    precision: 'date-only',
    governingTimeZone: 'America/New_York',
  },
  regularSeasonClosing: {
    value: '2027-04-11',
    precision: 'date-only',
    governingTimeZone: 'America/New_York',
  },
  uncertifiedFields: [],
  record: {
    recordId: 'GOV-CAL-TB',
    recordVersion: 1,
    authority: 'official',
    sourceRecordId: 'SRC-TB',
    sourceRecordVersion: 1,
    sourceField: 'fixture calendar',
    effectiveFrom: '2026-07-01T00:00:00-04:00',
    effectiveUntil: '2027-07-01T00:00:00-04:00',
    canonLeafIds: ['CBA2-A03.2'],
  },
  unavailableReason: null,
  conflictingRecordIds: [],
};

function row(season: string, salary: number): ContractSalaryTerm {
  return {
    season,
    salary,
    capHit: salary,
    guaranteed: true,
    guaranteedAmount: salary,
    option: null,
    optionHolder: null,
    optionUsed: null,
    optionDecisionDate: { precision: 'unknown', value: null, rawValue: null },
    optionDecisionDeadline: {
      precision: 'unknown',
      value: null,
      rawValue: null,
    },
    tradeBonus: null,
    incentives: { likely: 0, unlikely: 0, criteriaEvidence: 'unsupported' },
    guaranteeSchedule: [],
    voidedByExtension: null,
    voidedOn: { precision: 'unknown', value: null, rawValue: null },
  };
}

/** A two-season Contract signed by BOS with a 15% trade bonus. */
function ledger(teamId = 'BOS'): ContractEventLedgerPayload {
  const base = makeResultingState({ contractVersion: 1, teamId });
  const state = makeResultingState({
    contractVersion: 1,
    teamId,
    terms: {
      ...base.terms,
      signingTeam: 'BOS',
      signedUsing: 'Non-Bird Exception',
      signingDate: {
        precision: 'date',
        value: '2025-07-05',
        rawValue: '2025-07-05',
      },
      startSeason: '2026-27',
      endSeason: '2027-28',
      contractLength: 2,
      salaries: [row('2026-27', 10_000_000), row('2027-28', 11_000_000)],
      bonuses: { ...base.terms.bonuses, tradeKickerPercent: 15 },
    },
  });
  return toContractEventLedgerPayload(
    createContractEventLedger({
      ledgerId: 'ledger-tb',
      ledgerVersion: 1,
      events: [signingEvent({ teamId, resultingState: state })],
    })
  );
}

function basisFor(payload: ContractEventLedgerPayload, teamId = 'BOS') {
  const projection = projectContractStateAsOf({
    ledger: createContractEventLedger(payload),
    worldId: WORLD_ID,
    contractId: CONTRACT_ID,
    asOfDate: '2026-12-15T23:59:59Z',
    salaryCapYear: YEAR,
  });
  if (!projection.contractState || !projection.manifest) {
    throw new Error('fixture did not project');
  }
  return resolveGovernedTradeSalaryBasis({
    contractState: projection.contractState,
    contractManifest: projection.manifest,
    calendar,
    worldId: WORLD_ID,
    teamId,
    playerId: PLAYER_ID,
    asOfDate: '2026-12-15',
    salaryCapYear: YEAR,
    salaryCapAtTrade: SALARY_CAP,
    yearsOfService: 4,
  });
}

describe('recording a paid trade bonus (CBA2-A04.15)', () => {
  it('appends one amendment that adds each allocation to its Season', () => {
    const payload = ledger();
    const basis = basisFor(payload);
    expect(basis.reasons).toEqual([]);
    expect(basis.status).toBe('ready');
    const allocations = basis.tradeBonus!.allocations;
    expect(allocations.every((entry) => entry.amount > 0)).toBe(true);

    const result = buildTradeBonusAmendment({
      ledger: payload,
      basis,
      transactionId: 'executeTrade_1',
      executedAt: '2026-12-15T23:59:59Z',
      recordedAt: '2026-12-11T10:00:00.000Z',
    });
    if (!result.ok) throw new Error(result.error);
    const added = result.ledger.events.find(
      (event) => event.eventKind === 'amendment'
    )!;
    expect(result.ledger.events).toHaveLength(2);
    expect(added.eventKind).toBe('amendment');
    expect(added.teamId).toBe('BOS');
    // Never recorded before it happened.
    expect(added.recordedAt).toBe('2026-12-15T23:59:59Z');
    expect(added.canonLeafIds).toContain('CBA2-A04.15');
    for (const { season, amount } of allocations) {
      const amended = added.resultingState.terms.salaries.find(
        (entry) => entry.season === season
      )!;
      const salary = season === '2026-27' ? 10_000_000 : 11_000_000;
      expect(amended.tradeBonus).toBe(amount);
      expect(amended.capHit).toBe(salary + amount);
    }
  });

  it('counts the recorded bonus as Salary and pays no second bonus', () => {
    const payload = ledger();
    const basis = basisFor(payload);
    const result = buildTradeBonusAmendment({
      ledger: payload,
      basis,
      transactionId: 'executeTrade_1',
      executedAt: '2026-12-15T23:59:59Z',
      recordedAt: '2026-12-16T10:00:00.000Z',
    });
    if (!result.ok) throw new Error(result.error);
    const tradeYear = basis.tradeBonus!.tradeYearAllocation;

    // The receiving team trades him on.
    const next = basisFor(result.ledger, 'NYK');
    expect(next.status).toBe('ready');
    expect(next.outgoingSalary).toBe(10_000_000 + tradeYear);
    expect(next.incomingSalary).toBe(10_000_000 + tradeYear);
    expect(next.tradeBonus ?? null).toBeNull();
    expect(next.assumptionIds).not.toContain('earlier-trade-bonus-in-cap-hit');
  });

  it('refuses a history that changed since the trade check', () => {
    const payload = ledger();
    const basis = basisFor(payload);
    const stale = buildTradeBonusAmendment({
      ledger: { ...payload, ledgerVersion: 2 },
      basis,
      transactionId: 'executeTrade_1',
      executedAt: '2026-12-15T23:59:59Z',
      recordedAt: '2026-12-16T10:00:00.000Z',
    });
    expect(stale.ok).toBe(false);
    const missing = buildTradeBonusAmendment({
      ledger: undefined,
      basis,
      transactionId: 'executeTrade_1',
      executedAt: '2026-12-15T23:59:59Z',
      recordedAt: '2026-12-16T10:00:00.000Z',
    });
    expect(missing.ok).toBe(false);
  });

  it('puts the amended history and Contract rows on the receiving team', () => {
    const payload = ledger();
    const basis = basisFor(payload);
    const player = (extra: Record<string, unknown> = {}) => ({
      player_id: PLAYER_ID,
      name: 'Test Player',
      contract: {
        salariesByYear: [
          { season: '2026-27', salary: 10_000_000, capHit: 10_000_000 },
          { year: 2028, salary: 11_000_000, capHit: 11_000_000 },
        ],
      },
      ...extra,
    });
    const sender = {
      teamCode: 'BOS',
      team: { players: [], contractEventLedgers: [payload] },
    };
    const receiver = {
      teamCode: 'NYK',
      team: { players: [player()], contractEventLedgers: [] },
    };
    const error = recordTradeBonuses({
      sentPlayerIds: new Set([PLAYER_ID]),
      currentTeams: [
        {
          team: {
            players: [
              player({
                governedTradeSalaryBasis: basis,
                [GOVERNED_TRADE_BONUS_LEDGER_FIELD]: payload,
              }),
            ],
          },
        },
      ],
      teamUpdates: [sender, receiver],
      transactionId: 'executeTrade_1',
      recordedAt: '2026-12-16T10:00:00.000Z',
    });
    expect(error).toBeNull();
    expect(sender.team.contractEventLedgers).toEqual([]);
    expect(receiver.team.contractEventLedgers).toHaveLength(1);
    expect(receiver.team.contractEventLedgers[0]?.events).toHaveLength(2);
    const rows = receiver.team.players[0].contract.salariesByYear as Record<
      string,
      unknown
    >[];
    const [first, second] = basis.tradeBonus!.allocations;
    expect(rows[0]).toMatchObject({
      tradeBonus: first.amount,
      capHit: 10_000_000 + first.amount,
    });
    expect(rows[1]).toMatchObject({
      tradeBonus: second.amount,
      capHit: 11_000_000 + second.amount,
    });
  });

  it('refuses to save when the Contract history was not loaded', () => {
    const basis = basisFor(ledger());
    const error = recordTradeBonuses({
      sentPlayerIds: new Set([PLAYER_ID]),
      currentTeams: [
        {
          team: {
            players: [
              {
                player_id: PLAYER_ID,
                name: 'Test Player',
                governedTradeSalaryBasis: basis,
              },
            ],
          },
        },
      ],
      teamUpdates: [],
      transactionId: 'executeTrade_1',
      recordedAt: '2026-12-16T10:00:00.000Z',
    });
    expect(error).toContain('Test Player');
  });
});

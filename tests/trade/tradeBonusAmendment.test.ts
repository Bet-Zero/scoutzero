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
  GOVERNED_TRADE_BONUS_EXTENSION_LEDGER_FIELD,
  GOVERNED_TRADE_BONUS_LEDGER_FIELD,
  recordTradeBonuses,
} from '@/features/architect/utils/tradeMachine/utils/tradeBonusAmendment';
import { waiveTradeBonus } from '@/features/architect/utils/tradeMachine/utils/tradeBonusWaiver';
import { allocateTradeBonus } from '@/features/architect/utils/tradeMachine/utils/tradeBonusAllocation';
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

describe('a trade bonus that also covers a signed Extension (CBA2-A04.25)', () => {
  const EXTENSION_ID = 'contract-0002';
  // The Contract (2026-27, 15%) and its Extension (2027-28 and 2028-29, 15%),
  // both signed by BOS, each with its own history.
  function extensionLedger(): ContractEventLedgerPayload {
    const base = makeResultingState({ contractVersion: 1, teamId: 'BOS' });
    const state = makeResultingState({
      contractId: EXTENSION_ID,
      contractVersion: 1,
      teamId: 'BOS',
      terms: {
        ...base.terms,
        isExtension: true,
        signingTeam: 'BOS',
        signedUsing: 'Bird Exception',
        // Over six months before the trade (CBA2-A10.7).
        signingDate: { precision: 'date', value: '2026-05-01', rawValue: null },
        startSeason: '2027-28',
        endSeason: '2028-29',
        contractLength: 2,
        salaries: [row('2027-28', 12_000_000), row('2028-29', 13_000_000)],
        bonuses: { ...base.terms.bonuses, tradeKickerPercent: 15 },
      },
    });
    return toContractEventLedgerPayload(
      createContractEventLedger({
        ledgerId: 'ledger-ext',
        ledgerVersion: 1,
        events: [
          signingEvent({
            eventId: 'evt-ext',
            contractId: EXTENSION_ID,
            teamId: 'BOS',
            resultingState: state,
          }),
        ],
      })
    );
  }
  function original(): ContractEventLedgerPayload {
    const payload = ledger();
    const state = payload.events[0].resultingState;
    const terms = {
      ...state.terms,
      endSeason: '2026-27',
      contractLength: 1,
      salaries: [row('2026-27', 10_000_000)],
    };
    return toContractEventLedgerPayload(
      createContractEventLedger({
        ledgerId: 'ledger-tb',
        ledgerVersion: 1,
        events: [
          signingEvent({
            teamId: 'BOS',
            resultingState: makeResultingState({ ...state, terms }),
          }),
        ],
      })
    );
  }

  it('records each Season on the Contract that holds it', () => {
    const own = original();
    const extended = extensionLedger();
    const project = (payload: ContractEventLedgerPayload, contractId: string) =>
      projectContractStateAsOf({
        ledger: createContractEventLedger(payload),
        worldId: WORLD_ID,
        contractId,
        asOfDate: '2026-12-15T23:59:59Z',
        salaryCapYear: YEAR,
      }).contractState!;
    const current = project(own, CONTRACT_ID);
    const extension = project(extended, EXTENSION_ID);
    const projection = projectContractStateAsOf({
      ledger: createContractEventLedger(own),
      worldId: WORLD_ID,
      contractId: CONTRACT_ID,
      asOfDate: '2026-12-15T23:59:59Z',
      salaryCapYear: YEAR,
    });
    const basis = resolveGovernedTradeSalaryBasis({
      contractState: current,
      contractManifest: projection.manifest!,
      relatedContracts: [extension.terms],
      relatedProofs: new Map([
        [
          extension.terms,
          {
            contractId: EXTENSION_ID,
            ledgerId: 'ledger-ext',
            ledgerVersion: 1,
            contractVersion: extension.contractVersion,
            stateDigest: extension.stateDigest,
          },
        ],
      ]),
      calendar,
      worldId: WORLD_ID,
      teamId: 'BOS',
      playerId: PLAYER_ID,
      asOfDate: '2026-12-15',
      salaryCapYear: YEAR,
      salaryCapAtTrade: SALARY_CAP,
      yearsOfService: 4,
    });
    expect(basis.reasons).toEqual([]);
    expect(basis.tradeBonus?.extension?.firstSeason).toBe('2027-28');
    const allocations = basis.tradeBonus!.allocations;
    expect(allocations.map((entry) => entry.season)).toEqual([
      '2026-27',
      '2027-28',
      '2028-29',
    ]);
    const player = {
      player_id: PLAYER_ID,
      name: 'Test Player',
      contract: {
        salariesByYear: [
          { season: '2026-27', salary: 10_000_000, capHit: 10_000_000 },
        ],
      },
      futureContract: {
        salariesByYear: [
          { season: '2027-28', salary: 12_000_000, capHit: 12_000_000 },
          { season: '2028-29', salary: 13_000_000, capHit: 13_000_000 },
        ],
      },
    };
    const receiver = {
      teamCode: 'NYK',
      team: {
        players: [structuredClone(player)],
        contractEventLedgers: [] as ContractEventLedgerPayload[],
      },
    };
    const error = recordTradeBonuses({
      sentPlayerIds: new Set([PLAYER_ID]),
      currentTeams: [
        {
          team: {
            players: [
              {
                ...player,
                governedTradeSalaryBasis: basis,
                [GOVERNED_TRADE_BONUS_LEDGER_FIELD]: own,
                [GOVERNED_TRADE_BONUS_EXTENSION_LEDGER_FIELD]: extended,
              },
            ],
          },
        },
      ],
      teamUpdates: [
        {
          teamCode: 'BOS',
          team: { players: [], contractEventLedgers: [own, extended] },
        },
        receiver,
      ],
      transactionId: 'executeTrade_1',
      recordedAt: '2026-12-16T10:00:00.000Z',
    });
    expect(error).toBeNull();
    const saved = receiver.team.contractEventLedgers;
    expect(saved.map((entry) => entry.ledgerId).sort()).toEqual([
      'ledger-ext',
      'ledger-tb',
    ]);
    const amended = (id: string) =>
      saved
        .find((entry) => entry.ledgerId === id)!
        .events.find((event) => event.eventKind === 'amendment')!.resultingState
        .terms.salaries;
    const amount = (season: string) =>
      allocations.find((entry) => entry.season === season)!.amount;
    expect(amended('ledger-tb')).toHaveLength(1);
    expect(amended('ledger-tb')[0].tradeBonus).toBe(amount('2026-27'));
    expect(amended('ledger-ext').map((entry) => entry.tradeBonus)).toEqual([
      amount('2027-28'),
      amount('2028-29'),
    ]);
    const rows = receiver.team.players[0].futureContract.salariesByYear;
    expect(rows[0]).toMatchObject({
      tradeBonus: amount('2027-28'),
      capHit: 12_000_000 + amount('2027-28'),
    });

    // Without the Extension's history loaded, nothing is saved.
    const missing = recordTradeBonuses({
      sentPlayerIds: new Set([PLAYER_ID]),
      currentTeams: [
        {
          team: {
            players: [
              {
                ...player,
                governedTradeSalaryBasis: basis,
                [GOVERNED_TRADE_BONUS_LEDGER_FIELD]: own,
              },
            ],
          },
        },
      ],
      teamUpdates: [
        {
          teamCode: 'NYK',
          team: {
            players: [structuredClone(player)],
            contractEventLedgers: [],
          },
        },
      ],
      transactionId: 'executeTrade_1',
      recordedAt: '2026-12-16T10:00:00.000Z',
    });
    expect(missing).toContain('Test Player');
  });
});

describe('trade-bonus waiver (CBA2-A04.5)', () => {
  const sum = (rows: Array<{ amount: number }>) =>
    rows.reduce((total, entry) => total + entry.amount, 0);

  it('waives the whole bonus: nothing is paid or added to Salary', () => {
    const basis = basisFor(ledger());
    const stated = basis.tradeBonus!.statedBonus;
    const result = waiveTradeBonus(basis, stated);
    if (!result.ok) throw new Error(result.error);
    expect(sum(result.basis.tradeBonus!.allocations)).toBe(0);
    expect(result.basis.tradeBonus!.tradeYearAllocation).toBe(0);
    expect(result.basis.tradeBonus!.waivedAmount).toBe(stated);
    expect(result.basis.incomingSalary).toBe(10_000_000);
    expect(result.basis.outgoingSalary).toBe(basis.outgoingSalary);
    expect(result.basis.canonLeafIds).toContain('CBA2-A04.5');
    expect(result.basis.assumptionIds).not.toContain('trade-bonus-not-waived');
  });

  it('allocates a partly waived bonus over the same Seasons', () => {
    const basis = basisFor(ledger());
    const stated = basis.tradeBonus!.statedBonus;
    const result = waiveTradeBonus(basis, 1_000_000);
    if (!result.ok) throw new Error(result.error);
    const waived = result.basis.tradeBonus!;
    expect(sum(waived.allocations)).toBe(stated - 1_000_000);
    expect(waived.allocations.map((entry) => entry.season)).toEqual(
      basis.tradeBonus!.allocations.map((entry) => entry.season)
    );
    // Same split as the full bonus, scaled down (A04.22).
    const [trade, later] = waived.allocations;
    const [fullTrade, fullLater] = basis.tradeBonus!.allocations;
    expect(later.amount / (stated - 1_000_000)).toBeCloseTo(
      fullLater.amount / stated,
      4
    );
    expect(trade.amount).toBeLessThan(fullTrade.amount);
    expect(result.basis.incomingSalary).toBe(10_000_000 + trade.amount);
  });

  it('keeps the maximum-salary limit on a partly waived bonus (CBA2-A04.9)', () => {
    // 1,000 to share 1:1 with 300 of room in the trade year.
    const limited = allocateTradeBonus(
      1_000,
      [
        { season: '2026-27', weight: 1 },
        { season: '2027-28', weight: 1 },
      ],
      '2026-27',
      300
    );
    expect(limited).toEqual({
      allocations: [
        { season: '2026-27', amount: 300 },
        { season: '2027-28', amount: 500 },
      ],
      tradeYearAllocation: 300,
      maximumReduction: 200,
    });
    // Waiving 600 leaves 400: 200 each, under the limit.
    expect(
      allocateTradeBonus(
        400,
        [
          { season: '2026-27', weight: 1 },
          { season: '2027-28', weight: 1 },
        ],
        '2026-27',
        300
      ).allocations
    ).toEqual([
      { season: '2026-27', amount: 200 },
      { season: '2027-28', amount: 200 },
    ]);
  });

  it('refuses a waiver larger than the bonus, a second waiver, or no bonus', () => {
    const basis = basisFor(ledger());
    const stated = basis.tradeBonus!.statedBonus;
    expect(waiveTradeBonus(basis, stated + 1).ok).toBe(false);
    expect(waiveTradeBonus(basis, 0).ok).toBe(false);
    expect(waiveTradeBonus(basis, 1.5).ok).toBe(false);
    const once = waiveTradeBonus(basis, 1);
    if (!once.ok) throw new Error(once.error);
    expect(waiveTradeBonus(once.basis, 1).ok).toBe(false);
    expect(waiveTradeBonus({ ...basis, tradeBonus: undefined }, 1).ok).toBe(
      false
    );
    const { allocationWeights: _weights, ...noWeights } = basis.tradeBonus!;
    void _weights;
    expect(waiveTradeBonus({ ...basis, tradeBonus: noWeights }, 1).ok).toBe(
      false
    );
  });

  function saveWith(waivedAmount: number) {
    const payload = ledger();
    const basis = basisFor(payload);
    const sender = {
      teamCode: 'BOS',
      team: { players: [], contractEventLedgers: [payload] },
    };
    const receiver = {
      teamCode: 'NYK',
      team: {
        players: [
          {
            player_id: PLAYER_ID,
            name: 'Test Player',
            contract: {
              salariesByYear: [
                { season: '2026-27', salary: 10_000_000, capHit: 10_000_000 },
                { season: '2027-28', salary: 11_000_000, capHit: 11_000_000 },
              ],
            },
          },
        ],
        contractEventLedgers: [] as ContractEventLedgerPayload[],
      },
    };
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
                [GOVERNED_TRADE_BONUS_LEDGER_FIELD]: payload,
              },
            ],
          },
        },
      ],
      teamUpdates: [sender, receiver],
      transactionId: 'executeTrade_1',
      recordedAt: '2026-12-16T10:00:00.000Z',
      waivedAmounts: new Map([[PLAYER_ID, waivedAmount]]),
    });
    return { basis, error, receiver };
  }

  it('saves the reduced bonus and names the waiver on the Contract history', () => {
    const { basis, error, receiver } = saveWith(1_000_000);
    expect(error).toBeNull();
    const expected = waiveTradeBonus(basis, 1_000_000);
    if (!expected.ok) throw new Error(expected.error);
    const rows = receiver.team.players[0].contract.salariesByYear as Record<
      string,
      unknown
    >[];
    const [first, second] = expected.basis.tradeBonus!.allocations;
    expect(rows[0]).toMatchObject({
      tradeBonus: first.amount,
      capHit: 10_000_000 + first.amount,
    });
    expect(rows[1]).toMatchObject({
      tradeBonus: second.amount,
      capHit: 11_000_000 + second.amount,
    });
    const event = receiver.team.contractEventLedgers[0].events.find(
      (entry) => entry.eventKind === 'amendment'
    )!;
    expect(event.canonLeafIds).toContain('CBA2-A04.5');
    expect(JSON.stringify(event.resultingState.evidence)).toContain(
      'governed-trade-bonus-waiver-v1:1000000'
    );
  });

  it('saves nothing for a fully waived bonus', () => {
    const { basis, error, receiver } = saveWith(
      basisFor(ledger()).tradeBonus!.statedBonus
    );
    expect(basis.tradeBonus!.statedBonus).toBeGreaterThan(0);
    expect(error).toBeNull();
    expect(receiver.team.contractEventLedgers).toEqual([]);
    expect(receiver.team.players[0].contract.salariesByYear[0]).toEqual({
      season: '2026-27',
      salary: 10_000_000,
      capHit: 10_000_000,
    });
  });

  it('refuses to save a waiver larger than the bonus', () => {
    const { error } = saveWith(999_999_999);
    expect(error).toContain('waiver');
  });
});

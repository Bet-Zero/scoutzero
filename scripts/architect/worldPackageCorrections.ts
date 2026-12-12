/**
 * Corrections applied to the private World financial package so new saved
 * Worlds and the Sandbox start from the same facts:
 *
 *   - every team's Mid-Level in the slot its amount names (sandboxMleSlots.ts);
 *   - every rostered player's years of service from the years-of-service file
 *     (buildNbaYearsOfService.cli.ts), the one rule used for free agents too;
 *   - no current-Season cap hold for a player with no contract last Season
 *     (owner decision, 2026-12-07: many are long-retired players whose holds
 *     the salary source still lists; a hold's amount needs last Season's
 *     contract). Each team's total salary drops by the removed amounts.
 *   - owner-recorded contract corrections (contractCorrections.ts) on every
 *     copy of the contract in the team books, with the team's totals moved
 *     by the change in the current Season's cap hit and guarantee.
 *
 * Only those things change. Every other byte of the package is kept.
 */
import {
  applyContractCorrections,
  contractCorrectionState,
  correctionsFor,
  type ContractCorrection,
} from '../../src/features/architect/utils/contractSource/contractCorrections';
import { withCorrectedMleSlots } from './sandboxMleSlots';

type JsonObject = Record<string, unknown>;

export type YearsOfServiceRecord = {
  playerId: string;
  yearsOfService: number | null;
  status: string;
};

export type YearsOfServiceChange = {
  team: string;
  playerId: string;
  from: unknown;
  to: number | null;
  status: string;
};

/**
 * Sets each rostered contract's `yearsOfService` from the file. Every
 * rostered player must be in the file; a missing one stops the build.
 */
export function withRosteredYearsOfService(
  financial: JsonObject,
  records: readonly YearsOfServiceRecord[]
): { financial: JsonObject; changes: YearsOfServiceChange[] } {
  const byId = new Map(records.map((record) => [record.playerId, record]));
  const teams = financial.teams as Record<string, JsonObject>;
  const changes: YearsOfServiceChange[] = [];
  const nextTeams: Record<string, JsonObject> = {};
  for (const [code, team] of Object.entries(teams)) {
    const contracts = team.activeContracts as JsonObject[];
    nextTeams[code] = {
      ...team,
      activeContracts: contracts.map((contract) => {
        const playerId = String(contract.player_id ?? contract.playerId ?? '');
        const record = byId.get(playerId);
        if (!record) throw new Error(`${code}: ${playerId || '(no id)'} is not in the years-of-service file`);
        if (!('yearsOfService' in contract))
          throw new Error(`${code}: ${playerId} has no yearsOfService field to set`);
        if (contract.yearsOfService === record.yearsOfService) return contract;
        changes.push({
          team: code,
          playerId,
          from: contract.yearsOfService,
          to: record.yearsOfService,
          status: record.status,
        });
        return { ...contract, yearsOfService: record.yearsOfService };
      }),
    };
  }
  return { financial: { ...financial, teams: nextTeams }, changes };
}

export type DroppedCapHold = { team: string; playerId: string; amount: number };

const previousSeason = (season: string): string => {
  const start = Number(season.slice(0, 4)) - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
};

/**
 * Players with a contract Season in the Season before `seasonId`, from the
 * June 5 contract release (the end of last Season).
 */
export function playersWithLastSeasonContract(
  june5Release: unknown,
  seasonId: string
): Set<string> {
  const last = previousSeason(seasonId);
  const records = (june5Release as { records?: JsonObject[] }).records ?? [];
  const players = new Set<string>();
  for (const record of records) {
    const salaries =
      ((record.resultingState as JsonObject | undefined)?.terms as JsonObject | undefined)
        ?.salaries as JsonObject[] | undefined;
    if (salaries?.some((row) => row.season === last)) players.add(String(record.playerId));
  }
  if (players.size === 0) throw new Error(`The June 5 release has no ${last} contracts.`);
  return players;
}

/**
 * Removes current-Season cap holds (live and baseline) for players with no
 * contract last Season, and lowers each team's total salary by the removed
 * amounts. Cap space is not touched: in the package it is the cap minus
 * player salaries (capHit) and never included holds.
 */
export function withoutStaleCapHolds(
  financial: JsonObject,
  lastSeasonPlayers: ReadonlySet<string>
): { financial: JsonObject; dropped: DroppedCapHold[] } {
  const seasonId = String(financial.seasonId);
  const teams = financial.teams as Record<string, JsonObject>;
  const dropped: DroppedCapHold[] = [];
  const stale = (hold: JsonObject) =>
    hold.season === seasonId && !lastSeasonPlayers.has(String(hold.playerId));
  const adjustTotals = (totals: unknown, removed: number) => {
    if (!totals || typeof totals !== 'object' || removed === 0) return totals;
    const next = { ...(totals as JsonObject) };
    if (typeof next.totalSalary === 'number') next.totalSalary -= removed;
    return next;
  };
  const nextTeams: Record<string, JsonObject> = {};
  for (const [code, team] of Object.entries(teams)) {
    const holds = (team.capHolds as JsonObject[] | undefined) ?? [];
    const removed = holds.filter(stale);
    const removedAmount = removed.reduce((sum, hold) => sum + Number(hold.amount ?? 0), 0);
    for (const hold of removed)
      dropped.push({ team: code, playerId: String(hold.playerId), amount: Number(hold.amount ?? 0) });
    const baseline = team.baseline as JsonObject | undefined;
    const baselineHolds = (baseline?.capHolds as JsonObject[] | undefined) ?? [];
    const baselineRemoved = baselineHolds
      .filter(stale)
      .reduce((sum, hold) => sum + Number(hold.amount ?? 0), 0);
    nextTeams[code] = {
      ...team,
      ...(team.capHolds ? { capHolds: holds.filter((hold) => !stale(hold)) } : {}),
      ...(team.totals ? { totals: adjustTotals(team.totals, removedAmount) } : {}),
      ...(baseline
        ? {
            baseline: {
              ...baseline,
              ...(baseline.capHolds
                ? { capHolds: baselineHolds.filter((hold) => !stale(hold)) }
                : {}),
              ...(baseline.totals ? { totals: adjustTotals(baseline.totals, baselineRemoved) } : {}),
            },
          }
        : {}),
    };
  }
  return { financial: { ...financial, teams: nextTeams }, dropped };
}

export type ContractCorrectionChange = {
  team: string;
  playerId: string;
  capHitChange: number;
  guaranteeChange: number;
};

const ROSTER_LISTS = ['players', 'roster', 'activeContracts'] as const;
const entryPlayerId = (entry: JsonObject) =>
  String(entry.player_id ?? entry.playerId ?? entry.id ?? '');

/**
 * Applies the pending contract corrections to every copy of the contract in
 * the team books (players, roster, activeContracts, and the baseline's), and
 * moves the team's totals by the change in the current Season's cap hit
 * (capHit, totalSalary, capSpace and apron room) and, where the total is the
 * roster's sum, its guarantee. A correction that matches no rostered
 * contract, or whose copies disagree, stops the build; so does one that would
 * move a team across the tax line or an apron, whose flags it does not reset.
 */
export function withContractCorrections(
  financial: JsonObject,
  corrections: readonly ContractCorrection[]
): { financial: JsonObject; changes: ContractCorrectionChange[] } {
  corrections = correctionsFor(corrections, 'team-books');
  if (!corrections.length) return { financial, changes: [] };
  const seasonId = String(financial.seasonId);
  const teams = financial.teams as Record<string, JsonObject>;
  const changes: ContractCorrectionChange[] = [];
  const currentRow = (contract: unknown) =>
    ((contract as JsonObject | null)?.salariesByYear as JsonObject[] | undefined)?.find(
      (row) => row.season === seasonId
    );
  const amount = (row: JsonObject | undefined, field: string) =>
    typeof row?.[field] === 'number' ? (row[field] as number) : 0;

  const correctList = (list: unknown) =>
    Array.isArray(list)
      ? (list as JsonObject[]).map((entry) => {
          const playerId = entryPlayerId(entry);
          let next = entry;
          for (const path of ['contract', 'futureContract'] as const) {
            const own = corrections.filter(
              (correction) => correction.playerId === playerId && correction.contractPath === path
            );
            if (!own.length || !entry[path]) continue;
            const corrected = applyContractCorrections(entry[path], playerId, path, own);
            if (corrected !== entry[path]) next = { ...next, [path]: corrected };
          }
          return next;
        })
      : list;

  // Every copy of a contract in a team's books must be in the same state, so
  // the totals move once, by the change the copies share.
  for (const [code, team] of Object.entries(teams)) {
    const baseline = team.baseline as JsonObject | undefined;
    const copies = [
      ...ROSTER_LISTS.flatMap((key) => (Array.isArray(team[key]) ? (team[key] as JsonObject[]) : [])),
      ...(Array.isArray(baseline?.roster) ? (baseline!.roster as unknown[]) : []).filter(
        (entry): entry is JsonObject => !!entry && typeof entry === 'object'
      ),
    ];
    for (const correction of corrections) {
      const states = new Set(
        copies
          .filter((entry) => entryPlayerId(entry) === correction.playerId && entry[correction.contractPath])
          .map((entry) => contractCorrectionState(entry[correction.contractPath], correction))
      );
      if (states.has('conflict') || states.size > 1)
        throw new Error(
          `The copies of ${correction.playerId}'s contract in ${code}'s books disagree with its correction.`
        );
    }
  }

  const nextTeams: Record<string, JsonObject> = {};
  for (const [code, team] of Object.entries(teams)) {
    const players = (team.players as JsonObject[] | undefined) ?? [];
    const correctedPlayers = correctList(players) as JsonObject[];
    let capHitChange = 0;
    let guaranteeChange = 0;
    players.forEach((before, index) => {
      if (before === correctedPlayers[index]) return;
      const was = currentRow(before.contract);
      const now = currentRow(correctedPlayers[index].contract);
      const cap = amount(now, 'capHit') - amount(was, 'capHit');
      const guarantee = amount(now, 'guaranteedAmount') - amount(was, 'guaranteedAmount');
      capHitChange += cap;
      guaranteeChange += guarantee;
      changes.push({
        team: code,
        playerId: entryPlayerId(before),
        capHitChange: cap,
        guaranteeChange: guarantee,
      });
    });
    // A Contract type corrected to or from Two-Way moves the team's counts,
    // when they are the roster's own counts.
    const twoWays = (list: JsonObject[]) =>
      list.filter((player) =>
        /^two[- ]?way$/i.test(String((player.contract as JsonObject | null)?.contractType ?? ''))
      ).length;
    const twoWaysBefore = twoWays(players);
    const twoWaysAfter = twoWays(correctedPlayers);
    const rosterGuarantee = players.reduce(
      (sum, player) => sum + amount(currentRow(player.contract), 'guaranteedAmount'),
      0
    );
    const adjustTotals = (totals: unknown) => {
      if (!totals || typeof totals !== 'object') return totals;
      if (capHitChange === 0 && guaranteeChange === 0 && twoWaysAfter === twoWaysBefore)
        return totals;
      const next = { ...(totals as JsonObject) };
      const add = (field: string, change: number) => {
        if (typeof next[field] === 'number') next[field] = (next[field] as number) + change;
      };
      const capHit = Number(next.capHit);
      for (const line of ['luxuryTaxLine', 'firstApron', 'secondApron'])
        if (
          typeof next[line] === 'number' &&
          capHit >= (next[line] as number) !== capHit + capHitChange >= (next[line] as number)
        )
          throw new Error(`A contract correction moves ${code} across its ${line}; its flags need review.`);
      add('capHit', capHitChange);
      add('totalSalary', capHitChange);
      add('capSpace', -capHitChange);
      add('firstApronRoom', -capHitChange);
      add('secondApronRoom', -capHitChange);
      if (next.guaranteedSalary === rosterGuarantee) add('guaranteedSalary', guaranteeChange);
      if (
        twoWaysAfter !== twoWaysBefore &&
        next.twoWayContracts === twoWaysBefore &&
        next.rosterCount === players.length - twoWaysBefore
      ) {
        next.twoWayContracts = twoWaysAfter;
        next.rosterCount = players.length - twoWaysAfter;
      }
      return next;
    };
    const baseline = team.baseline as JsonObject | undefined;
    const nextTeam: JsonObject = { ...team };
    for (const key of ROSTER_LISTS) if (key in team) nextTeam[key] = correctList(team[key]);
    if (team.totals) nextTeam.totals = adjustTotals(team.totals);
    if (baseline)
      nextTeam.baseline = {
        ...baseline,
        ...(Array.isArray(baseline.roster) ? { roster: correctList(baseline.roster) } : {}),
        ...(baseline.totals ? { totals: adjustTotals(baseline.totals) } : {}),
      };
    nextTeams[code] = nextTeam;
  }
  // Every correction must name a rostered contract (pending or already shown).
  for (const correction of corrections) {
    const found = Object.values(teams).some((team) =>
      ((team.players as JsonObject[] | undefined) ?? []).some(
        (entry) => entryPlayerId(entry) === correction.playerId && entry[correction.contractPath]
      )
    );
    if (!found)
      throw new Error(
        `Contract correction for ${correction.playerId} (${correction.contractPath}) matches no rostered contract.`
      );
  }
  return { financial: { ...financial, teams: nextTeams }, changes };
}

/** All corrections, in a stable order. Key order is preserved. */
export function correctWorldFinancialPackage(
  financial: JsonObject,
  records: readonly YearsOfServiceRecord[],
  lastSeasonPlayers?: ReadonlySet<string>
): {
  financial: JsonObject;
  mleMoved: { team: string; slot: string; totalAmount: unknown }[];
  yearsOfServiceChanges: YearsOfServiceChange[];
  droppedCapHolds: DroppedCapHold[];
} {
  const { start, moved } = withCorrectedMleSlots({ financial });
  const { financial: corrected, changes } = withRosteredYearsOfService(
    start.financial as JsonObject,
    records
  );
  const { financial: withoutStale, dropped } = lastSeasonPlayers
    ? withoutStaleCapHolds(corrected, lastSeasonPlayers)
    : { financial: corrected, dropped: [] };
  return {
    financial: withoutStale,
    mleMoved: moved,
    yearsOfServiceChanges: changes,
    droppedCapHolds: dropped,
  };
}

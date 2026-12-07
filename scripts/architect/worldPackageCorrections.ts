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
 *
 * Only those things change. Every other byte of the package is kept.
 */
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

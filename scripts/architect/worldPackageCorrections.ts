/**
 * Corrections applied to the private World financial package so new saved
 * Worlds and the Sandbox start from the same facts:
 *
 *   - every team's Mid-Level in the slot its amount names (sandboxMleSlots.ts);
 *   - every rostered player's years of service from the years-of-service file
 *     (buildNbaYearsOfService.cli.ts), the one rule used for free agents too.
 *
 * Only those two things change. Every other byte of the package is kept.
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

/** Both corrections, in a stable order. Key order is preserved. */
export function correctWorldFinancialPackage(
  financial: JsonObject,
  records: readonly YearsOfServiceRecord[]
): {
  financial: JsonObject;
  mleMoved: { team: string; slot: string; totalAmount: unknown }[];
  yearsOfServiceChanges: YearsOfServiceChange[];
} {
  const { start, moved } = withCorrectedMleSlots({ financial });
  const { financial: corrected, changes } = withRosteredYearsOfService(
    start.financial as JsonObject,
    records
  );
  return { financial: corrected, mleMoved: moved, yearsOfServiceChanges: changes };
}

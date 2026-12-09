/**
 * FILE: src/features/architect/utils/governedCapHoldNeedsInput.ts
 * PURPOSE: One rule, shared by every salary surface, for when a Season's
 *          Team Salary is "Needs input" because a cap hold has no governed
 *          amount yet. The Full Cap Table applies the same rule
 *          (useGovernedCapHoldResolution); the header, Cap Sheet and League
 *          View use this so none of them shows a total the Full Cap Table
 *          refuses.
 *
 * In a saved World or Sandbox, a cap hold for the plan's own Salary Cap Year
 * (or earlier) counts only through its rights history. When that history
 * cannot give an amount (for example the Average Player Salary is not
 * published, or the rights were not built), the Season's Team Salary needs
 * input. Later Seasons' holds are projections and are not checked here.
 */
import { resolveFreeAgentRights } from '@/features/architect/utils/freeAgentRights';
import {
  isDateOnly,
  isDateOnlyWithinSalaryCapYear,
  isWithinSalaryCapYear,
  isZonedDateTime,
  salaryCapYearWindow,
} from '@/features/architect/utils/governedSeason';
import { salaryCapYearOfDate } from '@/features/architect/utils/governedSeason/regularSeasonCalendar';
import type { RightsEventLedgerPayload } from '@/schemas/rightsEventLedger';

export type GovernedHoldContext = {
  worldId: string;
  teamId: string;
  asOfDate: string | null;
  worldVersion: number | null;
};

type HoldLike = {
  playerId?: string | number | null;
  playerName?: string | null;
  season?: string | null;
  type?: string | null;
  isSigned?: boolean | null;
};

export type GovernedHoldNeedsInput = {
  playerId: string;
  playerName: string | null;
  reason: string;
};

const seasonEndYear = (season: unknown): number | null => {
  if (typeof season !== 'string') return null;
  const match = season.trim().match(/^(\d{4})-(\d{2})$/);
  return match ? Number(match[1]) + 1 : null;
};

const projectionDate = (
  asOfDate: string | null,
  salaryCapYear: number
): string | null => {
  if (
    asOfDate &&
    ((isDateOnly(asOfDate) &&
      isDateOnlyWithinSalaryCapYear(asOfDate, salaryCapYear)) ||
      (isZonedDateTime(asOfDate) &&
        isWithinSalaryCapYear(asOfDate, salaryCapYear)))
  ) {
    return asOfDate;
  }
  return salaryCapYearWindow(salaryCapYear)?.from.slice(0, 10) ?? null;
};

/**
 * The cap holds that make `year`'s Team Salary "Needs input", or an empty
 * list when the year's total can be shown.
 */
export function governedCapHoldsNeedingInput(
  team:
    | {
        capHolds?: readonly unknown[] | null;
        rightsLedger?: RightsEventLedgerPayload | null;
      }
    | null
    | undefined,
  context: GovernedHoldContext | null,
  year: number,
  fallbackPlanYear: number = year
): GovernedHoldNeedsInput[] {
  if (!team || !context) return [];
  const planSalaryCapYear = context.asOfDate
    ? salaryCapYearOfDate(context.asOfDate)
    : fallbackPlanYear;
  if (year > planSalaryCapYear) return [];

  const needs: GovernedHoldNeedsInput[] = [];
  for (const raw of team.capHolds ?? []) {
    const hold = raw as HoldLike;
    if (!hold || hold.isSigned) continue;
    const holdYear = seasonEndYear(hold.season);
    if (holdYear !== year) continue;
    const playerId = String(hold.playerId ?? '');
    const rights = resolveFreeAgentRights(null, {
      activeSeasonStartYear: year - 1,
      holdType: hold.type,
      holdSeasonStartYear: holdYear - 1,
      governedRights: {
        ledger: team.rightsLedger,
        worldId: context.worldId,
        teamId: context.teamId,
        playerId,
        asOfDate: projectionDate(context.asOfDate, holdYear),
        salaryCapYear: holdYear,
        worldVersion: context.worldVersion,
      },
    } as Parameters<typeof resolveFreeAgentRights>[1]);
    if (
      rights.projectionStatus !== 'available' &&
      rights.projectionStatus !== 'renounced'
    ) {
      needs.push({
        playerId,
        playerName: hold.playerName ?? null,
        reason: rights.unavailableReasons[0] || 'Rights unavailable',
      });
    }
  }
  return needs;
}

/** Plain sentence for a "Needs input" Team Salary. */
export function describeCapHoldsNeedingInput(
  needs: readonly GovernedHoldNeedsInput[]
): string {
  const names = needs.map((n) => n.playerName || n.playerId);
  const who =
    names.length <= 2
      ? names.join(' and ')
      : `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
  return `Team Salary needs input: the cap hold for ${who} has no confirmed amount yet.`;
}

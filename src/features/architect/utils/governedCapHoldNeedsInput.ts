/**
 * FILE: src/features/architect/utils/governedCapHoldNeedsInput.ts
 * PURPOSE: One rule, shared by every salary surface, for when a Season's
 *          Team Salary is "Needs input" because a cap hold has no governed
 *          amount yet. The Full Cap Table applies the same rule
 *          (useGovernedCapHoldResolution); the header, Cap Sheet and League
 *          View use this so none of them shows a total the Full Cap Table
 *          refuses. An estimate can be shown separately for an unchanged
 *          starting hold, without making the confirmed book available.
 *
 * In a saved World or Sandbox, a cap hold for the plan's own Salary Cap Year
 * (or earlier) counts only through its rights history. When that history
 * cannot give an amount (for example the Average Player Salary is not
 * published, or the rights were not built), the Season's Team Salary needs
 * input. Later Seasons' holds are projections and are not checked here.
 */
import type { ComputedTeamCapTotalsSnapshot } from './capTotals/computeTeamCapTotals';
import { RIGHTS_LEDGER_WORLD_VERSION } from '@/schemas/rightsEventLedger';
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
  active?: boolean;
  amount?: number;
  governedContractEventId?: unknown;
  priorTeamOfferCeiling?: unknown;
};

export type GovernedHoldNeedsInput = {
  playerId: string;
  playerName: string | null;
  reason: string;
  reportedAmount?: number;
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
        baseline?: unknown;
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

  // A reported amount is useful for planning even when the underlying
  // rights cannot be verified. Require an unchanged, same-team starting
  // hold. Never use an edited amount or an option-decline ceiling.
  const baseline = team.baseline as {
    teamCode?: string;
    season?: string;
    capHolds?: HoldLike[];
  } | null;
  const season = `${year - 1}-${String(year).slice(-2)}`;
  const startingHolds =
    context.worldVersion === RIGHTS_LEDGER_WORLD_VERSION &&
    context.asOfDate && year === planSalaryCapYear &&
    projectionDate(context.asOfDate, year) === context.asOfDate &&
    baseline?.teamCode === context.teamId && baseline?.season === season &&
    Array.isArray(baseline.capHolds) ? baseline.capHolds : [];
  let holdsAgree = true;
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
    // The snapshot uses the stored amounts. Don't quote it as an estimate
    // if that would contradict a verified row or count a renounced hold.
    if (hold.active !== false && (
      rights.projectionStatus === 'renounced' ||
      (rights.projectionStatus === 'available' && rights.capHoldAmount !== hold.amount)
    )) holdsAgree = false;
    if (
      rights.projectionStatus !== 'available' &&
      rights.projectionStatus !== 'renounced'
    ) {
      const matches = startingHolds.filter((item) =>
        item?.playerId === playerId && item.season === season
      );
      const original = matches.length === 1 ? matches[0] : undefined;
      const reported = rights.projectionStatus === 'needs-input' &&
        playerId && hold.type === 'FA Cap Hold' && hold.season === season &&
        hold.active !== false && hold.governedContractEventId == null &&
        hold.priorTeamOfferCeiling == null && typeof hold.amount === 'number' &&
        Number.isSafeInteger(hold.amount) && hold.amount > 0 &&
        original?.type === hold.type && original.amount === hold.amount &&
        original.active !== false && !original.isSigned &&
        original.governedContractEventId == null && original.priorTeamOfferCeiling == null;
      needs.push({
        playerId,
        playerName: hold.playerName ?? null,
        ...(reported ? { reportedAmount: hold.amount } : {}),
        reason: rights.unavailableReasons[0] || 'Rights unavailable',
      });
    }
  }
  return holdsAgree ? needs : needs.map(({ playerId, playerName, reason }) =>
    ({ playerId, playerName, reason })
  );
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

/** Display only. The confirmed books, cap room and action gates stay unchanged. */
export function reportedCapEstimate(
  needs: readonly GovernedHoldNeedsInput[],
  totals: ComputedTeamCapTotalsSnapshot
) {
  if (
    !needs.length ||
    new Set(needs.map((hold) => hold.playerId)).size !== needs.length ||
    totals.teamSalary === null || totals.capSpace === null ||
    !Number.isFinite(totals.teamSalary) || !Number.isFinite(totals.capSpace) ||
    !Number.isFinite(totals.capHoldsTotal)
  ) return null;
  const holds: string[] = [];
  let reportedTotal = 0;
  for (const { playerId, playerName, reportedAmount } of needs) {
    if (reportedAmount === undefined) return null;
    reportedTotal += reportedAmount;
    holds.push(`${playerName || playerId} ($${reportedAmount.toLocaleString('en-US')})`);
  }
  if (reportedTotal > totals.capHoldsTotal) return null;
  const label = holds.length === 1 ? 'the reported cap hold' : 'reported cap holds';
  return {
    teamSalary: totals.teamSalary,
    capSpace: totals.capSpace,
    detail: `Estimates include ${label} for ${holds.join(', ')}. Moves requiring verified rights remain restricted.`,
  };
}

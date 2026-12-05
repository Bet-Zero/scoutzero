/**
 * Puts each team's Mid-Level Exception in the slot its amount names.
 *
 * Until December 2026 the team scraper stored every Mid-Level under `mle`
 * labeled "Non-Taxpayer", because the salary site's team page does not name
 * the type. The listed total does: each Salary Cap Year has one official
 * amount per type. The scraper now reads it (team-scrape/.../mleSlot.ts);
 * this applies the same rule to a start collected before that fix.
 *
 * Only the slot and label change. The amounts are the ones collected.
 */
import { mleSlotForAmount } from '../../team-scrape/team-data/scripts/mleSlot';

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function correctedExceptions(
  exceptions: JsonObject,
  season: string,
  where: string
): JsonObject {
  const mle = exceptions.mle;
  if (!isObject(mle)) return exceptions;
  const slot = mleSlotForAmount(season, mle.totalAmount as number);
  if (!slot) {
    throw new Error(
      `${where}: Mid-Level total ${String(mle.totalAmount)} matches no official ${season} MLE amount`
    );
  }
  if (slot.slot === 'mle') return { ...exceptions, mle: { ...mle, type: slot.type } };
  if (exceptions[slot.slot] != null) {
    throw new Error(`${where}: ${slot.slot} is already set alongside the Mid-Level`);
  }
  const { mle: _moved, ...rest } = exceptions;
  return { ...rest, [slot.slot]: { ...mle, type: slot.type } };
}

/** Returns the start with every team's Mid-Level in its named slot, and what moved. */
export function withCorrectedMleSlots(start: JsonObject): {
  start: JsonObject;
  moved: { team: string; slot: string; totalAmount: unknown }[];
} {
  const financial = start.financial as JsonObject;
  const season = String(financial.seasonId);
  const teams = financial.teams as Record<string, JsonObject>;
  const moved: { team: string; slot: string; totalAmount: unknown }[] = [];
  const nextTeams: Record<string, JsonObject> = {};
  for (const [code, team] of Object.entries(teams)) {
    const next: JsonObject = { ...team };
    if (isObject(team.exceptions)) {
      next.exceptions = correctedExceptions(team.exceptions, season, code);
      const slot = Object.keys(next.exceptions as JsonObject).find(
        (key) => key === 'taxpayerMle' || key === 'room'
      );
      if (slot && !(slot in team.exceptions)) {
        moved.push({
          team: code,
          slot,
          totalAmount: ((next.exceptions as JsonObject)[slot] as JsonObject).totalAmount,
        });
      }
    }
    if (isObject(team.baseline) && isObject(team.baseline.exceptions)) {
      next.baseline = {
        ...team.baseline,
        exceptions: correctedExceptions(team.baseline.exceptions, season, `${code} baseline`),
      };
    }
    nextTeams[code] = next;
  }
  return { start: { ...start, financial: { ...financial, teams: nextTeams } }, moved };
}

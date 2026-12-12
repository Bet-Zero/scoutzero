/**
 * CBA2-A04.5 trade-bonus waiver. In a trade other than an extend-and-trade
 * (which the Trade Machine does not offer), a Contract may be amended to
 * reduce an unearned trade bonus, including to zero. The reduced bonus is
 * then allocated and limited exactly like the stated one (CBA2-A04.3,
 * A04.22, A04.23, A04.9), so the receiving team takes on less Salary.
 */
import { toSeasonCode } from '@/features/architect/utils/seasonFormat';
import type { GovernedTradeSalaryBasis } from '@/schemas/governedTradeSalaryBasis';
import {
  TradeBonusWaiversZ,
  type TradeBonusWaiver,
} from '@/schemas/tradeBonusWaiver';
import { allocateTradeBonus } from './tradeBonusAllocation';

export const TRADE_BONUS_WAIVER_LEAF = 'CBA2-A04.5';

type WaiverResult =
  | { ok: true; basis: GovernedTradeSalaryBasis }
  | { ok: false; error: string };

/** The salary basis after the player gives up `waivedAmount` of his bonus. */
export function waiveTradeBonus(
  basis: GovernedTradeSalaryBasis | null | undefined,
  waivedAmount: number
): WaiverResult {
  const bonus = basis?.tradeBonus;
  if (
    !basis ||
    basis.status !== 'ready' ||
    !bonus ||
    basis.incomingSalary === null
  ) {
    return {
      ok: false,
      error: 'there is no payable trade bonus in this trade to waive.',
    };
  }
  if (bonus.waivedAmount !== undefined) {
    return { ok: false, error: 'the trade bonus is already waived.' };
  }
  if (!bonus.allocationWeights || bonus.tradeYearRoom === undefined) {
    return {
      ok: false,
      error:
        'the trade-bonus allocation is not recorded, so a waiver needs input.',
    };
  }
  if (!Number.isInteger(waivedAmount) || waivedAmount < 1) {
    return { ok: false, error: 'the waived amount must be whole dollars.' };
  }
  if (waivedAmount > bonus.statedBonus) {
    return {
      ok: false,
      error: `the waived amount is more than the $${bonus.statedBonus.toLocaleString('en-US')} trade bonus.`,
    };
  }
  const tradeSeason = toSeasonCode(basis.salaryCapYear);
  if (
    !tradeSeason ||
    !bonus.allocationWeights.some((row) => row.season === tradeSeason)
  ) {
    return { ok: false, error: 'the trade year is missing from the bonus.' };
  }
  const reduced = allocateTradeBonus(
    bonus.statedBonus - waivedAmount,
    bonus.allocationWeights,
    tradeSeason,
    bonus.tradeYearRoom
  );
  // The poison-pill average counts the bonus paid into its Seasons, so a
  // smaller bonus lowers it too (CBA2-A03.5).
  const pill = bonus.poisonPillBase;
  const poisonPillIncomingSalary =
    pill && basis.poisonPillIncomingSalary !== null
      ? Math.floor(
          (pill.total +
            reduced.allocations.reduce((sum, row) => sum + row.amount, 0)) /
            pill.seasons
        )
      : basis.poisonPillIncomingSalary;
  return {
    ok: true,
    basis: {
      ...basis,
      poisonPillIncomingSalary,
      incomingSalary:
        basis.incomingSalary -
        bonus.tradeYearAllocation +
        reduced.tradeYearAllocation,
      tradeBonus: { ...bonus, ...reduced, waivedAmount },
      canonLeafIds: [
        ...new Set([...basis.canonLeafIds, TRADE_BONUS_WAIVER_LEAF]),
      ],
      ...(basis.assumptionIds
        ? {
            assumptionIds: basis.assumptionIds.filter(
              (id) => id !== 'trade-bonus-not-waived'
            ),
          }
        : {}),
    },
  };
}

/** Valid waivers, or null when the list is malformed. */
export function parseTradeBonusWaivers(
  value: unknown
): TradeBonusWaiver[] | null {
  if (value === undefined || value === null) return [];
  const parsed = TradeBonusWaiversZ.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Applies a sending team's waiver to one of its traded players. Returns the
 * player unchanged when he has no waiver, or an error for a waiver that
 * cannot apply.
 */
export function applyTradeBonusWaiver<T extends Record<string, unknown>>(
  player: T,
  playerId: string | null,
  waivers: readonly TradeBonusWaiver[]
): { ok: true; player: T } | { ok: false; error: string } {
  const waiver = waivers.find((entry) => entry.playerId === playerId);
  if (!waiver) return { ok: true, player };
  const result = waiveTradeBonus(
    player.governedTradeSalaryBasis as GovernedTradeSalaryBasis | undefined,
    waiver.waivedAmount
  );
  if (!result.ok) return result;
  return {
    ok: true,
    player: { ...player, governedTradeSalaryBasis: result.basis },
  };
}

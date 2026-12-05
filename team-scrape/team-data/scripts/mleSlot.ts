/**
 * Which Mid-Level Exception a team holds, read from the amount the team page
 * lists.
 *
 * The salary site's team page shows one line, "Mid-Level: $X of $Y", without
 * naming the type. Each Salary Cap Year has exactly one official amount for
 * each type (Non-Taxpayer, Taxpayer and Room MLE), so the listed total names
 * the type. Only seasons whose amounts are official (`confirmed`) are used;
 * an amount that matches none of them returns null so the caller can stop
 * instead of guessing.
 */
import { capProjections } from '../../../src/features/architect/utils/capProjections';

export type MleSlot =
  | { slot: 'mle'; type: 'Non-Taxpayer' }
  | { slot: 'taxpayerMle'; type: 'Taxpayer' }
  | { slot: 'room'; type: 'Room' };

export function mleSlotForAmount(
  season: string,
  totalAmount: number | null | undefined
): MleSlot | null {
  const amounts = capProjections[season];
  if (!amounts?.confirmed || typeof totalAmount !== 'number' || totalAmount <= 0) {
    return null;
  }
  if (totalAmount === amounts.fullMLE) return { slot: 'mle', type: 'Non-Taxpayer' };
  if (totalAmount === amounts.taxpayerMLE) return { slot: 'taxpayerMle', type: 'Taxpayer' };
  if (totalAmount === amounts.roomMLE) return { slot: 'room', type: 'Room' };
  return null;
}

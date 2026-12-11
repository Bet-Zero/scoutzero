import { z } from 'zod';

/**
 * CBA2-A04.5: in connection with a trade, a player may agree to reduce his
 * unearned trade bonus, including to zero. `waivedAmount` is the part of the
 * stated bonus he gives up, in whole dollars.
 */
export const TradeBonusWaiverZ = z.strictObject({
  playerId: z.string().refine((value) => value.trim().length > 0, {
    message: 'must contain at least one non-whitespace character',
  }),
  waivedAmount: z.number().int().positive(),
});

export const TradeBonusWaiversZ = z
  .array(TradeBonusWaiverZ)
  .refine(
    (waivers) =>
      new Set(waivers.map((waiver) => waiver.playerId)).size === waivers.length,
    { message: 'a player may have only one trade-bonus waiver' }
  );

export type TradeBonusWaiver = z.infer<typeof TradeBonusWaiverZ>;

/**
 * FILE: src/features/architect/data/rookieScale.ts
 * PURPOSE: Canonical source for Rookie Scale Slot amounts.
 *          Provides 100% scale values for validation enforcement.
 * OWNERSHIP: Feature: architect/cap-sheet
 *
 * HISTORY:
 *  - 2026-01-18: Created for Phase 11 (Rookie Scale Enforcement)
 *  - 2026-01-18: Fixed syntax error in number literals and removed duplicate definition.
 */

// ============================================================================
// CONSTANTS
// ============================================================================

export const ROOKIE_SCALE_MIN_PCT = 0.8; // 80%
export const ROOKIE_SCALE_MAX_PCT = 1.2; // 120%
export const ROOKIE_SCALE_TOLERANCE = 1; // $1 tolerance for rounding differences

// ============================================================================
// DATA TABLES (100% amounts)
// ============================================================================

/**
 * 2024-25 Rookie Scale (100% Values)
 * Derived from HoopsRumors/RealGM 120% reported figures / 1.2
 */
const ROOKIE_SCALE_2024_25: Record<number, number> = {
  1: 10_474_200,
  2: 9_371_400,
  3: 8_677_000,
  4: 8_067_200,
  5: 7_399_800,
  6: 6_790_000,
  7: 6_181_100,
  8: 5_656_000,
  9: 5_198_900,
  10: 4_952_200,
  11: 4_706_300,
  12: 4_461_000,
  13: 4_215_100,
  14: 4_043_100,
  15: 3_871_900,
  16: 3_700_000,
  17: 3_527_900,
  18: 3_355_800,
  19: 3_183_700,
  20: 3_011_600,
  21: 2_839_500,
  22: 2_667_400,
  23: 2_495_300,
  24: 2_323_200,
  25: 2_237_100,
  26: 2_151_000,
  27: 2_064_900,
  28: 1_978_800,
  29: 1_892_700,
  30: 1_806_700,
};

export const ROOKIE_SCALE_BY_SEASON: Record<string, Record<number, number>> = {
  '2024-25': ROOKIE_SCALE_2024_25,
};

/**
 * Get 100% Rookie Scale amount for a specific slot and season.
 */
export function getRookieScaleAmount({
  seasonKey,
  pick,
}: {
  seasonKey: string;
  pick: number;
}): number | null {
  const table = ROOKIE_SCALE_BY_SEASON[seasonKey];
  if (!table) return null;
  return table[pick] || null;
}

/**
 * 120% of each first-round slot's 2026-27 Rookie Scale Amount for the 2023
 * draft class (its fourth Season), the most a 2023 Rookie Scale Contract may
 * pay that Season. Collected from the published 2023-24 rookie scale table
 * (hoopsrumors.com, July 2023, from RealGM data); it matches the CBA's
 * Exhibit B Baseline Rookie Salary Scale raised by the 2023-24 Salary Cap
 * increase, with the 4th Year Option percentage (CBA Article I §1(iii)).
 * Used for the Rookie Scale trade-bonus limit (CBA2-A04.4).
 */
const ROOKIE_SCALE_120_2023_CLASS_2026_27: Record<number, number> = {
  1: 16_868_246,
  2: 15_104_626,
  3: 13_585_523,
  4: 12_258_609,
  5: 11_117_925,
  6: 10_106_315,
  7: 9_240_012,
  8: 8_478_541,
  9: 7_805_900,
  10: 7_420_806,
  11: 7_337_938,
  12: 7_239_130,
  13: 7_131_510,
  14: 7_021_895,
  15: 6_904_203,
  16: 6_563_925,
  17: 6_243_287,
  18: 5_939_141,
  19: 5_679_458,
  20: 5_458_310,
  21: 5_414_034,
  22: 5_366_911,
  23: 5_315_004,
  24: 5_259_383,
  25: 5_198_983,
  26: 5_031_668,
  27: 4_890_067,
  28: 4_862_237,
  29: 4_826_931,
  30: 4_792_058,
};

/**
 * 120% of a first-round pick's Rookie Scale Amount for a Season, or null when
 * not collected. `draftYear` is the year of the player's Draft (his Rookie
 * Scale Contract starts that Salary Cap Year).
 */
export function rookieScaleMaximumFor({
  draftYear,
  pick,
  season,
}: {
  draftYear: number;
  pick: number;
  season: string;
}): number | null {
  if (draftYear === 2023 && season === '2026-27') {
    return ROOKIE_SCALE_120_2023_CLASS_2026_27[pick] ?? null;
  }
  return null;
}

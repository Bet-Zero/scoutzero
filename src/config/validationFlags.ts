/**
 * Validation flag configuration for the trade machine
 * Controls which validations are active and their enforcement level
 *
 * Enforcement levels:
 * - 'error': Rule violation blocks the trade
 * - 'warn': Rule violation shows warning but allows trade
 * - 'off': Rule validation is disabled
 */

export type ValidationEnforcement = 'error' | 'warn' | 'off';
export type ValidationToggle = 'on' | 'off';
export type CbaRulesYear = '2017' | '2023';

export type MoratoriumWindow = {
  startMonth: number;
  startDay: number;
  endMonth: number;
  endDay: number;
};

export type ValidationFlags = {
  rosterEnforcement: ValidationEnforcement;
  twoWayRoster: ValidationEnforcement;
  timingEnforcement: ValidationEnforcement;
  reAcquisition: ValidationEnforcement;
  moratorium: MoratoriumWindow;
  consent: ValidationEnforcement;
  seasonalCash: ValidationEnforcement;
  eligibility: ValidationEnforcement;
  hardCap: ValidationEnforcement;
  secondApron: ValidationEnforcement;
  salaryMatching: ValidationEnforcement;
  stepienRule: ValidationEnforcement;
  frozenPicks: ValidationEnforcement;
  faExceptionTrade: ValidationToggle;
  faExceptionEligible: unknown[] | undefined;
  faExceptionAutoSelect: boolean;
  aggregation: ValidationEnforcement;
  cbaYear: CbaRulesYear;
};

export type ValidationFlagName = keyof ValidationFlags;
export type ValidationFlagValue = ValidationFlags[ValidationFlagName];

/**
 * Validation flags for different trade rules
 * This allows toggling validation rules and setting enforcement levels
 */
export const validationFlags: ValidationFlags = {
  // Team roster validation
  // In the current Regular Season the post-state validator applies the list
  // bounds as rules for every trade, Sandbox or saved World: more than 15
  // Standard players or fewer than 12 blocks (CBA2-A09.1, CBA2-R06.8,
  // CBA2-R06.10); 12 or 13 is a lawful temporary shortage and warns. This
  // 'warn' level covers the remaining dates and the Trade Machine projection
  // (checkRosterCounts), whose result Apply re-checks.
  rosterEnforcement: 'warn',
  twoWayRoster: 'error', // Two-way contract limits (still blocking)

  // Timing & date-based validations
  // These legacy calendar heuristics only warn. The governed trade salary
  // basis owns the blocking timing rules on the official calendar: signing
  // bars, the deadline and last-Season bars (CBA2-L03.14 to CBA2-L03.18).
  // Known gap: nothing yet blocks the July Moratorium (CBA2-L03.15). Only
  // Season Advance reaches it (a World lands on July 1 of the new Salary Cap
  // Year), and that workflow is post-V1 (V1 contract W11). The bar must land
  // with it, together with the synthetic draft-review worlds that trade on
  // July 1 today.
  timingEnforcement: 'warn',
  reAcquisition: 'error', // Player re-acquisition rules
  moratorium: { startMonth: 6, startDay: 1, endMonth: 6, endDay: 6 }, // July 1-6 (0-based month)

  // Player consent rules
  consent: 'error', // No-trade clauses and Bird rights veto

  // Financial restrictions
  // Not read by any validator: the governed cash ledger blocks trade cash
  // over the annual limits (CBA2-A08.1, CBA2-A08.2).
  seasonalCash: 'warn',
  eligibility: 'error', // Player eligibility (trade restrictions, etc.)

  // Salary cap and apron rules
  hardCap: 'error', // Hard cap at first apron
  secondApron: 'error', // Second apron restrictions
  salaryMatching: 'error', // Salary matching rules

  // Draft pick restrictions
  stepienRule: 'error', // No consecutive future first round picks
  frozenPicks: 'error', // Picks already committed in prior trades

  // Special exceptions
  faExceptionTrade: 'on', // Allow using FA exceptions in trades
  faExceptionEligible: undefined, // Teams eligible for FA exceptions
  faExceptionAutoSelect: true, // Auto-select FA exceptions when eligible

  // Aggregation rules
  aggregation: 'error', // Combining recently acquired players

  // Rule collections for CBA years
  cbaYear: '2023', // '2023' = current CBA, '2017' = previous CBA rules
};

/**
 * Get validation flag value with fallback
 *
 * @param {string} flagName - The flag to retrieve
 * @param {ValidationFlagValue} defaultValue - Default value if flag is undefined
 * @returns {ValidationFlagValue} The flag value or default
 */
export function getValidationFlag(
  flagName: string,
  defaultValue: ValidationFlagValue = 'error'
): ValidationFlagValue {
  const typedFlagName = flagName as ValidationFlagName;
  return validationFlags[typedFlagName] !== undefined
    ? validationFlags[typedFlagName]
    : defaultValue;
}

/**
 * Check if a validation rule should block a trade
 *
 * @param {string} flagName - The validation flag to check
 * @returns {boolean} True if the rule should block trade
 */
export function shouldBlockTrade(flagName: string): boolean {
  return getValidationFlag(flagName) === 'error';
}

/**
 * Check if a validation rule should only warn
 *
 * @param {string} flagName - The validation flag to check
 * @returns {boolean} True if the rule should warn but not block
 */
export function shouldWarnOnly(flagName: string): boolean {
  return getValidationFlag(flagName) === 'warn';
}

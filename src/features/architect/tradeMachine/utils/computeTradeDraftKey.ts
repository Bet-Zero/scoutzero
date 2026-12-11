/**
 * FILE: computeTradeDraftKey.ts
 * PURPOSE: Compute a deterministic key for the current trade draft configuration.
 *          Used to determine if validation result is "current" for the active trade setup.
 * OWNERSHIP: Trade Machine Team
 * HISTORY:
 *   - Jan 2026: Created for stale validation state fix
 *   - Jan 2026: Updated to use canonical pick IDs (Phase 1 - SSOT)
 *   - Feb 2026: Phase 14.2 - Removed picksOut, now uses entitlementsOut only
 *   - Mar 2026: E77 - Migrated authoritative implementation to TypeScript
 */

import type { TradeSalaryMatchingElection } from '@/schemas/tradeSalaryMatchingPath';

type UnknownRecord = Record<string, unknown>;

interface TradeDraftPlayerLike extends UnknownRecord {
  id?: string | number | null;
  player_id?: string | number | null;
}

interface TradeDraftEntitlementLike extends UnknownRecord {
  draftKey?: string | null;
  id?: string | number | null;
  entitlementId?: string | number | null;
}

interface TradeDraftTeamLike extends UnknownRecord {
  team?: (UnknownRecord & { id?: string | number | null }) | null;
  sends?: TradeDraftPlayerLike[] | null;
  entitlementsOut?: TradeDraftEntitlementLike[] | null;
  salaryMatchingElection?: TradeSalaryMatchingElection | null;
  cashSent?: number | null;
  cashToTeamId?: string | null;
  tradeBonusWaivers?: Array<{ playerId: string; waivedAmount: number }> | null;
}

interface TradeDraftKeyParams {
  yearKey: number | string | null;
  teams?: TradeDraftTeamLike[];
  /** The scenario date the trade is evaluated on; moving it makes a verdict stale. */
  asOfDate?: string | null;
}

/**
 * Computes a deterministic "draft key" that represents the current trade configuration.
 *
 * This key is used to ensure validation state is only shown as "Validated"
 * when the result matches the current trade draft. If the trade configuration
 * changes (teams, players, entitlements), the key changes, invalidating stale results.
 *
 * @param {Object} params - Trade configuration
 * @param {number|string} params.yearKey - Season year key (e.g., 2025)
 * @param {Array} params.teams - Array of team objects from trade machine state
 * @returns {string} Deterministic key representing current draft configuration
 */
export function computeTradeDraftKey({
  yearKey,
  teams = [],
  asOfDate = null,
}: TradeDraftKeyParams) {
  // Build a stable key from trade configuration
  // Phase 14.2: Format changed to use entitlementsOut instead of picksOut
  // Format: "yearKey|team1Id:player1,player2:ent1,ent2|team2Id:..."

  const teamParts = teams
    .filter((t) => t.team) // Only include selected teams
    .map((t) => {
      const teamId = t.team?.id || 'unknown';

      // Sort player IDs for deterministic ordering
      const playerIds = (t.sends || [])
        .map((p) => p.id || p.player_id || 'unknown')
        .sort()
        .join(',');

      // Phase 14.2: Use entitlement IDs instead of pick IDs
      const entitlementIds = (t.entitlementsOut || [])
        .map((e) => e.draftKey || e.id || e.entitlementId || 'unknown')
        .sort()
        .join(',');

      const salaryPath = JSON.stringify(
        t.salaryMatchingElection === undefined
          ? { state: 'missing' }
          : t.salaryMatchingElection === null
            ? { state: 'null' }
            : {
                state: 'value',
                version: t.salaryMatchingElection.version,
                path: t.salaryMatchingElection.path,
                ...(t.salaryMatchingElection.minimumExceptionPlayerIds?.length
                  ? {
                      minimumExceptionPlayerIds: [
                        ...t.salaryMatchingElection.minimumExceptionPlayerIds,
                      ].sort(),
                    }
                  : {}),
                postAssignmentApronTeamSalary:
                  t.salaryMatchingElection.postAssignmentApronTeamSalary,
                tradedPlayerPreTradeSalaries: Object.fromEntries(
                  Object.entries(
                    t.salaryMatchingElection.tradedPlayerPreTradeSalaries
                  ).sort(([first], [second]) => first.localeCompare(second))
                ),
              }
      );
      const cashSent = t.cashSent ?? 0;
      const cashToTeamId = t.cashToTeamId ?? '';
      const cash =
        cashSent === 0 && cashToTeamId === ''
          ? ''
          : `:cash=${cashSent}:${cashToTeamId}`;

      const waivers = (t.tradeBonusWaivers ?? [])
        .map((waiver) => `${waiver.playerId}=${waiver.waivedAmount}`)
        .sort()
        .join(',');
      const bonusWaivers = waivers ? `:waive=${waivers}` : '';

      return `${teamId}:${playerIds}:${entitlementIds}:${salaryPath}${cash}${bonusWaivers}`;
    })
    .sort() // Sort team parts for consistency regardless of order
    .join('|');

  const datePart = asOfDate ? `@${asOfDate}` : '';
  return `${yearKey}${datePart}|${teamParts}`;
}

/**
 * Checks if the current trade draft matches the last validated configuration.
 *
 * @param {string} currentDraftKey - Current trade configuration key
 * @param {string|null} lastValidatedDraftKey - Key that was validated
 * @returns {boolean} True if validation is current for this draft
 */
export function isValidationCurrent(
  currentDraftKey: string,
  lastValidatedDraftKey: string | null
) {
  if (!lastValidatedDraftKey) return false;
  if (!currentDraftKey) return false;
  return currentDraftKey === lastValidatedDraftKey;
}

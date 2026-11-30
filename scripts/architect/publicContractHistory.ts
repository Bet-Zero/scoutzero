/**
 * The public contract history: each player's salary rows from the accepted
 * June 5, 2026 contract release, and nothing else. Trade timing reads these
 * rows as prior compensation for current-season Worlds and the Sandbox
 * (tradeSigningTiming.ts). The release itself carries source snapshots and
 * source names; this file carries neither, so the browser no longer needs it.
 */
import { createHash } from 'node:crypto';
import { canonicalStringify } from '../../src/features/architect/utils/contractSource/deterministicDigest';
import { verifyContractSourceRelease } from '../../src/features/architect/utils/contractSource/contractSourceRelease';
import { assertNoSourceTraces } from './publicSandboxStart';

export const PUBLIC_CONTRACT_HISTORY_ID = 'scoutzero-contract-history-2026-06-05-v1';

export type PublicContractHistory = {
  schemaVersion: 1;
  historyId: string;
  effectiveAt: string;
  contracts: { playerId: string; terms: { salaries: unknown[] } }[];
};

/** Verifies the accepted release, then keeps only player IDs and salary rows. */
export async function buildPublicContractHistory(
  releaseValue: unknown
): Promise<{ history: PublicContractHistory; text: string; sha256: string }> {
  const release = await verifyContractSourceRelease(releaseValue);
  const history: PublicContractHistory = {
    schemaVersion: 1,
    historyId: PUBLIC_CONTRACT_HISTORY_ID,
    effectiveAt: release.effectiveAt,
    contracts: release.records.map((record) => ({
      playerId: record.playerId,
      terms: { salaries: record.resultingState.terms.salaries },
    })),
  };
  assertNoSourceTraces(history, 'Public contract history');
  const text = canonicalStringify(history);
  return {
    history,
    text,
    sha256: `sha256:${createHash('sha256').update(text).digest('hex')}`,
  };
}

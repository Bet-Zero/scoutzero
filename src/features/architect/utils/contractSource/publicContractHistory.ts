/**
 * Prior compensation for trade timing: each player's salary rows from the
 * accepted June 5, 2026 contract release, published without source identity
 * (built by scripts/architect/buildPublicContractHistory.cli.ts). It replaces
 * the browser's download of that release, which also carries source snapshots.
 *
 * The app pins the file's SHA-256; a changed or truncated file is refused.
 */
import { ContractSalaryTermZ } from '@/schemas/governedContractState';
import type { GovernedContractState } from '@/schemas/governedContractState';
import { sha256Digest } from './deterministicDigest';

export const PUBLIC_CONTRACT_HISTORY_PIN = Object.freeze({
  historyId: 'scoutzero-contract-history-2026-06-05-v1',
  url: '/architect/contract-history/scoutzero-contract-history-2026-06-05-v1.json',
  sha256:
    'sha256:343422b1f9a80401d06fb85ee870be5f4e55b29cc342283ad1873c4351b526c5',
});

export type PublicContractHistoryPin = {
  historyId: string;
  url: string;
  sha256: string;
};

export type PublicContractHistory = {
  historyId: string;
  effectiveAt: string;
  contracts: readonly {
    playerId: string;
    terms: Pick<GovernedContractState['terms'], 'salaries'>;
  }[];
};

export class PublicContractHistoryError extends Error {}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Verifies the exact pinned bytes, then every salary row's shape. */
export async function parsePublicContractHistory(
  text: string,
  pin: PublicContractHistoryPin = PUBLIC_CONTRACT_HISTORY_PIN
): Promise<PublicContractHistory> {
  if ((await sha256Digest(text)) !== pin.sha256) {
    throw new PublicContractHistoryError(
      'The contract history does not match this version of the app.'
    );
  }
  const value: unknown = JSON.parse(text);
  if (
    !isRecord(value) ||
    value.schemaVersion !== 1 ||
    value.historyId !== pin.historyId ||
    typeof value.effectiveAt !== 'string' ||
    !Array.isArray(value.contracts)
  ) {
    throw new PublicContractHistoryError('The contract history is incomplete.');
  }
  const contracts = value.contracts.map((entry) => {
    if (
      !isRecord(entry) ||
      typeof entry.playerId !== 'string' ||
      !isRecord(entry.terms) ||
      !Array.isArray(entry.terms.salaries)
    ) {
      throw new PublicContractHistoryError('The contract history is incomplete.');
    }
    return {
      playerId: entry.playerId,
      terms: {
        salaries: entry.terms.salaries.map((row) =>
          ContractSalaryTermZ.parse(row)
        ),
      },
    };
  });
  return { historyId: value.historyId, effectiveAt: value.effectiveAt, contracts };
}

/** The same bound the full-release loader used. */
export const PUBLIC_CONTRACT_HISTORY_TIMEOUT_MS = 15_000;

let cached: Promise<PublicContractHistory> | null = null;
let loaderOverride: (() => Promise<PublicContractHistory>) | null = null;

/** Test harness injection; production callers never set this boundary. */
export function setPublicContractHistoryLoaderForTests(
  loader: (() => Promise<PublicContractHistory>) | null
): void {
  loaderOverride = loader;
  cached = null;
}

/** Fetches and verifies the pinned contract history once per page. */
export function loadPublicContractHistory(
  fetcher: typeof fetch = (input, init) => globalThis.fetch(input, init)
): Promise<PublicContractHistory> {
  if (loaderOverride) return loaderOverride();
  cached ??= (async () => {
    // Optional context: a stalled request gives up so callers fall back to
    // "history unavailable" instead of waiting on it.
    const controller = new AbortController();
    const timeoutId = globalThis.setTimeout(
      () => controller.abort(),
      PUBLIC_CONTRACT_HISTORY_TIMEOUT_MS
    );
    try {
      const response = await fetcher(PUBLIC_CONTRACT_HISTORY_PIN.url, {
        cache: 'force-cache',
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new PublicContractHistoryError(
          `The contract history could not be loaded (${response.status}).`
        );
      }
      return await parsePublicContractHistory(await response.text());
    } catch (error) {
      if (controller.signal.aborted) {
        throw new PublicContractHistoryError(
          `The contract history timed out after ${PUBLIC_CONTRACT_HISTORY_TIMEOUT_MS}ms.`
        );
      }
      throw error;
    } finally {
      globalThis.clearTimeout(timeoutId);
    }
  })();
  cached.catch(() => {
    cached = null;
  });
  return cached;
}

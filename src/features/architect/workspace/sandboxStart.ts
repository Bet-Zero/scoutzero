/**
 * The public Sandbox starting data: the same 2026-27 contracts, team finances
 * and draft picks a current World starts from, published without source
 * identity (built by scripts/architect/buildPublicSandboxStart.cli.ts, which
 * runs the full source check privately and proves World parity).
 *
 * The app pins the file's SHA-256: a changed, truncated or replaced file is
 * refused before anything is built from it.
 */
import type { TrustedContractRelease } from '../../../../functions/src/architect/contractBaselineDocuments';
import type {
  StartingDraftBaseline,
  StartingFinancialPackage,
} from '../../../../functions/src/architect/startingWorldDocuments';
import { sha256Digest } from '@/features/architect/utils/contractSource/deterministicDigest';

export type SandboxStartPin = {
  startId: string;
  url: string;
  sha256: string;
};

export const SANDBOX_START_PIN: SandboxStartPin = Object.freeze({
  startId: 'scoutzero-start-2026-11-14-v1',
  url: '/architect/sandbox-starts/scoutzero-start-2026-11-14-v1.json',
  sha256:
    'sha256:975db48797e668df1df9deaa1e3ba275e850101a09b11dd28868957662e292fe',
});

export type SandboxStart = {
  startId: string;
  effectiveAt: string;
  seasonId: string;
  release: TrustedContractRelease;
  simulation: StartingFinancialPackage;
  simulationDraft: StartingDraftBaseline;
};

export class SandboxStartError extends Error {}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The contract file's shape, as the starting-world builder reads it. */
function isTrustedContractRelease(
  value: unknown
): value is TrustedContractRelease {
  return (
    isRecord(value) &&
    typeof value.releaseId === 'string' &&
    typeof value.releaseVersion === 'number' &&
    typeof value.releaseDigest === 'string' &&
    typeof value.effectiveAt === 'string' &&
    typeof value.salaryCapYear === 'number' &&
    isRecord(value.source) &&
    isRecord(value.source.evidenceCatalog) &&
    Array.isArray(value.records) &&
    isRecord(value.coverage) &&
    Array.isArray(value.coverage.completeRecordIds) &&
    Array.isArray(value.coverage.needsInputRecordIds)
  );
}

/** Verifies the exact pinned bytes, then the inputs the builder needs. */
export async function parseSandboxStart(
  text: string,
  pin: SandboxStartPin = SANDBOX_START_PIN
): Promise<SandboxStart> {
  if ((await sha256Digest(text)) !== pin.sha256) {
    throw new SandboxStartError(
      'The Sandbox starting data does not match this version of the app.'
    );
  }
  const value: unknown = JSON.parse(text);
  if (
    !isRecord(value) ||
    value.schemaVersion !== 1 ||
    value.startId !== pin.startId ||
    typeof value.effectiveAt !== 'string' ||
    typeof value.seasonId !== 'string' ||
    !isTrustedContractRelease(value.contracts) ||
    !isRecord(value.financial) ||
    !isRecord(value.financial.teams) ||
    Object.keys(value.financial.teams).length !== 30 ||
    !isRecord(value.draft) ||
    !isRecord(value.draftMetadata)
  ) {
    throw new SandboxStartError('The Sandbox starting data is incomplete.');
  }
  // The pinned digest covers every byte; these shapes are the builder's own.
  return {
    startId: value.startId,
    effectiveAt: value.effectiveAt,
    seasonId: value.seasonId,
    release: value.contracts,
    simulation: {
      asOf: value.effectiveAt,
      seasonId: value.seasonId,
      teams: value.financial.teams as StartingFinancialPackage['teams'],
    },
    simulationDraft: {
      baseline: value.draft as StartingDraftBaseline['baseline'],
      metadata: value.draftMetadata,
    },
  };
}

let cached: Promise<SandboxStart> | null = null;

/** Fetches and verifies the pinned starting data once per page. */
export function loadSandboxStart(
  fetcher: typeof fetch = (input, init) => globalThis.fetch(input, init)
): Promise<SandboxStart> {
  cached ??= (async () => {
    const response = await fetcher(SANDBOX_START_PIN.url, {
      cache: 'force-cache',
    });
    if (!response.ok) {
      throw new SandboxStartError(
        `The Sandbox starting data could not be loaded (${response.status}).`
      );
    }
    return parseSandboxStart(await response.text());
  })();
  cached.catch(() => {
    cached = null;
  });
  return cached;
}

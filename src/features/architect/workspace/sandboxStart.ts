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
  startId: 'scoutzero-start-2026-11-14-v4',
  url: '/architect/sandbox-starts/scoutzero-start-2026-11-14-v4.json',
  sha256:
    'sha256:ad9b3046bb98ccfd79aea76cf170466555d0432b2fe94902861755dcd17ccb24',
});

/**
 * A player on no team's roster at the start: plain identity and bio facts.
 * Years of service comes from the years-of-service file, or null when unresolved.
 */
export type SandboxFreeAgent = {
  id: string;
  playerId: string;
  name: string;
  displayName: string;
  lastTeam: string | null;
  bio: {
    position: string | null;
    height: string | null;
    weight: string | null;
    birthdate: string | null;
    draftYear: string | null;
    draftRound: number | null;
    draftPick: number | null;
    draftedBy: string | null;
    yearsOfService: number | null;
  };
};

export type SandboxStart = {
  startId: string;
  effectiveAt: string;
  seasonId: string;
  release: TrustedContractRelease;
  simulation: StartingFinancialPackage;
  simulationDraft: StartingDraftBaseline;
  freeAgents: readonly SandboxFreeAgent[];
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

const stringOrNull = (value: unknown): value is string | null =>
  value === null || typeof value === 'string';
const intOrNull = (value: unknown): value is number | null =>
  value === null || (typeof value === 'number' && Number.isInteger(value));

function isSandboxFreeAgent(value: unknown): value is SandboxFreeAgent {
  if (!isRecord(value) || !isRecord(value.bio)) return false;
  const bio = value.bio;
  return (
    typeof value.id === 'string' &&
    value.playerId === value.id &&
    typeof value.name === 'string' &&
    typeof value.displayName === 'string' &&
    stringOrNull(value.lastTeam) &&
    stringOrNull(bio.position) &&
    stringOrNull(bio.height) &&
    stringOrNull(bio.weight) &&
    stringOrNull(bio.birthdate) &&
    stringOrNull(bio.draftYear) &&
    intOrNull(bio.draftRound) &&
    intOrNull(bio.draftPick) &&
    stringOrNull(bio.draftedBy) &&
    intOrNull(bio.yearsOfService)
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
    !isRecord(value.draftMetadata) ||
    !Array.isArray(value.freeAgents) ||
    !value.freeAgents.every(isSandboxFreeAgent)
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
    freeAgents: value.freeAgents,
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

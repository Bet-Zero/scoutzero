/**
 * The public Sandbox starting data: the same 2026-27 contracts, team finances
 * and draft picks a current World starts from, published without source
 * identity.
 *
 * The current start comes from the current starting snapshot
 * (functions/src/architect/startingSnapshots.ts), served by the site's own
 * server, so a new snapshot reaches fresh Sandboxes without a code change.
 * `SANDBOX_START_PIN` is the start bundled with the app: used only until a
 * snapshot is published or when the server cannot be reached.
 *
 * Every start is checked against its SHA-256 before anything is built from it.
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
  /** True for the start bundled with the app, used when no snapshot is reachable. */
  bundled?: boolean;
};

export const SANDBOX_START_PIN: SandboxStartPin = Object.freeze({
  startId: 'scoutzero-start-2026-11-14-v3',
  url: '/architect/sandbox-starts/scoutzero-start-2026-11-14-v3.json',
  sha256:
    'sha256:6878e2e555b17bea73a648976f90df0367d3251c18957b07f230d03c640293ba',
  bundled: true,
});

export const SANDBOX_START_ENDPOINT = '/api/architect/sandbox-start';
const START_ID = /^scoutzero-start-[0-9a-z-]{8,80}$/;
const SNAPSHOT_ID = /^\d{4}-\d{2}-\d{2}-[0-9a-f]{8,64}$/;

let currentPin: Promise<SandboxStartPin> | null = null;

/**
 * The start a new Sandbox uses: the current snapshot's, or the bundled one
 * when no snapshot is published or the server cannot be reached.
 */
export function currentSandboxStartPin(
  fetcher: typeof fetch = (input, init) => globalThis.fetch(input, init)
): Promise<SandboxStartPin> {
  currentPin ??= resolveSandboxStartPin(fetcher);
  return currentPin;
}

/** Uncached: asks the server once. */
export function resolveSandboxStartPin(
  fetcher: typeof fetch = (input, init) => globalThis.fetch(input, init)
): Promise<SandboxStartPin> {
  return (async () => {
    try {
      const response = await fetcher(SANDBOX_START_ENDPOINT, { cache: 'no-cache' });
      if (!response.ok) return SANDBOX_START_PIN;
      const body = (await response.json()) as Record<string, unknown>;
      if (
        typeof body.snapshotId !== 'string' ||
        !SNAPSHOT_ID.test(body.snapshotId) ||
        typeof body.startId !== 'string' ||
        !START_ID.test(body.startId) ||
        typeof body.startSha256 !== 'string' ||
        !/^sha256:[0-9a-f]{64}$/.test(body.startSha256)
      )
        return SANDBOX_START_PIN;
      return Object.freeze({
        startId: body.startId,
        url: `${SANDBOX_START_ENDPOINT}?snapshot=${body.snapshotId}`,
        sha256: body.startSha256,
      });
    } catch {
      return SANDBOX_START_PIN;
    }
  })();
}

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
  /** The start's SHA-256 ("sha256:<hex>"), recorded as the Sandbox's package pin. */
  sha256: string;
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
    sha256: pin.sha256,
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

const cached = new Map<string, Promise<SandboxStart>>();

/** Fetches and verifies one start once per page (default: the current one). */
export function loadSandboxStart(
  pin?: SandboxStartPin,
  fetcher: typeof fetch = (input, init) => globalThis.fetch(input, init)
): Promise<SandboxStart> {
  const load = async () => {
    const resolved = pin ?? (await currentSandboxStartPin(fetcher));
    let request = cached.get(resolved.startId);
    if (!request) {
      request = (async () => {
        const response = await fetcher(resolved.url, { cache: 'force-cache' });
        if (!response.ok) {
          throw new SandboxStartError(
            `The Sandbox starting data could not be loaded (${response.status}).`
          );
        }
        return parseSandboxStart(await response.text(), resolved);
      })();
      cached.set(resolved.startId, request);
      request.catch(() => cached.delete(resolved.startId));
    }
    return request;
  };
  return load();
}

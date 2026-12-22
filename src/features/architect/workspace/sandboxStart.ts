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

// Use the checkpoint's own starting version, not the date the GM has
// advanced to. An outage must never make a saved Sandbox look like new data.
export function bundledStartDate(sourceVersion?: string): string | null {
  if (!sourceVersion || sourceVersion !== SANDBOX_START_PIN.startId) return null;
  return sourceVersion.slice('scoutzero-start-'.length, 'scoutzero-start-'.length + 10);
}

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
      return publishedStartPin(await response.json()) ?? SANDBOX_START_PIN;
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

function publishedStartPin(value: unknown): SandboxStartPin | null {
  if (
    !isRecord(value) ||
    typeof value.snapshotId !== 'string' ||
    !SNAPSHOT_ID.test(value.snapshotId) ||
    typeof value.startId !== 'string' ||
    !START_ID.test(value.startId) ||
    typeof value.startSha256 !== 'string' ||
    !/^sha256:[0-9a-f]{64}$/.test(value.startSha256)
  ) return null;
  return Object.freeze({
    startId: value.startId,
    url: `${SANDBOX_START_ENDPOINT}?snapshot=${value.snapshotId}`,
    sha256: value.startSha256,
  });
}

export type WorldStartPin = SandboxStartPin & { effectiveAt: string };

/** Older Worlds have no public pin. A broken pin must never select a different start. */
export function worldStartPin(metadata: unknown): WorldStartPin | null {
  const baseline = isRecord(metadata) && metadata.simulationFinancialBaseline;
  if (!isRecord(baseline) || !('publicStart' in baseline)) return null;
  const start = baseline.publicStart;
  const pin = publishedStartPin(start);
  if (
    !pin ||
    !isRecord(start) ||
    pin.startId !== `scoutzero-start-${start.snapshotId}` ||
    typeof baseline.asOf !== 'string'
  ) throw new SandboxStartError('This World has an invalid starting snapshot.');
  return { ...pin, effectiveAt: baseline.asOf };
}

export async function loadWorldStart(
  pin: WorldStartPin,
  fetcher?: typeof fetch
): Promise<SandboxStart> {
  const start = await loadSandboxStart(pin, fetcher);
  if (start.effectiveAt !== pin.effectiveAt) {
    throw new SandboxStartError('The free agents do not match this World’s starting date.');
  }
  return start;
}

export async function loadWorldStartingFreeAgents(
  pin: WorldStartPin,
  fetcher?: typeof fetch
): Promise<readonly SandboxFreeAgent[]> {
  return (await loadWorldStart(pin, fetcher)).freeAgents;
}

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
    const key = `${resolved.startId}:${resolved.sha256}`;
    let request = cached.get(key);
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
      cached.set(key, request);
      request.catch(() => cached.delete(key));
    }
    return request;
  };
  return load();
}

/**
 * The public Sandbox starting data: the same 2026-27 inputs a current World
 * is built from (contracts, team finances, draft picks), cleaned of source
 * identity so it can be served to every visitor (owner decision, 2026-11-29).
 *
 * The full source check (rebuilding every contract from its retained source
 * snapshot) runs here, privately, on the pinned private package. The public
 * file carries only the cleaned results; the app pins its SHA-256.
 *
 * Cleaning: raw scraped copies, source snapshots, page URLs, scrape times and
 * agent fields are removed; source names in IDs and text are replaced with
 * neutral ones. The clean contract file gets its own digest over its clean
 * content, written into every record, and every record's state digest is
 * recomputed with the app's own function.
 */
import { createHash } from 'node:crypto';
import {
  canonicalStringify,
  deterministicStateDigest,
} from '../../src/features/architect/utils/contractSource/deterministicDigest';
import { verifyContractSourceRelease } from '../../src/features/architect/utils/contractSource/contractSourceRelease';
import { parseSimulationDraftBaseline } from '../../functions/src/architect/simulationDraftBaseline';
import {
  parseSimulationFinancialBaseline,
  simulationContractRelease,
} from '../../functions/src/architect/simulationFinancialBaseline';
import type { TrustedContractRelease } from '../../functions/src/architect/contractBaselineDocuments';

export const PUBLIC_SANDBOX_START_SCHEMA_VERSION = 1;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Keys whose values are raw source material, never needed by the rules. */
const DROPPED_KEYS = new Set([
  'original',
  'representation',
  'playerPageUrl',
  'teamPageUrl',
  'scrapedAt',
]);

/**
 * Anything left matching this is a source trace and fails the build: the
 * providers' names, common NBA data sites, URLs, scrape paths and wording.
 */
export const SOURCE_TRACE =
  /swish|scrap|https?:\/\/|www\.|player-scrape|_artifacts|realgm|spotrac|hoopshype|basketball[- ]reference|tankathon|prosportstransactions|ld ?sport|nbc ?sports|\bespn\b|nba\.com|source snapshot|upstream parser/i;

export function neutralReleaseId(privateReleaseId: string): string {
  const match = /^salaryswish-simulation-(\d{4}-\d{2}-\d{2})$/.exec(
    privateReleaseId
  );
  if (!match) throw new Error(`Unexpected release ID ${privateReleaseId}.`);
  return `scoutzero-start-${match[1]}`;
}

export function neutralString(
  value: string,
  releaseIds: { from: string; to: string },
  digests: { from: string; to: string } | null
): string {
  let next = value
    .split(releaseIds.from)
    .join(releaseIds.to)
    .replace(
      /^SalarySwish-derived retained scraper output is reproducible source evidence, not league certification\.$/,
      'Retained source output is reproducible source evidence, not league certification.'
    )
    .replace(
      /^(SIMULATION: \d{4}-\d{2} SIMULATION correction:) .* identify (a Second Apron hard cap after salary aggregation and Taxpayer MLE use);.*$/,
      '$1 public reports identify $2; not a certified source determination.'
    )
    .replace(
      /^private source snapshot (sha256:[0-9a-f]{64}) captured \S+$/,
      'retained source record $1'
    )
    .replace(/^SIMULATION: source snapshot hard-cap label/, 'SIMULATION: retained hard-cap label')
    .replace(/^The upstream parser /, 'The source record ')
    .replace(/realgm\.html/gi, 'pick-source')
    .replace(/realgm/gi, 'pick-source')
    .replace(/^SalarySwish$/, 'retained-source')
    .replace(/^salaryswish:/, 'sz:')
    .replace(/salaryswish-retained-contract/g, 'retained-contract');
  if (digests) next = next.split(digests.from).join(digests.to);
  return next;
}

/** Deep copy without raw source material, with neutral source names. */
function clean(
  value: Json,
  releaseIds: { from: string; to: string },
  digests: { from: string; to: string } | null
): Json {
  if (typeof value === 'string')
    return neutralString(value, releaseIds, digests);
  if (Array.isArray(value))
    return value.map((entry) => clean(entry, releaseIds, digests));
  if (!isObject(value)) return value;
  const out: JsonObject = {};
  for (const [key, entry] of Object.entries(value)) {
    if (DROPPED_KEYS.has(key)) continue;
    // The league document behind extension evidence: kept, with a neutral
    // provider and address (its retained copy and digest stay).
    if (key === 'source' && isObject(entry) && 'retainedArtifactPath' in entry) {
      out[key] = {
        ...(clean(entry, releaseIds, digests) as JsonObject),
        provider: 'league-office',
        sourceUrl: 'league-release',
      };
      continue;
    }
    // A team or player source block (provider + page): raw scrape metadata.
    if (key === 'source' && isObject(entry) && 'provider' in entry) continue;
    out[key] = clean(entry, releaseIds, digests);
  }
  return out;
}

export function assertNoSourceTraces(value: unknown, label: string): void {
  const text = JSON.stringify(value);
  const match = SOURCE_TRACE.exec(text);
  if (match) {
    const at = match.index;
    throw new Error(
      `${label} still carries a source trace near: ${text.slice(Math.max(0, at - 60), at + 60)}`
    );
  }
}

const sha256 = (text: string) =>
  `sha256:${createHash('sha256').update(text).digest('hex')}`;

type CleanRecord = JsonObject & {
  resultingState: JsonObject & { source: JsonObject };
};

/**
 * The clean contract file. Its digest covers its own clean content (with the
 * self-references blanked), then is written into every record's state.
 */
function cleanRelease(
  verified: JsonObject,
  releaseIds: { from: string; to: string }
): TrustedContractRelease {
  const base = clean(
    {
      releaseId: verified.releaseId,
      releaseVersion: verified.releaseVersion,
      releaseDigest: '',
      supersedes: verified.supersedes,
      effectiveAt: verified.effectiveAt,
      salaryCapYear: verified.salaryCapYear,
      source: {
        evidenceCatalog: (verified.source as JsonObject).evidenceCatalog,
      },
      records: verified.records,
      coverage: verified.coverage,
    },
    releaseIds,
    null
  ) as JsonObject & { records: CleanRecord[] };
  // Evidence in a record (extension, option RFA relevance) names the
  // release it came from, as the record does.
  const evidenceIdentities = (record: CleanRecord): JsonObject[] => {
    const found: JsonObject[] = [];
    const walk = (value: Json) => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (isObject(value))
        for (const [key, entry] of Object.entries(value)) {
          if (key === 'sourceIdentity' && isObject(entry) && 'releaseDigest' in entry) found.push(entry);
          else walk(entry);
        }
    };
    walk(record.resultingState.terms);
    return found;
  };
  for (const record of base.records) {
    record.resultingState.source.releaseDigest = '';
    for (const identity of evidenceIdentities(record)) identity.releaseDigest = '';
    delete record.resultingState.stateDigest;
  }
  const digest = sha256(canonicalStringify(base));
  base.releaseDigest = digest;
  for (const record of base.records) {
    const state = record.resultingState;
    state.source.releaseDigest = digest;
    for (const identity of evidenceIdentities(record)) identity.releaseDigest = digest;
    state.stateDigest = deterministicStateDigest(state);
  }
  return base as unknown as TrustedContractRelease;
}

export type PublicSandboxStart = {
  schemaVersion: typeof PUBLIC_SANDBOX_START_SCHEMA_VERSION;
  startId: string;
  effectiveAt: string;
  seasonId: string;
  contracts: TrustedContractRelease;
  financial: {
    classification: 'SIMULATION';
    asOf: string;
    seasonId: string;
    teams: Record<string, Record<string, unknown>>;
  };
  draft: Record<string, unknown>;
  draftMetadata: Record<string, unknown>;
};

export async function buildPublicSandboxStart(args: {
  financialBytes: Buffer;
  draftBytes: Buffer;
}): Promise<{
  start: PublicSandboxStart;
  text: string;
  sha256: string;
  privateInputs: {
    release: TrustedContractRelease;
    teams: Record<string, Record<string, unknown>>;
    asOf: string;
    seasonId: string;
    draft: ReturnType<typeof parseSimulationDraftBaseline>;
  };
}> {
  // 1. Private checks, exactly as World creation runs them.
  const pkg = parseSimulationFinancialBaseline(args.financialBytes);
  const trusted = simulationContractRelease(pkg);
  const descriptor = (pkg as unknown as { contractRelease: { artifact: string; descriptor: JsonObject } })
    .contractRelease;
  // The full source check: every contract rebuilt from its snapshot.
  const verified = (await verifyContractSourceRelease(
    JSON.parse(descriptor.artifact),
    {
      releaseId: String(descriptor.descriptor.releaseId),
      releaseVersion: Number(descriptor.descriptor.releaseVersion),
      releaseDigest: String(descriptor.descriptor.releaseDigest),
    }
  )) as unknown as JsonObject;
  const privateDraft = parseSimulationDraftBaseline(args.draftBytes);

  // 2. Clean.
  const releaseIds = {
    from: String(verified.releaseId),
    to: neutralReleaseId(String(verified.releaseId)),
  };
  const contracts = cleanRelease(verified, releaseIds);
  const teams = clean(
    pkg.teams as unknown as Json,
    releaseIds,
    { from: String(verified.releaseDigest), to: contracts.releaseDigest }
  ) as unknown as Record<string, Record<string, unknown>>;
  // The draft picks name their source in reference strings; their digest
  // and world metadata are recomputed by the same parser World creation uses.
  const cleanDraftBaseline = clean(
    privateDraft.baseline as unknown as Json,
    releaseIds,
    null
  );
  const draft = parseSimulationDraftBaseline(
    Buffer.from(canonicalStringify(cleanDraftBaseline), 'utf8')
  );
  assertNoSourceTraces(contracts, 'Contracts');
  assertNoSourceTraces(teams, 'Team finances');
  assertNoSourceTraces(draft, 'Draft picks');

  const start: PublicSandboxStart = {
    schemaVersion: PUBLIC_SANDBOX_START_SCHEMA_VERSION,
    startId: `${releaseIds.to}-v1`,
    effectiveAt: pkg.asOf,
    seasonId: pkg.seasonId,
    contracts,
    financial: {
      classification: 'SIMULATION',
      asOf: pkg.asOf,
      seasonId: pkg.seasonId,
      teams,
    },
    draft: draft.baseline as unknown as Record<string, unknown>,
    draftMetadata: draft.metadata as unknown as Record<string, unknown>,
  };
  assertNoSourceTraces(start, 'Sandbox start');
  const text = canonicalStringify(start);
  return {
    start,
    text,
    sha256: sha256(text),
    privateInputs: {
      release: trusted,
      teams: pkg.teams as unknown as Record<string, Record<string, unknown>>,
      asOf: pkg.asOf,
      seasonId: pkg.seasonId,
      draft: privateDraft,
    },
  };
}

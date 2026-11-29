/** Trusted construction and branching for governed Architect contract baselines. */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CONTRACT_BASELINE_WORLD_VERSION,
  buildTrustedContractBaselineDocuments,
  canonicalStringify,
  compareCodePoints,
  deterministicStateDigest,
  isPlainRecord,
  resolveFreshWorldSeason,
  seasonForSalaryCapYear,
  trustedContractBaselineMetadata,
  withoutDocumentDigest,
  type TrustedContractBaselineDocument,
  type TrustedContractRelease,
  type TrustedContractReleasePin,
  type TrustedContractReleaseRecord,
} from './contractBaselineDocuments.js';

export {
  CONTRACT_BASELINE_WORLD_VERSION,
  buildTrustedContractBaselineDocuments,
  canonicalStringify,
  resolveFreshWorldSeason,
  seasonForSalaryCapYear,
  trustedContractBaselineMetadata,
};
export type {
  TrustedContractBaselineDocument,
  TrustedContractRelease,
  TrustedContractReleasePin,
  TrustedContractReleaseRecord,
};

export const TRUSTED_CONTRACT_RELEASE_FILENAME =
  'salaryswish-retained-2026-06-05-v1.json';
export const TRUSTED_CONTRACT_RELEASE_ARTIFACT_SHA256 =
  'sha256:23304518f145babfe19ab5341fc60449f39bbfa2b06ad3ce15ef3b3159b91389';
export const TRUSTED_CONTRACT_RELEASE_ID = 'salaryswish-retained-2026-06-05';
export const TRUSTED_CONTRACT_RELEASE_VERSION = 1;
export const TRUSTED_CONTRACT_RELEASE_DIGEST =
  'sha256:46db3137308ff1c05e0066edf09ef08d45b92353bea7a2bcec93fd408adf5950';

export type TrustedContractReleaseDescriptor = TrustedContractReleasePin & {
  filename: string;
  artifactSha256: string;
};

export const RETAINED_TRUSTED_CONTRACT_RELEASES = Object.freeze([
  Object.freeze({
    filename: TRUSTED_CONTRACT_RELEASE_FILENAME,
    artifactSha256: TRUSTED_CONTRACT_RELEASE_ARTIFACT_SHA256,
    releaseId: TRUSTED_CONTRACT_RELEASE_ID,
    releaseVersion: TRUSTED_CONTRACT_RELEASE_VERSION,
    releaseDigest: TRUSTED_CONTRACT_RELEASE_DIGEST,
  }),
] satisfies readonly TrustedContractReleaseDescriptor[]);

export const DEFAULT_TRUSTED_CONTRACT_RELEASE =
  RETAINED_TRUSTED_CONTRACT_RELEASES[
    RETAINED_TRUSTED_CONTRACT_RELEASES.length - 1
  ];

type JsonRecord = Record<string, unknown>;

function requireRecord(value: unknown, context: string): JsonRecord {
  if (!isPlainRecord(value)) {
    throw new Error(`${context} must be an object.`);
  }
  return value;
}

function requireString(value: unknown, context: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${context} must be a non-empty string.`);
  }
  return value;
}

function requireInteger(value: unknown, context: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new Error(`${context} must be an integer.`);
  }
  return value;
}

function requireStringArray(value: unknown, context: string): string[] {
  if (!Array.isArray(value)) {
    throw new Error(`${context} must be an array.`);
  }
  return value.map((entry, index) =>
    requireString(entry, `${context}[${index}]`)
  );
}

function requireReleasePin(
  value: unknown,
  context: string
): TrustedContractReleasePin {
  const record = requireRecord(value, context);
  return {
    releaseId: requireString(record.releaseId, `${context}.releaseId`),
    releaseVersion: requireInteger(
      record.releaseVersion,
      `${context}.releaseVersion`
    ),
    releaseDigest: requireString(
      record.releaseDigest,
      `${context}.releaseDigest`
    ),
  };
}

function releaseKey(
  pin: Pick<TrustedContractReleasePin, 'releaseId' | 'releaseVersion'>
): string {
  return `${pin.releaseId}@v${pin.releaseVersion}`;
}

export function parseTrustedContractReleaseArtifact(
  artifact: Buffer,
  expected: TrustedContractReleaseDescriptor = DEFAULT_TRUSTED_CONTRACT_RELEASE
): TrustedContractRelease {
  const artifactDigest = `sha256:${createHash('sha256')
    .update(artifact)
    .digest('hex')}`;
  if (artifactDigest !== expected.artifactSha256) {
    throw new Error(
      `Trusted contract-source artifact digest mismatch: expected ${expected.artifactSha256}, received ${artifactDigest}.`
    );
  }

  const parsed = requireRecord(
    JSON.parse(artifact.toString('utf8')),
    'Trusted contract-source release'
  );
  const releaseId = requireString(parsed.releaseId, 'releaseId');
  const releaseVersion = requireInteger(
    parsed.releaseVersion,
    'releaseVersion'
  );
  const releaseDigest = requireString(parsed.releaseDigest, 'releaseDigest');
  if (
    releaseId !== expected.releaseId ||
    releaseVersion !== expected.releaseVersion ||
    releaseDigest !== expected.releaseDigest
  ) {
    throw new Error(
      'Trusted contract-source release identity does not match its retained pin.'
    );
  }

  const supersedes =
    parsed.supersedes === null
      ? null
      : requireReleasePin(parsed.supersedes, 'supersedes');
  if (releaseVersion === 1 && supersedes !== null) {
    throw new Error(
      'Trusted contract-source release version one cannot supersede another release.'
    );
  }
  if (
    releaseVersion > 1 &&
    (!supersedes ||
      supersedes.releaseId !== releaseId ||
      supersedes.releaseVersion >= releaseVersion)
  ) {
    throw new Error('Trusted contract-source release supersession is invalid.');
  }

  const effectiveAt = requireString(parsed.effectiveAt, 'effectiveAt');
  if (
    !Number.isFinite(Date.parse(effectiveAt)) ||
    !/[zZ]|[+-]\d{2}:\d{2}$/.test(effectiveAt)
  ) {
    throw new Error(
      'Trusted contract-source release effectiveAt is not a zoned instant.'
    );
  }
  const salaryCapYear = requireInteger(parsed.salaryCapYear, 'salaryCapYear');
  seasonForSalaryCapYear(salaryCapYear);
  const effectiveDate = effectiveAt.slice(0, 10);
  if (
    effectiveDate < `${salaryCapYear - 1}-07-01` ||
    effectiveDate > `${salaryCapYear}-06-30`
  ) {
    throw new Error(
      'Trusted contract-source effectiveAt falls outside its Salary Cap Year.'
    );
  }
  const source = requireRecord(parsed.source, 'source');
  const evidenceCatalog = requireRecord(
    source.evidenceCatalog,
    'source.evidenceCatalog'
  );
  const rawCoverage = requireRecord(parsed.coverage, 'coverage');
  const totalSourceContracts = requireInteger(
    rawCoverage.totalSourceContracts,
    'coverage.totalSourceContracts'
  );
  const completeRecordIds = requireStringArray(
    rawCoverage.completeRecordIds,
    'coverage.completeRecordIds'
  );
  const needsInputRecordIds = requireStringArray(
    rawCoverage.needsInputRecordIds,
    'coverage.needsInputRecordIds'
  );
  if (!Array.isArray(parsed.records)) {
    throw new Error(
      'Trusted contract-source release records must be an array.'
    );
  }
  const records = parsed.records.map((value, index) => {
    const record = requireRecord(value, `records[${index}]`);
    return {
      contractId: requireString(
        record.contractId,
        `records[${index}].contractId`
      ),
      playerId: requireString(record.playerId, `records[${index}].playerId`),
      teamId: requireString(record.teamId, `records[${index}].teamId`),
      sourceObservationId: requireString(
        record.sourceObservationId,
        `records[${index}].sourceObservationId`
      ),
      sourceContractPath: requireString(
        record.sourceContractPath,
        `records[${index}].sourceContractPath`
      ),
      resultingState: requireRecord(
        record.resultingState,
        `records[${index}].resultingState`
      ),
    };
  });
  if (
    records.length !== totalSourceContracts ||
    completeRecordIds.length + needsInputRecordIds.length !==
      totalSourceContracts ||
    new Set(records.map((record) => record.contractId)).size !== records.length
  ) {
    throw new Error(
      'Trusted contract-source release coverage or identity accounting is invalid.'
    );
  }

  return {
    releaseId,
    releaseVersion,
    releaseDigest,
    supersedes,
    effectiveAt,
    salaryCapYear,
    source: { evidenceCatalog },
    records,
    coverage: {
      totalSourceContracts,
      completeRecordIds,
      needsInputRecordIds,
    },
  };
}

type TrustedContractReleaseRegistryOptions = {
  releases: readonly TrustedContractReleaseDescriptor[];
  defaultRelease: TrustedContractReleasePin;
  readArtifact: (descriptor: TrustedContractReleaseDescriptor) => Buffer;
};

export class TrustedContractReleaseRegistry {
  private readonly descriptors = new Map<
    string,
    TrustedContractReleaseDescriptor
  >();

  private readonly cache = new Map<string, TrustedContractRelease>();

  private readonly defaultRelease: TrustedContractReleasePin;

  private readonly readArtifact: TrustedContractReleaseRegistryOptions['readArtifact'];

  constructor(options: TrustedContractReleaseRegistryOptions) {
    if (options.releases.length === 0) {
      throw new Error(
        'At least one trusted contract-source release is required.'
      );
    }
    for (const descriptor of options.releases) {
      const key = releaseKey(descriptor);
      if (this.descriptors.has(key)) {
        throw new Error(`Duplicate retained contract-source release ${key}.`);
      }
      this.descriptors.set(key, descriptor);
    }
    const defaultDescriptor = this.descriptors.get(
      releaseKey(options.defaultRelease)
    );
    if (
      !defaultDescriptor ||
      defaultDescriptor.releaseDigest !== options.defaultRelease.releaseDigest
    ) {
      throw new Error(
        'The default contract-source release is not retained with its exact digest.'
      );
    }
    this.defaultRelease = { ...options.defaultRelease };
    this.readArtifact = options.readArtifact;
  }

  loadDefault(): TrustedContractRelease {
    return this.load(this.defaultRelease);
  }

  load(pin: TrustedContractReleasePin): TrustedContractRelease {
    const key = releaseKey(pin);
    const descriptor = this.descriptors.get(key);
    if (!descriptor) {
      throw new Error(
        `Trusted contract-source release ${key} is not retained by this deployment.`
      );
    }
    if (descriptor.releaseDigest !== pin.releaseDigest) {
      throw new Error(
        `Trusted contract-source release ${key} digest does not match the retained artifact.`
      );
    }

    const cached = this.cache.get(key);
    if (cached) return cached;

    const release = parseTrustedContractReleaseArtifact(
      this.readArtifact(descriptor),
      descriptor
    );
    if (release.supersedes) {
      const prior = this.descriptors.get(releaseKey(release.supersedes));
      if (!prior || prior.releaseDigest !== release.supersedes.releaseDigest) {
        throw new Error(
          `Trusted contract-source release ${key} supersedes an unavailable retained release.`
        );
      }
    }
    this.cache.set(key, release);
    return release;
  }
}

const trustedReleaseRegistry = new TrustedContractReleaseRegistry({
  releases: RETAINED_TRUSTED_CONTRACT_RELEASES,
  defaultRelease: DEFAULT_TRUSTED_CONTRACT_RELEASE,
  readArtifact: (descriptor) =>
    readFileSync(join(__dirname, 'assets', descriptor.filename)),
});

export function loadTrustedContractRelease(
  pin?: TrustedContractReleasePin
): TrustedContractRelease {
  return pin
    ? trustedReleaseRegistry.load(pin)
    : trustedReleaseRegistry.loadDefault();
}

function validatedParentDocument(
  value: unknown,
  parentWorldId: string,
  expectedRelease: JsonRecord,
  expectedEvidenceCatalog: JsonRecord
): TrustedContractBaselineDocument {
  const document = requireRecord(value, 'Parent contract baseline');
  const storedDigest = requireString(
    document.documentDigest,
    'Parent contract baseline documentDigest'
  );
  const withoutDigest = withoutDocumentDigest(document);
  if (storedDigest !== deterministicStateDigest(withoutDigest)) {
    throw new Error('Parent contract baseline document digest is invalid.');
  }
  if (
    document.worldId !== parentWorldId ||
    canonicalStringify(document.release) !==
      canonicalStringify(expectedRelease) ||
    canonicalStringify(document.evidenceCatalog) !==
      canonicalStringify(expectedEvidenceCatalog) ||
    !Array.isArray(document.ledgers) ||
    document.ledgers.length === 0
  ) {
    throw new Error(
      'Parent contract baseline identity or ledger set is invalid.'
    );
  }
  return document as TrustedContractBaselineDocument;
}

export function branchTrustedContractBaselineDocuments(
  values: readonly unknown[],
  parentWorldId: string,
  childWorldId: string,
  expectedRelease: JsonRecord,
  expectedEvidenceCatalog: JsonRecord,
  expectedLedgerCount: number
): TrustedContractBaselineDocument[] {
  const contractIds = new Set<string>();
  let ledgerCount = 0;
  const documents = values.map((value) => {
    const source = validatedParentDocument(
      value,
      parentWorldId,
      expectedRelease,
      expectedEvidenceCatalog
    );
    const ledgers = source.ledgers.map((ledgerValue) => {
      const ledger = requireRecord(ledgerValue, 'Parent contract ledger');
      if (!Array.isArray(ledger.events) || ledger.events.length === 0) {
        throw new Error('Parent contract baseline contains an empty ledger.');
      }
      const events = ledger.events.map((eventValue) => {
        const event = requireRecord(eventValue, 'Parent contract event');
        const contractId = requireString(
          event.contractId,
          'Parent contract event contractId'
        );
        if (event.worldId !== parentWorldId) {
          throw new Error(
            'Parent contract event belongs to a different world.'
          );
        }
        contractIds.add(contractId);
        return { ...event, worldId: childWorldId };
      });
      const firstContractId = requireString(
        requireRecord(events[0], 'First parent contract event').contractId,
        'First parent contract event contractId'
      );
      ledgerCount += 1;
      return {
        ...ledger,
        ledgerId: `${childWorldId}:${firstContractId}:contract`,
        events,
      };
    });
    const sourceWithoutDigest = withoutDocumentDigest(source);
    const withoutDigest = {
      ...sourceWithoutDigest,
      worldId: childWorldId,
      ledgers,
    };
    return {
      ...withoutDigest,
      documentVersion: 1 as const,
      worldId: childWorldId,
      teamId: requireString(source.teamId, 'Parent baseline teamId'),
      shardId: requireString(source.shardId, 'Parent baseline shardId'),
      shardIndex: requireInteger(
        source.shardIndex,
        'Parent baseline shardIndex'
      ),
      shardCount: requireInteger(
        source.shardCount,
        'Parent baseline shardCount'
      ),
      release: requireRecord(source.release, 'Parent baseline release'),
      evidenceCatalog: requireRecord(
        source.evidenceCatalog,
        'Parent baseline evidenceCatalog'
      ),
      ledgers,
      documentDigest: deterministicStateDigest(withoutDigest),
    };
  });
  if (
    documents.length === 0 ||
    ledgerCount !== expectedLedgerCount ||
    contractIds.size !== expectedLedgerCount
  ) {
    throw new Error('Parent contract baseline shard accounting is incomplete.');
  }
  return documents.sort((left, right) =>
    compareCodePoints(left.shardId, right.shardId)
  );
}

/**
 * The callable reads these roots with Admin after checking ownership. Firestore
 * rules forbid client world creation, changing this metadata, and writing any
 * contractBaseline shard. Those server-established roots survive active-package
 * rotation; the non-cryptographic document digest is only an integrity check.
 * Never use caller-supplied metadata/documents as this authority.
 */
export function branchRetainedSimulationContractBaseline(
  parent: JsonRecord,
  values: readonly unknown[],
  parentWorldId: string,
  childWorldId: string
): { metadata: JsonRecord; documents: TrustedContractBaselineDocument[] } {
  const release = requireReleasePin(
    parent.contractSourceRelease,
    'Parent release'
  );
  const effectiveAt = requireString(
    parent.contractBaselineEffectiveAt,
    'Parent effective date'
  );
  const year = requireInteger(
    parent.contractBaselineSalaryCapYear,
    'Parent cap year'
  );
  const coverage = requireRecord(
    parent.contractBaselineCoverage,
    'Parent coverage'
  );
  const total = requireInteger(coverage.total, 'Parent total');
  const complete = requireInteger(coverage.complete, 'Parent complete');
  const needsInput = requireInteger(coverage.needsInput, 'Parent needsInput');
  const financial = requireRecord(
    parent.simulationFinancialBaseline,
    'Parent simulation'
  );
  if (
    parent.contractBaselineVersion !== CONTRACT_BASELINE_WORLD_VERSION ||
    release.releaseVersion < 1 ||
    !/^sha256:[0-9a-f]{64}$/.test(release.releaseDigest) ||
    !Number.isFinite(Date.parse(effectiveAt)) ||
    effectiveAt < `${year - 1}-07-01` ||
    effectiveAt >= `${year}-07-01` ||
    total < 1 ||
    complete < 0 ||
    needsInput < 0 ||
    complete + needsInput !== total ||
    financial.classification !== 'SIMULATION' ||
    financial.asOf !== effectiveAt ||
    typeof financial.sha256 !== 'string' ||
    !/^[0-9a-f]{64}$/.test(financial.sha256)
  )
    throw new Error(
      'Parent server-established simulation Contract metadata is invalid.'
    );
  const evidenceCatalog = requireRecord(
    requireRecord(values[0], 'First parent shard').evidenceCatalog,
    'Parent evidence catalog'
  );
  const documents = branchTrustedContractBaselineDocuments(
    values,
    parentWorldId,
    childWorldId,
    release,
    evidenceCatalog,
    total
  );
  return {
    metadata: {
      contractBaselineVersion: CONTRACT_BASELINE_WORLD_VERSION,
      contractSourceRelease: release,
      contractBaselineEffectiveAt: effectiveAt,
      contractBaselineSalaryCapYear: year,
      contractBaselineCoverage: { total, complete, needsInput },
    },
    documents,
  };
}

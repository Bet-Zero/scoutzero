/**
 * Pure construction of governed contract-baseline documents. No Node, Admin
 * SDK or file access, so the trusted initializer and the browser (Sandbox)
 * build identical documents from the same release and scope ID.
 */

export type TrustedContractReleasePin = {
  releaseId: string;
  releaseVersion: number;
  releaseDigest: string;
};

export const CONTRACT_BASELINE_SHARD_TARGET_BYTES = 700_000;
export const CONTRACT_BASELINE_WORLD_VERSION = 2;
export const CONTRACT_EVENT_LEDGER_PAYLOAD_VERSION = 2;
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const UINT64_MASK = 0xffffffffffffffffn;

type JsonRecord = Record<string, unknown>;

export type TrustedContractReleaseRecord = {
  contractId: string;
  playerId: string;
  teamId: string;
  sourceObservationId: string;
  sourceContractPath: string;
  resultingState: JsonRecord;
};

export type TrustedContractRelease = {
  releaseId: string;
  releaseVersion: number;
  releaseDigest: string;
  supersedes: TrustedContractReleasePin | null;
  effectiveAt: string;
  salaryCapYear: number;
  source: {
    evidenceCatalog: JsonRecord;
  };
  records: TrustedContractReleaseRecord[];
  coverage: {
    totalSourceContracts: number;
    completeRecordIds: string[];
    needsInputRecordIds: string[];
  };
};

export type TrustedContractBaselineDocument = JsonRecord & {
  documentVersion: 1;
  worldId: string;
  teamId: string;
  shardId: string;
  shardIndex: number;
  shardCount: number;
  release: JsonRecord;
  evidenceCatalog: JsonRecord;
  ledgers: JsonRecord[];
  documentDigest: string;
};

const utf8 = new TextEncoder();

function utf8ByteLength(value: string): number {
  return utf8.encode(value).length;
}

export function compareCodePoints(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function isPlainRecord(value: unknown): value is JsonRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function seasonForSalaryCapYear(salaryCapYear: number): string {
  if (
    !Number.isInteger(salaryCapYear) ||
    salaryCapYear < 2000 ||
    salaryCapYear > 3000
  ) {
    throw new Error('Trusted contract-source Salary Cap Year is invalid.');
  }
  return `${salaryCapYear - 1}-${String(salaryCapYear).slice(-2)}`;
}

export function resolveFreshWorldSeason(
  release: Pick<TrustedContractRelease, 'salaryCapYear'>,
  requestedSeason: string | null
): string {
  const governedSeason = seasonForSalaryCapYear(release.salaryCapYear);
  if (requestedSeason !== null && requestedSeason !== governedSeason) {
    throw new Error(
      `currentSeason must match governed release season ${governedSeason}.`
    );
  }
  return governedSeason;
}

export function withoutDocumentDigest(value: JsonRecord): JsonRecord {
  const copy = { ...value };
  delete copy.documentDigest;
  return copy;
}

export function canonicalStringify(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(
        'Canonical contract data cannot contain a non-finite number.'
      );
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalStringify(entry)).join(',')}]`;
  }
  if (typeof value === 'object') {
    if (!isPlainRecord(value)) {
      throw new Error(
        'Canonical contract data must contain only plain objects.'
      );
    }
    return `{${Object.keys(value)
      .sort(compareCodePoints)
      .map((key) => `${JSON.stringify(key)}:${canonicalStringify(value[key])}`)
      .join(',')}}`;
  }
  throw new Error(`Canonical contract data cannot contain ${typeof value}.`);
}

export function deterministicStateDigest(value: unknown): string {
  const bytes = utf8.encode(canonicalStringify(value));
  let hash = FNV_OFFSET;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * FNV_PRIME) & UINT64_MASK;
  }
  return `fnv1a64:${hash.toString(16).padStart(16, '0')}`;
}

export function trustedReleasePin(release: TrustedContractRelease): JsonRecord {
  return {
    releaseId: release.releaseId,
    releaseVersion: release.releaseVersion,
    releaseDigest: release.releaseDigest,
  };
}

function partitionLedgers(
  ledgers: JsonRecord[],
  common: JsonRecord
): JsonRecord[][] {
  const shards: JsonRecord[][] = [];
  let current: JsonRecord[] = [];
  const emptyShardBytes = utf8ByteLength(
    canonicalStringify({ ...common, ledgers: [] })
  );
  let currentBytes = emptyShardBytes;
  for (const ledger of ledgers) {
    const ledgerBytes = utf8ByteLength(canonicalStringify(ledger));
    const singleLedgerShardBytes = emptyShardBytes + ledgerBytes;
    if (singleLedgerShardBytes > CONTRACT_BASELINE_SHARD_TARGET_BYTES) {
      throw new Error(
        `Governed contract baseline ledger exceeds the ${CONTRACT_BASELINE_SHARD_TARGET_BYTES}-byte shard boundary.`
      );
    }
    const candidateBytes =
      currentBytes + ledgerBytes + (current.length > 0 ? 1 : 0);
    if (
      current.length > 0 &&
      candidateBytes > CONTRACT_BASELINE_SHARD_TARGET_BYTES
    ) {
      shards.push(current);
      current = [ledger];
      currentBytes = singleLedgerShardBytes;
    } else {
      current.push(ledger);
      currentBytes = candidateBytes;
    }
  }
  if (current.length > 0) shards.push(current);
  return shards;
}

export function trustedContractBaselineMetadata(
  release: TrustedContractRelease
): JsonRecord {
  return {
    contractBaselineVersion: CONTRACT_BASELINE_WORLD_VERSION,
    contractSourceRelease: trustedReleasePin(release),
    contractBaselineEffectiveAt: release.effectiveAt,
    contractBaselineSalaryCapYear: release.salaryCapYear,
    contractBaselineCoverage: {
      total: release.coverage.totalSourceContracts,
      complete: release.coverage.completeRecordIds.length,
      needsInput: release.coverage.needsInputRecordIds.length,
    },
  };
}

export function buildTrustedContractBaselineDocuments(
  release: TrustedContractRelease,
  worldId: string
): TrustedContractBaselineDocument[] {
  const recordsByTeam = new Map<string, TrustedContractReleaseRecord[]>();
  for (const record of release.records) {
    const records = recordsByTeam.get(record.teamId) ?? [];
    records.push(record);
    recordsByTeam.set(record.teamId, records);
  }
  const releasePin = trustedReleasePin(release);
  return [...recordsByTeam.entries()]
    .sort(([left], [right]) => compareCodePoints(left, right))
    .flatMap(([teamId, records]) => {
      const ledgers = records
        .sort((left, right) =>
          compareCodePoints(left.contractId, right.contractId)
        )
        .map(
          (record): JsonRecord => ({
            payloadVersion: CONTRACT_EVENT_LEDGER_PAYLOAD_VERSION,
            ledgerId: `${worldId}:${record.contractId}:contract`,
            ledgerVersion: 1,
            events: [
              {
                eventId: `${record.contractId}:source-establishment`,
                eventVersion: 1,
                eventKind: 'source-establishment',
                worldId,
                contractId: record.contractId,
                playerId: record.playerId,
                teamId: record.teamId,
                executedAt: release.effectiveAt,
                effectiveAt: release.effectiveAt,
                recordedAt: release.effectiveAt,
                predecessorContractVersion: null,
                resultingContractVersion: 1,
                predecessorEventId: null,
                sourceTransactionId: `${release.releaseId}@v${release.releaseVersion}:${record.sourceObservationId}:${record.sourceContractPath}`,
                authoringIdentity: null,
                recordStatus: 'current',
                supersedesEventVersion: null,
                canonLeafIds: ['CBA2-L02.1'],
                resultingState: record.resultingState,
              },
            ],
          })
        );
      const common: JsonRecord = {
        documentVersion: 1,
        worldId,
        teamId,
        release: releasePin,
        evidenceCatalog: release.source.evidenceCatalog,
      };
      const shards = partitionLedgers(ledgers, common);
      return shards.map((shardLedgers, shardIndex) => {
        const shardId = `${teamId}-${String(shardIndex).padStart(3, '0')}`;
        const withoutDigest = {
          ...common,
          shardId,
          shardIndex,
          shardCount: shards.length,
          ledgers: shardLedgers,
        };
        return {
          ...withoutDigest,
          documentVersion: 1 as const,
          worldId,
          teamId,
          shardId,
          shardIndex,
          shardCount: shards.length,
          release: releasePin,
          evidenceCatalog: release.source.evidenceCatalog,
          ledgers: shardLedgers,
          documentDigest: deterministicStateDigest(withoutDigest),
        };
      });
    });
}

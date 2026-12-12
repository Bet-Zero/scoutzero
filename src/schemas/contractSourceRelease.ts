/** Immutable retained-source release and fresh-world baseline wire contracts. */

import { z } from 'zod';
import { GovernedContractStateZ } from './governedContractState';
import { ContractEventLedgerPayloadZ } from './contractEventLedger';

const NonEmptyStringZ = z.string().refine((value) => value.trim().length > 0, {
  message: 'must contain at least one non-whitespace character',
});
const Sha256Z = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const ZONED_ISO_DATE_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const hasValidCalendarDate = (value: string): boolean => {
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (month < 1 || month > 12 || day < 1) return false;
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [
    31,
    leapYear ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];
  return day <= daysInMonth[month - 1];
};
export const ZonedDateTimeZ = z
  .string()
  .regex(
    ZONED_ISO_DATE_TIME,
    'must be an ISO-8601 instant with an explicit offset'
  )
  .refine(
    (value) =>
      hasValidCalendarDate(value) && Number.isFinite(Date.parse(value)),
    {
      message: 'must be a valid zoned instant',
    }
  );

export const ContractSourceReleasePinZ = z.strictObject({
  releaseId: NonEmptyStringZ,
  releaseVersion: z.number().int().min(1),
  releaseDigest: Sha256Z,
});

export const ContractSourceObservationZ = z.strictObject({
  observationId: NonEmptyStringZ,
  artifactPath: NonEmptyStringZ,
  artifactSha256: Sha256Z,
  sourceProvider: NonEmptyStringZ,
  sourceRecordVersion: NonEmptyStringZ,
  observedAt: ZonedDateTimeZ,
  playerId: NonEmptyStringZ,
  teamId: NonEmptyStringZ,
  artifactContent: NonEmptyStringZ,
});

/**
 * A retained source copy that is not a contract page: the NBA's records for
 * one player (transactions, honors, teams by season) or the league's season
 * figures. Contract records are built with them (extension evidence).
 */
export const ContractSupplementObservationZ = z.strictObject({
  observationId: NonEmptyStringZ,
  kind: z.enum([
    'player-history',
    'league-season',
    'option-decisions',
    'contract-corrections',
  ]),
  artifactPath: NonEmptyStringZ,
  artifactSha256: Sha256Z,
  sourceProvider: NonEmptyStringZ,
  sourceUrl: NonEmptyStringZ,
  observedAt: ZonedDateTimeZ,
  /** The last date the facts describe; never after the release's effectiveAt. */
  factsThrough: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  playerId: NonEmptyStringZ.nullable(),
  artifactContent: NonEmptyStringZ,
});

export const ContractSourceSupplementsZ = z.strictObject({
  league: ContractSupplementObservationZ,
  playerHistories: z.array(ContractSupplementObservationZ),
  /** Option decisions the contract pages missed; also turns on CBA option terms. */
  optionDecisions: ContractSupplementObservationZ.optional(),
  /** Owner-recorded corrections to contract figures the pages got wrong (contractCorrections.ts). */
  contractCorrections: ContractSupplementObservationZ.optional(),
});

export const ContractSourceBaselineRecordZ = z.strictObject({
  contractId: NonEmptyStringZ,
  contractVersion: z.literal(1),
  playerId: NonEmptyStringZ,
  teamId: NonEmptyStringZ,
  sourceObservationId: NonEmptyStringZ,
  sourceContractPath: z.enum(['contract', 'futureContract']),
  resultingState: GovernedContractStateZ,
});

const CoverageCategoryZ = z.strictObject({
  category: NonEmptyStringZ,
  recordIds: z.array(NonEmptyStringZ),
});

const RouteReadinessZ = z.strictObject({
  readyRecordIds: z.array(NonEmptyStringZ),
  blockedRecordIds: z.array(NonEmptyStringZ),
  missingByCategory: z.array(CoverageCategoryZ),
});

const EvidenceCatalogZ = z.strictObject({
  transformations: z.array(
    z.strictObject({ id: NonEmptyStringZ, description: NonEmptyStringZ })
  ),
  limitations: z.array(
    z.strictObject({ id: NonEmptyStringZ, description: NonEmptyStringZ })
  ),
});

export const ContractSourceCoverageZ = z.strictObject({
  sourceObservationCount: z.number().int().nonnegative(),
  uniquePlayerCount: z.number().int().nonnegative(),
  totalSourceContracts: z.number().int().nonnegative(),
  completeRecordIds: z.array(NonEmptyStringZ),
  needsInputRecordIds: z.array(NonEmptyStringZ),
  excludedCorruptRecordIds: z.array(NonEmptyStringZ),
  missingByCategory: z.array(CoverageCategoryZ),
  laterRouteReadiness: z.strictObject({
    option: RouteReadinessZ,
    extension: RouteReadinessZ,
  }),
});

export const ContractSourceReleaseZ = z.strictObject({
  schemaVersion: z.literal(1),
  releaseId: NonEmptyStringZ,
  releaseVersion: z.number().int().min(1),
  releaseDigest: Sha256Z,
  supersedes: ContractSourceReleasePinZ.nullable(),
  effectiveAt: ZonedDateTimeZ,
  salaryCapYear: z.number().int().min(2000).max(3000),
  source: z.strictObject({
    provider: NonEmptyStringZ,
    retainedCorpus: NonEmptyStringZ,
    selectionPolicy: NonEmptyStringZ,
    transformationId: NonEmptyStringZ,
    limitations: z.array(NonEmptyStringZ),
    evidenceCatalog: EvidenceCatalogZ,
  }),
  observations: z.array(ContractSourceObservationZ),
  /** Absent in releases built before extension evidence (their digests are unchanged). */
  supplements: ContractSourceSupplementsZ.optional(),
  records: z.array(ContractSourceBaselineRecordZ),
  coverage: ContractSourceCoverageZ,
});

export const CONTRACT_BASELINE_WORLD_VERSION = 2;

export const WorldContractBaselineMetadataZ = z.strictObject({
  contractBaselineVersion: z.literal(CONTRACT_BASELINE_WORLD_VERSION),
  contractSourceRelease: ContractSourceReleasePinZ,
  contractBaselineEffectiveAt: ZonedDateTimeZ,
  contractBaselineSalaryCapYear: z.number().int().min(2000).max(3000),
  contractBaselineCoverage: z.strictObject({
    total: z.number().int().nonnegative(),
    complete: z.number().int().nonnegative(),
    needsInput: z.number().int().nonnegative(),
  }),
});

export const ContractBaselineTeamDocumentZ = z.strictObject({
  documentVersion: z.literal(1),
  worldId: NonEmptyStringZ,
  teamId: NonEmptyStringZ,
  shardId: NonEmptyStringZ,
  shardIndex: z.number().int().nonnegative(),
  shardCount: z.number().int().min(1),
  release: ContractSourceReleasePinZ,
  evidenceCatalog: EvidenceCatalogZ,
  ledgers: z.array(ContractEventLedgerPayloadZ),
  documentDigest: z.string().regex(/^fnv1a64:[0-9a-f]{16}$/),
});

export type ContractSourceReleasePin = z.infer<
  typeof ContractSourceReleasePinZ
>;
export type ContractSupplementObservation = z.infer<
  typeof ContractSupplementObservationZ
>;
export type ContractSourceObservation = z.infer<
  typeof ContractSourceObservationZ
>;
export type ContractSourceBaselineRecord = z.infer<
  typeof ContractSourceBaselineRecordZ
>;
export type ContractSourceCoverage = z.infer<typeof ContractSourceCoverageZ>;
export type ContractSourceRelease = z.infer<typeof ContractSourceReleaseZ>;
export type WorldContractBaselineMetadata = z.infer<
  typeof WorldContractBaselineMetadataZ
>;
export type ContractBaselineTeamDocument = z.infer<
  typeof ContractBaselineTeamDocumentZ
>;

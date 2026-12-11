import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CANON_GOVERNED_SEASON_REGISTRY as registry,
  createGovernedSeasonRegistry,
  resolveGovernedSeasonEnvelope,
  type GovernedPostCanonOfficialSourceRecord,
} from '@/features/architect/utils/governedSeason';
import {
  APPROVED_2024_SALARY_CAP_FIELDS as fields,
  APPROVED_2024_SALARY_CAP_SOURCE as pin,
} from '@/features/architect/utils/governedSeason/approved2024SalaryCap';

const source = registry.postCanonSourceRecords.find(
  (row) => row.sourceRecordId === pin.sourceRecordId
)!;
const request = {
  asOfDate: '2024-12-01T12:00:00-05:00',
  salaryCapYear: 2025,
  requiredAuthority: 'official' as const,
  team: { teamId: 'MIN', teamCode: 'MIN', worldId: 'test-world' },
};
function replaceSource(replacement: GovernedPostCanonOfficialSourceRecord) {
  return createGovernedSeasonRegistry({
    ...registry,
    sourceRecords: registry.sourceRecords.map((row) =>
      row === source ? replacement : row
    ),
  });
}

describe('owner-approved 2024-25 Salary Cap', () => {
  it('recovers the retained release bytes and the exact sentence', () => {
    const bytes = readFileSync(pin.retainedArtifactPath);
    expect(bytes.length).toBe(pin.artifactByteSize);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(
      pin.artifactSha256
    );
    const html = bytes.toString();
    expect(html).toContain(
      `<link rel="canonical" href="${new URL(pin.officialUrl).pathname}" />`
    );
    expect(html).toContain(`href="${pin.officialUrl}feed/"`);
    expect(html).toContain('"datePublished":"2024-06-30T21:00:11+00:00"');
    expect(html).toContain('go into effect at 12:01 a.m. ET on Monday, July 1');
    for (const field of fields) expect(html).toContain(field.sourceText);
    expect(source.postCanonCertification.exactFields).toEqual(fields);
  });

  it('supplies the 2024-25 Salary Cap and nothing else', () => {
    const result = resolveGovernedSeasonEnvelope(request);
    expect(result.systemLevels['salary-cap'].amount).toBe(140_588_000);
    expect(result.systemLevels['salary-cap'].record?.sourceRecordId).toBe(
      'POSTCANON-SRC-0003'
    );
    (
      [
        'minimum-team-salary',
        'tax-level',
        'first-apron',
        'second-apron',
      ] as const
    ).forEach((levelId) => {
      expect(result.systemLevels[levelId].state).toBe('unavailable');
    });
    expect(result.status).toBe('unavailable');
  });

  it('does not backdate the cap into the minute before 12:01 a.m. ET', () => {
    expect(
      resolveGovernedSeasonEnvelope({
        ...request,
        asOfDate: '2024-07-01T00:00:30-04:00',
      }).systemLevels['salary-cap'].state
    ).toBe('unavailable');
    expect(
      resolveGovernedSeasonEnvelope({
        ...request,
        asOfDate: '2024-07-01T00:01:00-04:00',
      }).systemLevels['salary-cap'].amount
    ).toBe(140_588_000);
  });

  it.each([
    [
      'other URL',
      (s: GovernedPostCanonOfficialSourceRecord) => ({
        ...s,
        officialUrl: `${pin.officialUrl}?other=1`,
      }),
    ],
    [
      'other payload',
      (s: GovernedPostCanonOfficialSourceRecord) => ({
        ...s,
        artifactSha256: 'f'.repeat(64),
      }),
    ],
    [
      'other host',
      (s: GovernedPostCanonOfficialSourceRecord) => ({
        ...s,
        officialUrl: 'https://www.nba.com/2024-25-nba-season-salary-cap/',
        postCanonCertification: {
          ...s.postCanonCertification,
          firstPartyHost: 'www.nba.com',
        },
      }),
    ],
    [
      'other value',
      (s: GovernedPostCanonOfficialSourceRecord) => ({
        ...s,
        postCanonCertification: {
          ...s.postCanonCertification,
          exactFields: s.postCanonCertification.exactFields.map((f) => ({
            ...f,
            normalizedValue: '1',
          })),
        },
      }),
    ],
    [
      'extra field',
      (s: GovernedPostCanonOfficialSourceRecord) => ({
        ...s,
        postCanonCertification: {
          ...s.postCanonCertification,
          exactFields: [
            ...s.postCanonCertification.exactFields,
            {
              fieldId: 'tax-level',
              sourceText:
                'The Tax Level for the 2024‑25 season is $170.814 million.',
              normalizedValue: '170814000',
            },
          ],
        },
      }),
    ],
  ])('rejects %s', (_label, change) => {
    expect(() => replaceSource(change(source))).toThrow();
  });

  it('cannot reuse the value for another season', () => {
    expect(() =>
      createGovernedSeasonRegistry({
        ...registry,
        systemLevels: registry.systemLevels.map((r) =>
          r.sourceRecordId === pin.sourceRecordId
            ? {
                ...r,
                salaryCapYear: 2024,
                effectiveFrom: '2023-07-01T00:00:00-04:00',
                effectiveUntil: '2024-07-01T00:00:00-04:00',
              }
            : r
        ),
      })
    ).toThrow();
  });
});

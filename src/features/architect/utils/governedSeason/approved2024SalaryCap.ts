/**
 * Owner said in chat (2026-12-11): add the 2024-25 Salary Cap ($140.588M) to
 * the approved cap list. One retained NBA Communications release and one
 * field only; the other 2024-25 levels in the release are not approved here.
 */
export const APPROVED_2024_SALARY_CAP_SOURCE = Object.freeze({
  sourceRecordId: 'POSTCANON-SRC-0003',
  certificationRecordId: 'POSTCANON-CERT-0003',
  officialUrl: 'https://pr.nba.com/2024-25-nba-season-salary-cap/',
  artifactSha256:
    '5fbc525ae92902b8a5a7237385070dab8e2b50d3f00091b6243c5d8cbe9b4b1a',
  artifactByteSize: 27754,
  retainedArtifactPath:
    'docs/reference/cba/source-artifacts/post-canon/2024-25-salary-cap.5fbc525ae92902b8a5a7237385070dab8e2b50d3f00091b6243c5d8cbe9b4b1a.html',
  publicationDate: '2024-06-30',
  salaryCapYear: 2025,
  // "The Salary Cap and Tax Level go into effect at 12:01 a.m. ET on Monday, July 1."
  effectiveFrom: '2024-07-01T00:01:00-04:00',
  effectiveUntil: '2025-07-01T00:00:00-04:00',
});

export const APPROVED_2024_SALARY_CAP_FIELDS = Object.freeze([
  Object.freeze({
    fieldId: 'salary-cap',
    sourceText:
      'Salary Cap has been set at $140.588 million for the 2024-25 season.',
    normalizedValue: '140588000',
  }),
]);

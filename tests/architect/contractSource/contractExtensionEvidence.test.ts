import { describe, expect, it } from 'vitest';

import {
  buildContractSourceRelease,
  canonicalStringify,
  contractSourceReleaseDigestMaterial,
  sha256Digest,
} from '@/features/architect/utils/contractSource';
import { withExtensionEvidence } from '../../../scripts/architect/contractExtensionEvidence';

const salaryRow = (season: string, salary: number) => ({
  season, salary, capHit: salary, guaranteed: true, guaranteedAmount: salary,
  option: null, optionUsed: null, optionDecisionDate: null, tradeBonus: null,
  incentives: { likely: 0, unlikely: 0 },
});

async function basePackage(
  lastRow: Record<string, unknown> = {},
  olderLastRow?: Record<string, unknown>,
  salaryCapYear = 2027
) {
  const older = olderLastRow ? await pageObservation(olderLastRow, '2026-11-01T09:00:00Z') : null;
  const newer = await pageObservation(lastRow, '2026-11-14T09:00:00Z');
  const input = {
    releaseId: 'fixture-release',
    releaseVersion: 1,
    supersedes: null,
    effectiveAt: '2026-11-14T09:28:06.158Z',
    salaryCapYear,
    observations: [...(older ? [older] : []), newer],
  };
  const releaseDigest = await sha256Digest(canonicalStringify(contractSourceReleaseDigestMaterial(input)));
  const release = buildContractSourceRelease({ ...input, releaseDigest });
  const artifact = JSON.stringify(release);
  return {
    classification: 'SIMULATION',
    contractRelease: {
      descriptor: {
        releaseId: release.releaseId, releaseVersion: 1, releaseDigest,
        artifactSha256: `sha256:${'0'.repeat(64)}`, filename: 'private-simulation-contract-release.json',
      },
      artifact,
    },
  } as Record<string, unknown>;
}

async function pageObservation(lastRow: Record<string, unknown>, observedAt: string) {
  const artifactContent = JSON.stringify({
    playerId: 'player_one',
    teamCode: 'LAL',
    contract: {
      contractType: 'VETERAN CONTRACT', isExtension: false, isRookieScale: false,
      signedUsing: 'Bird Exception', signingTeam: 'LAL', signingDate: 'July 6, 2024',
      signingExecutive: null, signedByCurrentTeam: true,
      startSeason: '2024-25', endSeason: '2026-27', contractLength: 3,
      totalValue: 33000000, averageAnnualValue: 11000000, guaranteedValue: 33000000, guaranteedYears: 3,
      salariesByYear: [salaryRow('2024-25', 10000000), salaryRow('2025-26', 11000000), { ...salaryRow('2026-27', 12000000), ...lastRow }],
      noTradeClause: false, tradeKicker: null, tradeRestrictions: [], birdRights: null, freeAgency: null, tradeEligibility: null,
    },
    source: { provider: 'SalarySwish', playerPageUrl: 'https://salaryswish.com/players/player_one', scrapedAt: '2026-11-14T09:00:00Z' },
    version: '1.0',
  });
  const artifactSha256 = await sha256Digest(artifactContent);
  return {
    observationId: `salaryswish:player_one:${artifactSha256.slice(-12)}`,
    artifactPath: `retained/player_one-${observedAt.slice(0, 10)}.json`, artifactSha256,
    sourceProvider: 'SalarySwish', sourceRecordVersion: '1.0',
    observedAt, playerId: 'player_one', teamId: 'LAL', artifactContent,
  };
}

const data = {
  history: {
    throughDate: '2026-11-14',
    checkedAt: '2026-12-05',
    players: [{
      playerId: 'player_one',
      transactions: [{ date: '2024-07-06', kind: 'signed', team: 'LAL' }],
      awards: [],
      teamSeasons: { '2024-25': ['LAL'], '2025-26': ['LAL'] },
    }],
  },
  yearsOfService: new Map([['player_one', 6]]),
  league: {
    signingSalaryCapYear: 2027,
    salaryCaps: { '2027': 164_961_000 },
    estimatedAveragePlayerSalary: null,
    moratoriumEndsAt: '2026-07-06T12:00:00-04:00',
    regularSeasonFirstDay: '2026-10-20',
    firstGameDays: { '2026-27': '2026-10-20' },
    document: {
      provider: 'nba-communications', url: 'https://pr.nba.com/2026-27-salary-cap/', path: 'private:x.html',
      sha256: `sha256:${'4'.repeat(64)}`, bytes: 1, retrievedAt: '2026-12-06T10:28:24Z', publishedAt: '2026-06-30',
    },
  },
};

const releaseOf = (financial: Record<string, unknown>) =>
  JSON.parse((financial.contractRelease as { artifact: string }).artifact);

describe('the publisher keeps the contract release in step with the rules', () => {
  it('adds evidence as the next version, and the same data again changes nothing', async () => {
    const first = await withExtensionEvidence(await basePackage(), data);
    expect(first.releaseChanged).toBe(true);
    expect(releaseOf(first.financial).releaseVersion).toBe(2);
    const again = await withExtensionEvidence(first.financial, data);
    expect(again.releaseChanged).toBe(false);
    expect(again.financial).toBe(first.financial);
  });

  it('issues the next version when the rules change but the data does not', async () => {
    const first = await withExtensionEvidence(await basePackage(), data);
    // A release built by earlier rules: same data and digest, different evidence.
    const earlier = releaseOf(first.financial);
    earlier.records[0].resultingState.terms.extensionEvidence.awardEvidence.status = 'unknown';
    const stale = { ...first.financial, contractRelease: { ...(first.financial.contractRelease as object), artifact: JSON.stringify(earlier) } };
    const next = await withExtensionEvidence(stale, data);
    expect(next.releaseChanged).toBe(true);
    const rebuilt = releaseOf(next.financial);
    expect(rebuilt.releaseVersion).toBe(3);
    expect(rebuilt.supersedes).toMatchObject({ releaseVersion: 2, releaseDigest: earlier.releaseDigest });
  });
});

describe('option decisions and missing NBA records at a refresh', () => {
  const decision = {
    throughDate: '2026-11-14',
    recordedAt: '2026-12-07T12:00:00Z',
    decisions: [{ playerId: 'player_one', season: '2026-27', option: 'TO', exercised: false, decidedBy: '2026-06-29', source: 'owner, 2026-12-07' }],
  };
  const supplementsOf = (financial: Record<string, unknown>) => releaseOf(financial).supplements;

  it('keeps a recorded decision while the pages leave the option open', async () => {
    const result = await withExtensionEvidence(await basePackage({ option: 'TO' }), { ...data, optionDecisions: decision as never });
    expect(supplementsOf(result.financial).optionDecisions).toBeDefined();
  });

  it('drops a recorded decision once the pages show the same decision, keeping the option rules on', async () => {
    const result = await withExtensionEvidence(
      await basePackage({ option: 'TO', optionUsed: false, optionDecisionDate: 'Jun 29, 2026' }),
      { ...data, optionDecisions: decision as never }
    );
    // The supplement stays (it turns on the CBA option deadlines and terms), with no decisions left.
    const kept = supplementsOf(result.financial).optionDecisions;
    expect(kept).toBeDefined();
    expect(JSON.parse(kept.artifactContent)).toEqual({ decisions: [] });
  });

  it('stops when the pages show the opposite decision', async () => {
    await expect(
      withExtensionEvidence(
        await basePackage({ option: 'TO', optionUsed: true, optionDecisionDate: 'Jun 29, 2026' }),
        { ...data, optionDecisions: decision as never }
      )
    ).rejects.toThrow(/conflicts with the contract pages/);
  });

  it('gives no evidence to a player with no NBA record, instead of guessing', async () => {
    const unknown = { ...data, history: { ...data.history, players: [{ ...data.history.players[0], awards: null, teamSeasons: null }] } };
    const result = await withExtensionEvidence(await basePackage(), unknown as never);
    expect(supplementsOf(result.financial).playerHistories).toEqual([]);
    expect(result.contractsWithEvidence).toBe(0);
  });
});

describe('owner-recorded contract corrections', () => {
  // The fixture's 2026-27 row is $12,000,000; the owner corrects it to $11,500,000.
  const corrections = (appliesTo?: 'contract-pages' | 'team-books') => ({
    throughDate: '2026-11-14',
    recordedAt: '2026-12-12T12:00:00-05:00',
    corrections: [{
      playerId: 'player_one',
      contractPath: 'contract' as const,
      ...(appliesTo ? { appliesTo } : {}),
      source: 'owner, 2026-12-12',
      note: 'fixture',
      changes: [
        { season: '2026-27', field: 'salary' as const, from: 12000000, to: 11500000 },
        { season: '2026-27', field: 'capHit' as const, from: 12000000, to: 11500000 },
        { field: 'totalValue' as const, from: 33000000, to: 32500000 },
      ],
    }],
  });
  const recordOf = (financial: Record<string, unknown>) => releaseOf(financial).records[0];

  it('corrects the figures, keeps the contract identity, and passes the source check', async () => {
    const plain = await withExtensionEvidence(await basePackage(), data);
    const result = await withExtensionEvidence(await basePackage(), { ...data, contractCorrections: corrections() });
    const terms = recordOf(result.financial).resultingState.terms;
    expect(terms.salaries.find((row: { season: string }) => row.season === '2026-27')).toMatchObject({
      salary: 11500000,
      capHit: 11500000,
    });
    expect(terms.totalValue).toBe(32500000);
    expect(recordOf(result.financial).contractId).toBe(recordOf(plain.financial).contractId);
    expect(releaseOf(result.financial).supplements.contractCorrections.sourceProvider).toBe('owner');
    // Building again from the same data changes nothing.
    const again = await withExtensionEvidence(result.financial, { ...data, contractCorrections: corrections() });
    expect(again.releaseChanged).toBe(false);
  });

  it('records a Salary-Cap percentage on the contract terms and passes the source check', async () => {
    const percent = {
      throughDate: '2026-11-14',
      recordedAt: '2026-12-12T12:00:00-05:00',
      corrections: [{
        playerId: 'player_one',
        contractPath: 'contract' as const,
        appliesTo: 'contract-pages' as const,
        source: 'owner, 2026-12-12',
        note: 'fixture',
        changes: [{ season: '2026-27', field: 'capPercent' as const, from: null, to: 25 }],
      }],
    };
    const result = await withExtensionEvidence(await basePackage(), { ...data, contractCorrections: percent });
    const rows = recordOf(result.financial).resultingState.terms.salaries;
    expect(rows.find((row: { season: string }) => row.season === '2026-27').capPercent).toBe(25);
    // Seasons without a recorded percentage carry no field.
    expect('capPercent' in rows.find((row: { season: string }) => row.season === '2025-26')).toBe(false);
    const again = await withExtensionEvidence(result.financial, { ...data, contractCorrections: percent });
    expect(again.releaseChanged).toBe(false);
  });

  it('leaves the contract records alone for a correction to the team books only', async () => {
    const result = await withExtensionEvidence(await basePackage(), {
      ...data,
      contractCorrections: corrections('team-books'),
    });
    expect(releaseOf(result.financial).supplements.contractCorrections).toBeUndefined();
    expect(recordOf(result.financial).resultingState.terms.totalValue).toBe(33000000);
  });

  it('drops a correction once the page shows the corrected figures', async () => {
    const fixed = await basePackage({ salary: 11500000, capHit: 11500000 });
    const artifact = releaseOf(fixed);
    const raw = JSON.parse(artifact.observations[0].artifactContent);
    expect(raw.contract.totalValue).toBe(33000000);
    // The fixture keeps totalValue, so this page is a conflicting mix.
    await expect(
      withExtensionEvidence(fixed, { ...data, contractCorrections: corrections() })
    ).rejects.toThrow(/conflicts with the contract pages/);
    const onlyRow = corrections();
    onlyRow.corrections[0].changes = onlyRow.corrections[0].changes.slice(0, 2);
    const result = await withExtensionEvidence(fixed, { ...data, contractCorrections: onlyRow });
    expect(releaseOf(result.financial).supplements.contractCorrections).toBeUndefined();
  });

  it('reads only the newest page: a later page that fixed the figures drops the correction', async () => {
    const onlyRow = corrections();
    onlyRow.corrections[0].changes = onlyRow.corrections[0].changes.slice(0, 2);
    // An older retained page still shows the wrong figures.
    const fixedLater = await basePackage({ salary: 11500000, capHit: 11500000 }, {});
    const result = await withExtensionEvidence(fixedLater, { ...data, contractCorrections: onlyRow });
    expect(releaseOf(result.financial).supplements.contractCorrections).toBeUndefined();
    // The other way round, the newest page still needs it.
    const wrongLater = await basePackage({}, { salary: 11500000, capHit: 11500000 });
    const pending = await withExtensionEvidence(wrongLater, { ...data, contractCorrections: onlyRow });
    expect(releaseOf(pending.financial).supplements.contractCorrections).toBeDefined();
  });

  it('stops when the correction names no contract page', async () => {
    const other = corrections();
    other.corrections[0].playerId = 'player_two';
    await expect(
      withExtensionEvidence(await basePackage(), { ...data, contractCorrections: other })
    ).rejects.toThrow(/matches no contract page/);
  });
});

describe('collected maximum-contract percentages', () => {
  // The fixture's contract starts 2024-25; a release for 2027-28 makes it
  // one that starts after the current Season.
  const maxFile = (overrides: Record<string, unknown> = {}) => ({
    throughDate: '2026-11-14',
    recordedAt: '2026-12-12T12:00:00-05:00',
    source: 'salary site contract pages, read 2026-12-12',
    contracts: [{
      playerId: 'player_one',
      contractPath: 'contract' as const,
      startSeason: '2024-25',
      signingDate: 'July 6, 2024',
      maxSeasons: ['2025-26', '2026-27'],
      percent: 25,
      percentSource: 'contract note' as const,
      note: '25% Maximum Contract',
      ...overrides,
    }],
  });
  const rowsOf = (financial: Record<string, unknown>) =>
    releaseOf(financial).records[0].resultingState.terms.salaries as { season: string; capPercent?: number }[];

  it('gives each Max Season its percentage, a later one scaled by its Salary', async () => {
    const result = await withExtensionEvidence(await basePackage(), { ...data, maxPercentages: maxFile() });
    const rows = rowsOf(result.financial);
    expect(rows.map((row) => row.capPercent)).toEqual([undefined, 25, 27.3]);
    const supplement = releaseOf(result.financial).supplements.contractCorrections;
    expect(supplement.sourceProvider).toBe('contract pages');
    expect(JSON.parse(supplement.artifactContent).corrections[0].source).toBe(
      'contract note, salary site contract pages, read 2026-12-12'
    );
    const again = await withExtensionEvidence(result.financial, { ...data, maxPercentages: maxFile() });
    expect(again.releaseChanged).toBe(false);
  });

  it('keeps owner corrections beside the collected percentages', async () => {
    const owner = {
      throughDate: '2026-11-14',
      recordedAt: '2026-12-12T12:00:00-05:00',
      corrections: [{
        playerId: 'player_one', contractPath: 'contract' as const, source: 'owner, 2026-12-12', note: 'fixture',
        changes: [{ field: 'totalValue' as const, from: 33000000, to: 32500000 }],
      }],
    };
    const result = await withExtensionEvidence(await basePackage(), {
      ...data, contractCorrections: owner, maxPercentages: maxFile(),
    });
    expect(releaseOf(result.financial).records[0].resultingState.terms.totalValue).toBe(32500000);
    expect(rowsOf(result.financial)[1].capPercent).toBe(25);
    expect(releaseOf(result.financial).supplements.contractCorrections.sourceProvider).toBe(
      'owner and contract pages'
    );
  });

  it('stops on Max Seasons without a percentage, never guessing one', async () => {
    await expect(
      withExtensionEvidence(await basePackage(), { ...data, maxPercentages: maxFile({ percent: null }) })
    ).rejects.toThrow(/no collected percentage/);
    await expect(
      withExtensionEvidence(await basePackage(), { ...data, maxPercentages: maxFile({ percent: 28 }) })
    ).rejects.toThrow(/no collected percentage/);
  });

  it('stops on a contract starting after the current Season that the file does not list', async () => {
    // A 2024 release (the 2023-24 Season): the 2024-25 contract starts later.
    const early = await basePackage({}, undefined, 2024);
    await expect(
      withExtensionEvidence(early, {
        ...data,
        maxPercentages: { ...maxFile(), contracts: [] },
      })
    ).rejects.toThrow(/No maximum-contract percentage collected for: player_one \(contract from 2024-25\)/);
    // Listed, it builds.
    await expect(withExtensionEvidence(early, { ...data, maxPercentages: maxFile() })).resolves.toBeDefined();
  });

  it('stops when a page with Max tags disagrees with the file', async () => {
    // The newest page tags only 2026-27 as Max.
    const tagged = await basePackage({ maxSalary: true });
    await expect(
      withExtensionEvidence(tagged, { ...data, maxPercentages: maxFile() })
    ).rejects.toThrow(/the contract page tags \[2026-27\]/);
    await expect(
      withExtensionEvidence(tagged, {
        ...data,
        maxPercentages: maxFile({ maxSeasons: [], percent: null, percentSource: null }),
      })
    ).rejects.toThrow(/the contract page tags \[2026-27\]/);
    const result = await withExtensionEvidence(tagged, {
      ...data,
      maxPercentages: maxFile({ maxSeasons: ['2026-27'] }),
    });
    expect(rowsOf(result.financial)[2].capPercent).toBe(25);
  });

  it('stops when a newly collected page has lost every Max tag', async () => {
    const page = await basePackage();
    const release = releaseOf(page);
    const observation = release.observations[0];
    const raw = JSON.parse(observation.artifactContent);
    raw.contract.statedMaxPercent = null;
    observation.artifactContent = JSON.stringify(raw);
    observation.artifactSha256 = await sha256Digest(observation.artifactContent);
    const input = { ...release };
    delete input.releaseDigest;
    const rebuilt = buildContractSourceRelease({
      ...input,
      releaseDigest: await sha256Digest(canonicalStringify(contractSourceReleaseDigestMaterial(input))),
    });
    (page.contractRelease as { artifact: string }).artifact = JSON.stringify(rebuilt);
    await expect(withExtensionEvidence(page, { ...data, maxPercentages: maxFile() })).rejects.toThrow(
      /the contract page tags \[\]/
    );
  });

  it('records nothing for a listed contract without Max Seasons', async () => {
    const result = await withExtensionEvidence(await basePackage(), {
      ...data,
      maxPercentages: maxFile({ maxSeasons: [], percent: null, percentSource: null, note: 'no note' }),
    });
    expect(releaseOf(result.financial).supplements.contractCorrections).toBeUndefined();
  });
});

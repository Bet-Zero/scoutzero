/**
 * The Bird re-sign limits by Bird type (pinned CBA2-C14.10 to C14.18, C17.1).
 * Fixture prior Regular Salary $10,000,000, minimum $1,500,000, maximum
 * $30,000,000.
 */
import { describe, expect, it } from 'vitest';
import { validateSigning } from '@/features/architect/utils/capLegalityValidation';
import {
  isBirdRightsLabel,
  parseBirthdate,
  resolveGovernedBirdResign,
} from '@/features/architect/utils/signings/governedBirdResign';
import {
  RIGHTS_FIXTURE_AS_OF_DATE,
  RIGHTS_FIXTURE_PLAYER_ID,
  RIGHTS_FIXTURE_SALARY_CAP_YEAR,
  RIGHTS_FIXTURE_TEAM_ID,
  RIGHTS_FIXTURE_WORLD_ID,
  makeRightsEstablishedEvent,
  makeRightsLedger,
} from '../../fixtures/architect/rightsHistory';

const SEASONS = ['2026-27', '2027-28', '2028-29', '2029-30', '2030-31', '2031-32'];

function resolve(
  qualifiedSeasons: number,
  salaries: number[],
  {
    birthdate = '1995-01-01',
    options = {},
    eaps,
    asOfDate = RIGHTS_FIXTURE_AS_OF_DATE,
    priorSalary = 10_000_000,
  }: { asOfDate?: string; priorSalary?: number; birthdate?: string; options?: Record<number, string>; eaps?: 'missing' } = {}
) {
  const event = makeRightsEstablishedEvent({
    qualifiedSeasons,
    amountOverrides: { 'prior-regular-salary': priorSalary },
  });
  if (eaps === 'missing') {
    event.amountRecords = event.amountRecords.filter(
      (row) => row.kind !== 'estimated-average-player-salary'
    );
  }
  return resolveGovernedBirdResign({
    ledger: makeRightsLedger(event),
    worldId: RIGHTS_FIXTURE_WORLD_ID,
    teamId: RIGHTS_FIXTURE_TEAM_ID,
    playerId: RIGHTS_FIXTURE_PLAYER_ID,
    asOfDate,
    salaryCapYear: RIGHTS_FIXTURE_SALARY_CAP_YEAR,
    birthdate,
    contract: {
      salariesByYear: salaries.map((salary, index) => ({
        season: SEASONS[index],
        salary,
        capHit: salary,
        ...(options[index] ? { option: options[index] } : {}),
      })),
    } as never,
  });
}

const reasons = (result: ReturnType<typeof resolve>) =>
  result.status === 'complete' ? [] : result.reasons;

describe('Bird re-sign limits', () => {
  it('Full Bird: up to the maximum, five seasons, 8% changes', () => {
    const ok = resolve(3, [30_000_000, 32_400_000, 34_800_000, 37_200_000, 39_600_000]);
    expect(ok).toMatchObject({
      status: 'complete',
      resign: { birdType: 'Full Bird', signedUsing: 'Bird', firstYearCeiling: 30_000_000 },
    });
    expect(reasons(resolve(3, [30_000_001]))[0]).toMatch(/above the Full Bird limit of \$30,000,000/);
    expect(reasons(resolve(3, Array(6).fill(5_000_000)))[0]).toMatch(/at most 5 seasons/);
    expect(reasons(resolve(3, [10_000_000, 10_800_001]))[0]).toMatch(/more than 8%/);
    // Decreases are limited the same way.
    expect(reasons(resolve(3, [10_000_000, 9_199_999]))[0]).toMatch(/more than 8%/);
  });

  it('Full Bird: a missing average salary does not block the re-sign', () => {
    expect(resolve(3, [12_000_000], { eaps: 'missing' }).status).toBe('complete');
  });

  it('Early Bird: 175% of prior salary, two to four seasons', () => {
    expect(resolve(2, [17_500_000, 18_900_000])).toMatchObject({
      status: 'complete',
      resign: { birdType: 'Early Bird', signedUsing: 'Early Bird', firstYearCeiling: 17_500_000 },
    });
    // Above 175% needs last season's Average Player Salary (not recorded).
    expect(resolve(2, [17_500_001, 17_500_001])).toMatchObject({
      status: 'needs-input',
      reasons: [expect.stringMatching(/Average Player Salary/)],
    });
    expect(reasons(resolve(2, [5_000_000]))[0]).toMatch(/at least two seasons/);
    // An option year does not count toward the two.
    expect(reasons(resolve(2, [5_000_000, 5_000_000], { options: { 1: 'PO' } }))[0]).toMatch(
      /at least two seasons/
    );
    expect(reasons(resolve(2, Array(5).fill(5_000_000)))[0]).toMatch(/at most 4 seasons/);
  });

  it('Non-Bird: 120% of prior salary, four seasons, 5% changes', () => {
    expect(resolve(1, [12_000_000, 12_600_000])).toMatchObject({
      status: 'complete',
      resign: { birdType: 'Non-Bird', signedUsing: 'Non-Bird', firstYearCeiling: 12_000_000 },
    });
    expect(reasons(resolve(1, [12_000_001]))[0]).toMatch(/above the Non-Bird limit of \$12,000,000/);
    expect(reasons(resolve(1, [12_000_000, 12_600_001]))[0]).toMatch(/more than 5%/);
    expect(reasons(resolve(1, Array(5).fill(5_000_000)))[0]).toMatch(/at most 4 seasons/);
  });

  it('prorates only the Non-Bird floor after opening day, keeping the annual 120% alternative', () => {
    const terms = { asOfDate: '2026-12-22', priorSalary: 1_000_000 };
    // 111 of 174 days remain. The annual minimum in this history is $1.5M.
    expect(resolve(1, [956_897], terms)).toMatchObject({
      status: 'complete',
      resign: { applicableMinimum: 956_897, firstYearCeiling: 1_800_000 },
    });
    expect(reasons(resolve(1, [956_896], terms))[0]).toMatch(/below his minimum/);
    expect(reasons(resolve(1, [1_800_001], terms))[0]).toMatch(/above the Non-Bird limit/);
  });

  it('keeps the minimum of two non-option seasons specific to Early Bird', () => {
    // General option eligibility is checked separately from the Bird terms.
    for (const seasons of [1, 3]) {
      const result = resolve(seasons, [5_000_000], { options: { 0: 'PO' } });
      expect(reasons(result).join(' ')).not.toMatch(/Early Bird/);
    }
  });

  it('refuses below the minimum, misplaced options and bonuses', () => {
    expect(reasons(resolve(3, [1_000_000]))[0]).toMatch(/below his minimum/);
    expect(reasons(resolve(3, [5_000_000, 5_000_000, 5_000_000], { options: { 1: 'TO' } }))[0]).toMatch(
      /only in its final season/
    );
  });

  it('Over-38 rule: four or more seasons reaching age 38 need input', () => {
    // Born 1990-10-01: 38 on October 1, 2028, inside a four-season contract.
    expect(reasons(resolve(3, Array(4).fill(5_000_000), { birthdate: '1990-10-01' }))[0]).toMatch(/Over-38/);
    // Born 1991-10-02: still 37 on October 1, 2029, the last season's start.
    expect(resolve(3, Array(4).fill(5_000_000), { birthdate: '1991-10-02' }).status).toBe('complete');
    expect(resolve(3, Array(3).fill(5_000_000), { birthdate: '1980-01-01' }).status).toBe('complete');
    expect(reasons(resolve(3, Array(4).fill(5_000_000), { birthdate: 'unknown' }))[0]).toMatch(/birthdate/);
  });

  it('reads labels and birthdates', () => {
    expect(['Bird Rights', 'bird rights'].every(isBirdRightsLabel)).toBe(true);
    // Sign-and-trade and saved-contract labels keep their own routes.
    expect(['None', 'Rights', 'Full MLE', 'Full Bird', 'FULL_BIRD', 'Bird', 'Early Bird'].some(isBirdRightsLabel)).toBe(false);
    expect(parseBirthdate('Aug 28, 1986')).toBe('1986-08-28');
    expect(parseBirthdate('1986-08-28')).toBe('1986-08-28');
    expect(parseBirthdate('28/08/1986')).toBeNull();
  });

  it('the older checker leaves the maximum to the rights history for a Bird re-sign', () => {
    // A recorded applicable maximum can exceed the ordinary 35% tier (e.g.
    // 105% of a prior max salary); the Bird resolver enforces that maximum.
    const check = (signedUsing: string | null, withLedger: boolean) =>
      validateSigning({
        team: {
          teamCode: 'DET',
          players: [],
          roster: [],
          ...(withLedger ? { rightsLedger: makeRightsLedger() } : {}),
        },
        player: { player_id: 'p', name: 'P', displayName: 'P', bio: { experience: 15 } },
        contract: {
          contractType: 'Standard',
          exceptionType: signedUsing ?? undefined,
          salariesByYear: [{ season: '2026-27', salary: 70_000_000, capHit: 70_000_000 }],
        },
        signedUsing,
        year: 2027,
      } as never).violations.map((violation) => violation.rule);
    expect(check('Bird Rights', true)).not.toContain('max_salary_violation');
    expect(check('Bird Rights', true)).not.toContain('cap_hold_signing_violation');
    // Without a rights history the label gets no special treatment.
    expect(check('Bird Rights', false)).toContain('max_salary_violation');
  });
});

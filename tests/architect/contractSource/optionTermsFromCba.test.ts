import { describe, expect, it } from 'vitest';

import type { ContractSalaryTerm, GovernedContractTerms } from '@/schemas/governedContractState';
import { GovernedOptionDecisionTermsZ } from '@/schemas/governedContractState';
import {
  applyOptionFacts,
  applyRfaRelevance,
  rookieScaleOptionDeadlineDate,
} from '@/features/architect/utils/contractSource/optionTermsFromCba';

const unknown = { precision: 'unknown' as const, value: null, rawValue: null };
const row = (season: string, option: 'TO' | 'PO' | null = null, optionUsed: boolean | null = null): ContractSalaryTerm => ({
  season, salary: 5_000_000, capHit: 5_000_000, guaranteed: true, guaranteedAmount: 5_000_000,
  option, optionHolder: option === 'TO' ? 'team' : option ? 'player' : null, optionUsed,
  optionDecisionDate: unknown, optionDecisionDeadline: unknown, optionDecisionTerms: null,
  tradeBonus: null, incentives: { likely: 0, unlikely: 0, criteriaEvidence: 'known' },
  guaranteeSchedule: [], voidedByExtension: false, voidedOn: unknown,
});
const terms = (salaries: ContractSalaryTerm[], isRookieScale = false, isExtension = false) =>
  ({ isRookieScale, isExtension, salaries } as unknown as GovernedContractTerms);
const none = { decisions: [] };

describe('option deadlines and terms from the CBA', () => {
  it('dates Rookie Scale Team Options October 31 two years ahead, moved off weekends', () => {
    expect(rookieScaleOptionDeadlineDate(2028)).toBe('2026-11-02'); // Oct 31, 2026 is a Saturday
    expect(rookieScaleOptionDeadlineDate(2029)).toBe('2027-11-01'); // a Sunday
    expect(rookieScaleOptionDeadlineDate(2030)).toBe('2028-10-31'); // a Tuesday
  });

  it('gives rookie and ordinary options their CBA deadlines and complete terms', () => {
    const rookie = terms([row('2025-26'), row('2026-27'), row('2027-28', 'TO'), row('2028-29', 'TO')], true);
    applyOptionFacts(rookie, { playerId: 'p', draftRound: 1, decisions: none });
    expect(rookie.salaries[2].optionDecisionDeadline.value).toBe('2026-11-02T17:00:00-05:00');
    expect(rookie.salaries[3].optionDecisionDeadline.value).toBe('2027-11-01T17:00:00-04:00');
    expect(rookie.salaries[3].optionDecisionTerms).toMatchObject({
      conditional: false,
      rookieScaleOptionOrdinal: 'fourth',
      rookieScaleFourthSeasonTermsMatchThird: true,
      noticeRecipient: 'player',
    });
    const veteran = terms([row('2026-27'), row('2027-28'), row('2028-29', 'PO')]);
    applyOptionFacts(veteran, { playerId: 'p', draftRound: 1, decisions: none });
    expect(veteran.salaries[2].optionDecisionDeadline.value).toBe('2028-06-29T17:00:00-04:00');
    const poTerms = veteran.salaries[2].optionDecisionTerms!;
    expect(GovernedOptionDecisionTermsZ.parse(poTerms)).toBeTruthy();
    expect(poTerms).toMatchObject({
      playerOptionProtectionAlternative: 'A',
      preExerciseProtectionApplies: true,
      rookieScaleOptionOrdinal: null,
      noticeRecipient: 'team',
      contractEndsAt: { value: '2028-06-30T23:59:59-04:00' },
    });
  });

  it('treats a rookie-scale extension and a second-round contract as ordinary', () => {
    const extension = terms([row('2025-26'), row('2026-27'), row('2027-28'), row('2028-29', 'TO')], true, true);
    applyOptionFacts(extension, { playerId: 'p', draftRound: 1, decisions: none });
    expect(extension.salaries[3].optionDecisionDeadline.value).toBe('2028-06-29T17:00:00-04:00');
    expect(extension.salaries[3].optionDecisionTerms?.rookieScaleOptionOrdinal).toBeNull();
    const secondRound = terms([row('2024-25'), row('2025-26'), row('2026-27'), row('2027-28', 'TO')], true);
    applyOptionFacts(secondRound, { playerId: 'p', draftRound: 2, decisions: none });
    expect(secondRound.isRookieScale).toBe(false);
    expect(secondRound.salaries[3].optionDecisionDeadline.value).toBe('2027-06-29T17:00:00-04:00');
  });

  it('applies recorded decisions and leaves decided options alone', () => {
    const contract = terms([row('2024-25'), row('2025-26'), row('2026-27', 'TO', true), row('2027-28', 'TO')], true);
    applyOptionFacts(contract, {
      playerId: 'cody_williams',
      draftRound: 1,
      decisions: { decisions: [{ playerId: 'cody_williams', season: '2027-28', option: 'TO', exercised: false, decidedBy: '2026-11-02', source: 'owner, 2026-12-07' }] },
    });
    expect(contract.salaries[3]).toMatchObject({ optionUsed: false, optionDecisionDate: { value: '2026-11-02', rawValue: 'owner, 2026-12-07' }, optionDecisionTerms: null });
    expect(contract.salaries[2].optionDecisionTerms).toBeNull();
  });

  it('says whether declining makes the player a Restricted Free Agent (CBA XI §4(b))', () => {
    const contract = terms([row('2026-27'), row('2027-28', 'PO')]);
    applyOptionFacts(contract, { playerId: 'p', draftRound: 2, decisions: none });
    const identity = { releaseId: 'r' };
    applyRfaRelevance(contract, { yearsOfService: 2, salaryCapYear: 2027, factsThrough: '2026-11-14', sourceIdentity: identity });
    // 2 through 2025-26, plus 2026-27: 3 at the June 30 after the contract's last Season.
    expect(contract.salaries[1].optionDecisionTerms?.rfaRelevanceEvidence).toMatchObject({
      status: 'derived', declineFreeAgencyStatus: 'RFA', salaryCapYear: 2028,
      observedAt: { precision: 'date', value: '2026-11-14' },
    });
    applyRfaRelevance(contract, { yearsOfService: 3, salaryCapYear: 2027, factsThrough: '2026-11-14', sourceIdentity: identity });
    expect(contract.salaries[1].optionDecisionTerms?.rfaRelevanceEvidence).toMatchObject({ declineFreeAgencyStatus: 'UFA' });
    applyRfaRelevance(contract, { yearsOfService: null, salaryCapYear: 2027, factsThrough: '2026-11-14', sourceIdentity: identity });
    expect(contract.salaries[1].optionDecisionTerms?.rfaRelevanceEvidence).toMatchObject({ status: 'unknown', declineFreeAgencyStatus: null });
  });
});

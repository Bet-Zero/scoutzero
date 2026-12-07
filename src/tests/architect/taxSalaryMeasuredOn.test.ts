/**
 * Before the last Regular Season game, Tax Salary has no value by rule
 * (CBA2-C08.1). It reads "measured <date>", not "needs input".
 */
import { describe, expect, it } from 'vitest';
import {
  taxSalaryMeasuredDateLabel,
  taxSalaryMeasuredOn,
} from '@/features/architect/utils/capTotals/projectTaxPosition';
import { deriveCapPosturePanel } from '@/features/architect/cockpit/teamPlanTrustPanelModel';
import { buildCapPostureAnswer } from '@/features/architect/guidedQuestions/answerTeamStatus';
import type { ArchitectWorkspaceContext } from '@/features/architect/GMDashboard/hooks/useArchitectWorkspaceContext';
import type { SalaryBooksSnapshot } from '@/schemas/salaryBooks';

const books: SalaryBooksSnapshot = {
  version: 1,
  status: 'needs-input',
  context: { asOfDate: '2026-11-14T00:00:00-05:00', salaryCapYear: 2027, teamId: 'CHI' },
  governedInputs: null,
  ledgers: {
    teamSalary: { kind: 'team-salary', status: 'complete', total: 180_000_000, lineItems: [] },
    apronTeamSalary: { kind: 'apron-team-salary', status: 'complete', total: 181_000_000, lineItems: [] },
    taxSalary: {
      kind: 'tax-salary',
      status: 'needs-input',
      total: null,
      lineItems: [],
      reason: 'Start of last regular-season game',
      missingInputs: ['baseline'],
    },
  },
};

const workspace = (taxSalaryMeasuredOn: string | null) =>
  ({
    mode: { kind: 'sandbox', worldId: null },
    seasons: {
      viewingSeasonDiffersFromWorldSeason: false,
      authoritativeWorldSeasonStatus: 'available',
    },
    roster: { status: 'available', count: 15, standardCount: 15, twoWayCount: 0, source: 'players' },
    cap: {
      status: 'available',
      season: 2027,
      seasonLabel: '2026-27',
      teamSalary: 180_000_000,
      apronTeamSalary: 181_000_000,
      taxSalary: null,
      books: {
        teamSalary: { status: 'available', value: 180_000_000, reason: null },
        apronTeamSalary: { status: 'available', value: 181_000_000, reason: null },
        taxSalary: { status: 'needs-input', value: null, reason: 'Start of last regular-season game' },
      },
      taxSalaryMeasuredOn,
      salaryCap: 165_000_000,
      capSpace: -15_000_000,
      luxuryTax: 201_000_000,
      taxSpace: null,
      firstApron: 209_000_000,
      firstApronSpace: 28_000_000,
      secondApron: 222_000_000,
      secondApronSpace: 41_000_000,
      isOverCap: true,
      isOverTax: null,
      isAtOrAboveFirstApron: false,
      isAboveSecondApron: false,
      source: 'salaryBooks',
    },
  }) as unknown as ArchitectWorkspaceContext;

describe('Tax Salary measurement date', () => {
  it('is the recorded last Regular Season day while it is ahead', () => {
    expect(taxSalaryMeasuredOn(books)).toBe('2027-04-11');
    expect(taxSalaryMeasuredDateLabel('2027-04-11')).toBe('Apr 11, 2027');
  });

  it('is null on or after that day, when complete, or without a date', () => {
    const on = { ...books, context: { ...books.context!, asOfDate: '2027-04-11T00:00:00-04:00' } };
    expect(taxSalaryMeasuredOn(on)).toBeNull();
    const complete: SalaryBooksSnapshot = {
      ...books,
      ledgers: {
        ...books.ledgers,
        taxSalary: { kind: 'tax-salary', status: 'complete', total: 182_000_000, lineItems: [] },
      },
    };
    expect(taxSalaryMeasuredOn(complete)).toBeNull();
    expect(taxSalaryMeasuredOn({ ...books, context: null })).toBeNull();
  });

  it('does not flag the salary books as needing input', () => {
    const panel = deriveCapPosturePanel(workspace('2027-04-11'));
    expect(panel.statusLabel).toBe('Over salary cap');
    expect(panel.detail).toContain('Tax Salary measured Apr 11, 2027');
    expect(deriveCapPosturePanel(workspace(null)).statusLabel).toBe('Salary books need input');
  });

  it('answers the cap question with the measurement date', () => {
    const answer = buildCapPostureAnswer(workspace('2027-04-11'));
    expect(answer.status).toBe('available');
    expect(answer.evidence.map((chip) => chip.label)).toContain('Tax Salary: measured Apr 11, 2027');
    expect(buildCapPostureAnswer(workspace(null)).status).toBe('unavailable');
  });
});

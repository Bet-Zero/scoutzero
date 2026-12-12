import { describe, expect, it } from 'vitest';
import {
  firstYearMinimum,
  minimumAnnualSalaryScale,
} from '@/features/architect/utils/governedSeason/minimumAnnualSalaryScale';

describe('Minimum Annual Salary Scale (CBA I §1(jj), Exhibit C)', () => {
  it('reproduces the published and recorded minimum amounts', () => {
    const at = (year: number, yos: number) =>
      firstYearMinimum(minimumAnnualSalaryScale(year)!, yos);
    // 2023-24 and 2024-25 ten-plus minimums; 2025-26 zero and ten-plus.
    expect(at(2024, 0)).toBe(1_119_563);
    expect(at(2024, 10)).toBe(3_196_448);
    expect(at(2025, 10)).toBe(3_303_771);
    expect(at(2026, 0)).toBe(1_272_870);
    expect(at(2026, 10)).toBe(3_634_153);
    // 2026-27 cells recorded on one-year Minimum Contracts.
    expect(at(2027, 2)).toBe(2_449_421);
    expect(at(2027, 4)).toBe(2_625_627);
    expect(at(2027, 5)).toBe(2_845_883);
    expect(at(2027, 6)).toBe(3_066_143);
    expect(at(2027, 8)).toBe(3_506_659);
    expect(at(2027, 9)).toBe(3_524_115);
    expect(at(2027, 10)).toBe(3_876_529);
    expect(at(2027, 14)).toBe(3_876_529);
  });

  it('keeps every Years of Service row and contract year', () => {
    const scale = minimumAnnualSalaryScale(2027)!;
    expect(scale.map((row) => row.length)).toEqual([
      1, 2, 3, 4, 5, 5, 5, 5, 5, 5, 5,
    ]);
  });

  it('is unavailable before 2023-24 or without a governed Salary Cap', () => {
    expect(minimumAnnualSalaryScale(2023)).toBeNull();
    expect(minimumAnnualSalaryScale(2040)).toBeNull();
  });
});

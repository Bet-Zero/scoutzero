import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

function readSource(relativePath: string): string {
  return readFileSync(resolve(process.cwd(), relativePath), 'utf-8');
}

/**
 * The old Sandbox's unsaved local trade Apply is gone. A trade commits to the
 * open Sandbox or World through the authoritative writer; with neither open,
 * nothing is applied.
 */
describe('Trade apply without an unsaved local path', () => {
  it('commits through the authoritative writer and otherwise applies nothing', () => {
    const source = readSource(
      'src/features/architect/GMDashboard/hooks/useArchitectActions.tradeActions.ts'
    );

    const regionStart = source.indexOf(
      'const buildTradeExecutionHandoff = useCallback('
    );
    const regionEnd = source.indexOf('const handleSign = useCallback(');
    expect(regionStart).toBeGreaterThan(-1);
    expect(regionEnd).toBeGreaterThan(regionStart);
    const region = source.slice(regionStart, regionEnd);

    expect(region).toContain('const commitTradeExecutionHandoff = useCallback(');
    expect(region).toContain('runAuthoritativeWorldMutationWithDashboardSync(');
    expect(region).toContain('draftReviewAuthority: review.authority');
    expect(region).toContain(
      'await commitTradeExecutionHandoff(tradeExecutionHandoff, review);'
    );
    expect(region).toContain(
      "toast.error('Sandbox is not open on this browser yet. Nothing was applied.');"
    );

    // No local apply: no base-team load, local compute or direct state write.
    expect(region).not.toContain('applyTradeExecutionHandoffToBaseState');
    expect(region).not.toContain('loadWorldTeamData(');
    expect(region).not.toContain('computeWorldMutation({');
    expect(region).not.toContain('setTeamCapSheetSafe(');
  });
});

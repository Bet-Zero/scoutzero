/**
 * The cleaning rules for the public Sandbox starting data. The full build
 * (with parity against the private package) runs in
 * scripts/architect/buildPublicSandboxStart.cli.ts on the private inputs.
 */
import { describe, expect, it } from 'vitest';
import {
  SOURCE_TRACE,
  assertNoSourceTraces,
  neutralReleaseId,
  neutralString,
} from '../../scripts/architect/publicSandboxStart';

const ids = {
  from: 'salaryswish-simulation-2026-11-14',
  to: 'scoutzero-start-2026-11-14',
};

describe('public Sandbox starting data cleaning', () => {
  it('maps release, contract and observation identities to neutral names', () => {
    expect(neutralReleaseId(ids.from)).toBe(ids.to);
    expect(() => neutralReleaseId('other-release')).toThrow();
    expect(
      neutralString('salaryswish:aaron-gordon:october-21-2024:2026-27', ids, null)
    ).toBe('sz:aaron-gordon:october-21-2024:2026-27');
    expect(neutralString('SalarySwish', ids, null)).toBe('retained-source');
    expect(
      neutralString(`${ids.from} v1 sha256:${'a'.repeat(64)}`, ids, {
        from: `sha256:${'a'.repeat(64)}`,
        to: `sha256:${'b'.repeat(64)}`,
      })
    ).toBe(`${ids.to} v1 sha256:${'b'.repeat(64)}`);
  });

  it('rewords source-named notes without changing their meaning', () => {
    expect(
      neutralString(
        'SalarySwish-derived retained scraper output is reproducible source evidence, not league certification.',
        ids,
        null
      )
    ).toBe(
      'Retained source output is reproducible source evidence, not league certification.'
    );
    const note =
      'SIMULATION: 2026-27 SIMULATION correction: Site A and Site B report identify a Second Apron hard cap after salary aggregation and Taxpayer MLE use; conflicts with SalarySwish label. https://example.test/a';
    const cleaned = neutralString(note, ids, null);
    expect(cleaned).toBe(
      'SIMULATION: 2026-27 SIMULATION correction: public reports identify a Second Apron hard cap after salary aggregation and Taxpayer MLE use; not a certified source determination.'
    );
    expect(SOURCE_TRACE.test(cleaned)).toBe(false);
  });

  it('fails the build on any remaining source trace', () => {
    expect(() =>
      assertNoSourceTraces({ note: 'see https://example.test' }, 'Test')
    ).toThrow(/source trace/);
    expect(() =>
      assertNoSourceTraces({ path: 'player-scrape/x.json' }, 'Test')
    ).toThrow(/source trace/);
    expect(() =>
      assertNoSourceTraces({ sourceRefs: ['realgm.html:HOU:2027'] }, 'Test')
    ).toThrow(/source trace/);
    expect(() => assertNoSourceTraces({ freeAgency: 'UFA' }, 'Test')).not.toThrow();
  });

  it('rewords pick references and snapshot notes', () => {
    expect(neutralString('realgm.html:HOU:2027:abc', ids, null)).toBe(
      'pick-source:HOU:2027:abc'
    );
    expect(
      neutralString(
        `private source snapshot sha256:${'c'.repeat(64)} captured 2026-11-14T09:03:37.141Z`,
        ids,
        null
      )
    ).toBe(`retained source record sha256:${'c'.repeat(64)}`);
    expect(
      neutralString('SIMULATION: source snapshot hard-cap label (First Apron)', ids, null)
    ).toBe('SIMULATION: retained hard-cap label (First Apron)');
  });
});

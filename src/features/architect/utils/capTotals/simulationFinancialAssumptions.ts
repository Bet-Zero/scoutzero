import type { TeamSalaryBookInputs } from '@/schemas/salaryBooks';
import { SimulationFinancialAssumptionsZ } from '@/schemas/simulationFinancialAssumptions';
import type { SalaryLedgerInput, SalaryLedgerKind } from './datedSalaryLedgers';
import { resolveRegularSeasonCalendar } from '../governedSeason/regularSeasonCalendar';

/** Only fill explicitly selected, unidentified rare categories, from the
 * starting day through that season's last Regular Season day (a World or
 * Sandbox moved forward within the season keeps the same dated assumption). A signal
 * active on the starting day or on the scenario date still blocks it. All
 * other missing evidence and all known rows retain their original semantics.
 */
export function resolveSimulationApronInputs(
  inputs: TeamSalaryBookInputs | null,
  teamCode: string | null,
  asOfDate: string | null
): SalaryLedgerInput<SalaryLedgerKind> | undefined {
  const original = inputs?.apronAdjustments;
  if (!inputs?.simulationAssumptions) {
    // A generated assumption row is never independently admissible as a fact.
    if (
      original?.status === 'ready' &&
      original.lineItems.some(
        (l) => l.source.authority === 'simulation-assumption'
      )
    )
      return blocked('Simulation rows require their dated assumption record.');
    return original;
  }
  const parsed = SimulationFinancialAssumptionsZ.safeParse(
    inputs.simulationAssumptions
  );
  const scenarioDate = asOfDate ? asOfDate.slice(0, 10) : '';
  if (
    !parsed.success ||
    !asOfDate ||
    parsed.data.teamCode !== teamCode ||
    !withinAssumptionWindow(parsed.data.asOfDate, scenarioDate, teamCode)
  )
    return blocked(
      'The SIMULATION assumption requires its original team and a date from its starting day through that Regular Season.'
    );
  if (original?.status !== 'ready') return original;
  const policy = parsed.data;
  const activeOn = (
    s: (typeof policy.signals)[number],
    date: string
  ): boolean =>
    (!s.effectiveFrom || s.effectiveFrom <= date) &&
    (!s.effectiveUntil || date < s.effectiveUntil);
  const active = (s: (typeof policy.signals)[number]): boolean =>
    activeOn(s, policy.asOfDate) || activeOn(s, scenarioDate);
  if (
    original.lineItems.some(
      (l) => l.source.authority === 'simulation-assumption'
    )
  )
    return blocked(
      'Simulation rows must be derived from the retained assumption record.'
    );
  if (
    policy.signals.some((s) => s.status === 'credible-unresolved' && active(s))
  )
    return blocked(
      'A credible unresolved signal requires review before simulation admission.'
    );
  for (const category of policy.categories) {
    if (original.lineItems.some((l) => l.canonLeafIds.includes(category)))
      return blocked(
        'A known financial category cannot be replaced by an unidentified-exposure assumption.'
      );
    if (
      policy.signals.some((s) => s.category === category && active(s))
    )
      return blocked(
        'A documented liability or credible unresolved signal prevents the SIMULATION assumption.'
      );
  }
  return {
    status: 'ready',
    lineItems: [
      ...original.lineItems,
      ...policy.categories.map((category) => ({
        id: `simulation:${teamCode}:${policy.asOfDate}:${category}`,
        ledger: 'apron-team-salary' as const,
        label: `SIMULATION — unidentified ${category === 'CBA2-C07.4' ? 'grievance exposure' : 'first-round Required Tenders'} assumed not applicable`,
        amount: 0,
        effectiveFrom: asOfDate,
        canonLeafIds: [category],
        source: {
          authority: 'simulation-assumption' as const,
          reference: `${policy.policy}; evidence checked ${policy.checkedAt}; reconciled input ${policy.reconciledInputSha256}; ${policy.evidenceReferences.join('; ')}`,
        },
      })),
    ],
  };
}
/**
 * The starting day itself, or a later date through the last Regular Season
 * day of that season. Nothing the simulation models creates these exposures in
 * between; after the season ends (draft, offseason) the assumption is not
 * carried forward and the input is needed again.
 */
function withinAssumptionWindow(
  startDate: string,
  scenarioDate: string,
  teamCode: string | null
) {
  if (scenarioDate === startDate) return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(scenarioDate) || scenarioDate < startDate)
    return false;
  const calendar = resolveRegularSeasonCalendar(startDate, teamCode);
  return Boolean(
    calendar &&
      startDate <= calendar.closing &&
      scenarioDate <= calendar.closing
  );
}

function blocked(reason: string): SalaryLedgerInput<SalaryLedgerKind> {
  return {
    status: 'needs-input',
    missingInputs: ['salaryBookInputs.simulationAssumptions'],
    reason,
  };
}

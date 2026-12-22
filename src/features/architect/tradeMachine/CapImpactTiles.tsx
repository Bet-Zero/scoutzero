import React, { useMemo } from 'react';
import { formatMillions } from '@/shared/utils/formatting';
import { getSalaryForYear } from '@/features/architect/utils/tradeHelpers';
import { createCanonicalTeamTotalsSnapshot } from '@/features/architect/utils/capTotals';
import {
  projectTaxPosition,
  taxSalaryMeasuredDateLabel,
  taxSalaryMeasuredOnForDisplay,
} from '@/features/architect/utils/capTotals/projectTaxPosition';
import {
  describeCapHoldsNeedingInput,
  governedCapHoldsNeedingInput,
  reportedCapEstimate,
} from '@/features/architect/utils/governedCapHoldNeedsInput';
import { normalizeYearInput } from '@/features/architect/utils/tradeMachine/utils/seasonUtils';
import { Lock } from 'lucide-react';
import { getHardCapStatus } from '@/features/architect/utils/tradeMachine/utils/hardCapStatus';

type YearKeyLike = string | number;

type TradeAssetLike = Record<string, unknown>;

type CapTotalsTeamLike = NonNullable<Parameters<typeof createCanonicalTeamTotalsSnapshot>[0]>;
type TeamLike = Record<string, unknown> & {
  id?: string | number | null;
  teamId?: string | number | null;
};

type SnapshotLike = {
  /** Validator's Apron Team Salary after the trade (pre-trade Apron Team
   *  Salary − outgoing + incoming matching salary): the figure the apron
   *  rules judge. */
  projectedSalary?: number | null;
  /** Validator's Apron Team Salary before the trade; null when its book is
   *  incomplete, which also makes the after-trade figure unusable. */
  preTradeApronTeamSalary?: number | null;
};

const finiteMoney = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

interface CapImpactTilesProps {
  team?: TeamLike | null;
  sends?: TradeAssetLike[];
  incomingPlayers?: TradeAssetLike[];
  yearKey: YearKeyLike;
  worldId?: string | null;
  worldLineage?: readonly string[];
  rightsLedgerWorldVersion?: number | null;
  asOfDate?: string | null;
  snapshot?: SnapshotLike | null;
  compact?: boolean;
  isValidating?: boolean;
}

export const CapImpactTiles = ({
  team,
  sends = [],
  incomingPlayers = [],
  yearKey,
  worldId = null,
  worldLineage,
  rightsLedgerWorldVersion = null,
  asOfDate = null,
  snapshot = null,
  compact = false,
  isValidating = false,
}: CapImpactTilesProps) => {
  const normalizedYear = normalizeYearInput(yearKey)?.endYear ?? null;
  const baselineTotals = useMemo(
    () =>
      team && normalizedYear
        ? createCanonicalTeamTotalsSnapshot(team as CapTotalsTeamLike, normalizedYear, {
            asOfDate,
          })
        : null,
    [asOfDate, normalizedYear, team]
  );

  const { salaryOut, salaryIn } = useMemo(
    () => ({
      salaryOut: getSalaryForYear(sends, yearKey),
      salaryIn: getSalaryForYear(incomingPlayers, yearKey),
    }),
    [sends, incomingPlayers, yearKey]
  );

  // TMUI-02: all hooks run above this guard (no early return before hooks)
  if (!team || !baselineTotals) return null;

  const {
    salaryCap,
    capHoldsTotal: baselineCapHolds,
    teamSalary: baselineTeamSalary,
    apronTeamSalary,
    taxSalary,
  } = baselineTotals;
  // Same rule as the header: before the last Regular Season game, Tax Salary
  // has no value yet by rule, so show when it is measured, not "Needs input".
  const taxMeasuredOn =
    taxSalary === null
      ? taxSalaryMeasuredOnForDisplay(baselineTotals.salaryBooks)
      : null;
  const teamId = String(team.teamCode ?? team.abbreviation ?? team.id ?? '');
  const hardCapStatus = getHardCapStatus(team, {
    capSettings: {
      firstApron: baselineTotals.firstApron,
      secondApron: baselineTotals.secondApron,
    },
    containingTeamCode: teamId,
    salaryCapYear: normalizedYear,
    worldLineage,
  });
  const holds = worldId && teamId && normalizedYear
    ? governedCapHoldsNeedingInput(team as CapTotalsTeamLike,
        { worldId, teamId, asOfDate, worldVersion: rightsLedgerWorldVersion }, normalizedYear)
    : [];
  const estimate = reportedCapEstimate(holds, baselineTotals);
  const unverified = holds.length > 0 && !estimate;
  const taxPosition = taxMeasuredOn && !unverified
    ? projectTaxPosition(baselineTotals.salaryBooks)
    : null;
  const projectedSalary = unverified || baselineTeamSalary === null
    ? null
    : baselineTeamSalary - salaryOut + salaryIn;

  const capSpace =
    projectedSalary !== null ? salaryCap - projectedSalary : null;
  // After a current validation, show the Apron Team Salary the trade check
  // judged; otherwise today's figure, labelled so it isn't read as projected.
  const postTradeApronTeamSalary =
    snapshot &&
    !isValidating &&
    finiteMoney(snapshot.preTradeApronTeamSalary) !== null
      ? finiteMoney(snapshot.projectedSalary)
      : null;
  const shownApronTeamSalary = postTradeApronTeamSalary ?? apronTeamSalary;
  const apronHasTrade = sends.length > 0 || incomingPlayers.length > 0;
  const capHoldsTotal = baselineCapHolds;
  const estimated = Boolean(estimate) || apronHasTrade;
  const taxRoom = taxPosition && projectedSalary !== null
    ? -taxPosition.distanceFromTaxLevel
    : null;

  return (
    <div
      data-apron-team-salary={apronTeamSalary ?? 'needs-input'}
      data-post-trade-apron-team-salary={postTradeApronTeamSalary ?? undefined}
      data-tax-salary={taxSalary ?? 'needs-input'}
    >
      <div
        className={`grid ${compact ? 'grid-cols-2' : 'grid-cols-4'} gap-2 text-[11px] transition-opacity ${isValidating ? 'opacity-60' : 'opacity-100'}`}
      >
        <div className="bg-cockpit-inlay rounded-md p-2 text-center border border-cockpit-edge">
          <div className="text-cockpit-text-muted">{estimated && projectedSalary !== null ? 'EST. TEAM SALARY' : 'TEAM SALARY'}</div>
          <div className="text-cockpit-text-primary font-bold text-sm tabular-nums">
            {projectedSalary !== null
              ? formatMillions(projectedSalary, 1)
              : 'Needs input'}
          </div>
        </div>
        <div className="bg-cockpit-inlay rounded-md p-2 text-center border border-cockpit-edge">
          <div className="text-cockpit-text-muted">{estimated && projectedSalary !== null ? 'EST. CAP SPACE' : 'CAP SPACE'}</div>
          <div
            className={`font-bold text-sm tabular-nums ${
              capSpace !== null
                ? capSpace < 0
                  ? 'text-cockpit-danger'
                  : 'text-cockpit-safe'
                : 'text-cockpit-text-muted'
            }`}
          >
            {capSpace !== null ? formatMillions(capSpace, 1) : 'Needs input'}
          </div>
        </div>
        <div className="bg-cockpit-inlay rounded-md p-2 text-center border border-cockpit-edge relative">
          <div className="text-cockpit-text-muted">APRON TEAM SALARY</div>
          <div
            className={`font-bold text-sm tabular-nums ${
              shownApronTeamSalary !== null ? 'text-cockpit-text-primary' : 'text-cockpit-text-muted'
            }`}
            data-testid="cap-impact-apron-value"
          >
            {shownApronTeamSalary !== null
              ? formatMillions(shownApronTeamSalary, 1)
              : 'Needs input'}
          </div>
          {apronHasTrade && shownApronTeamSalary !== null && (
            <div
              className="text-[9px] text-cockpit-text-muted"
              data-testid="cap-impact-apron-basis"
            >
              {postTradeApronTeamSalary !== null
                ? 'After trade'
                : 'Before trade · validate to update'}
            </div>
          )}
          {hardCapStatus.isHardCapped && (
            <div className="mt-1 flex items-center justify-center gap-1 text-[10px] text-cockpit-watch"
              title={hardCapStatus.reason ?? undefined}>
              <Lock size={10} className="shrink-0" />
              {hardCapStatus.hardCapCeilingLabel
                ? `Hard capped at ${hardCapStatus.hardCapCeilingLabel}`
                : 'Hard cap in effect'}
            </div>
          )}
        </div>
        <div className="bg-cockpit-inlay rounded-md p-2 text-center border border-cockpit-edge relative">
          <div className="text-cockpit-text-muted">{taxRoom !== null ? 'EST. TAX ROOM' : 'TAX SALARY'}</div>
          <div
            className={`font-bold text-sm tabular-nums ${
              taxSalary !== null || taxRoom !== null ? 'text-cockpit-text-primary' : 'text-cockpit-text-muted'
            }`}
          >
            {taxSalary !== null
              ? formatMillions(taxSalary, 1)
              : taxRoom !== null
                ? formatMillions(taxRoom, 1)
                : taxMeasuredOn ? 'Pending' : 'Needs input'}
          </div>
        </div>
      </div>
      {taxMeasuredOn && (
        <div className="text-[10px] text-cockpit-text-secondary text-center mt-1">
          {taxRoom !== null && (apronHasTrade ? 'Tax room before trade, before adjustments. ' : 'Tax room before adjustments. ')}
          Tax Salary · <span>Measured {taxSalaryMeasuredDateLabel(taxMeasuredOn)}</span>
        </div>
      )}
      {holds.length > 0 && (
        <p className="text-[11px] text-cockpit-watch mt-1">
          {estimate?.detail ?? describeCapHoldsNeedingInput(holds)}
        </p>
      )}
      {isValidating && (
        <div className="text-[10px] text-cockpit-info italic text-center mt-1 flex items-center justify-center gap-1">
          <span className="inline-block w-1.5 h-1.5 rounded-full bg-cockpit-info animate-pulse" />
          Validating...
        </div>
      )}
      {!unverified && capHoldsTotal > 0 && (
        <div className="text-[10px] text-cockpit-text-muted text-center mt-1">
          Free Agent Amounts included in Team Salary: {formatMillions(capHoldsTotal, 1)}
        </div>
      )}
    </div>
  );
};

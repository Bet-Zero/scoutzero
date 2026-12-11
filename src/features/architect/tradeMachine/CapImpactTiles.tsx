import React, { useMemo } from 'react';
import { formatMillions } from '@/shared/utils/formatting';
import { getSalaryForYear } from '@/features/architect/utils/tradeHelpers';
import { createCanonicalTeamTotalsSnapshot } from '@/features/architect/utils/capTotals';
import {
  taxSalaryMeasuredDateLabel,
  taxSalaryMeasuredOnForDisplay,
} from '@/features/architect/utils/capTotals/projectTaxPosition';
import { normalizeYearInput } from '@/features/architect/utils/tradeMachine/utils/seasonUtils';
import { Lock } from 'lucide-react';
import {
  isHardCappedAtFirstApron,
  isHardCappedAtSecondApron,
  getFirstApronHardCapReason,
} from '@/features/architect/utils/hardCapUtils';

type YearKeyLike = string | number;

type TradeAssetLike = Record<string, unknown>;

type CapTotalsTeamLike = NonNullable<Parameters<typeof createCanonicalTeamTotalsSnapshot>[0]>;
type HardCapTeamLike = NonNullable<
  Parameters<typeof isHardCappedAtFirstApron>[0]
>;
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

  const hardCapStatus = useMemo(
    () =>
      team
        ? {
            isFirstApronHardCapped: isHardCappedAtFirstApron(
              team as HardCapTeamLike,
              yearKey
            ),
            isSecondApronHardCapped: isHardCappedAtSecondApron(
              team as HardCapTeamLike
            ),
            firstApronReason: isHardCappedAtFirstApron(
              team as HardCapTeamLike,
              yearKey
            )
              ? getFirstApronHardCapReason(team as HardCapTeamLike)
              : '',
          }
        : {
            isFirstApronHardCapped: false,
            isSecondApronHardCapped: false,
            firstApronReason: '',
          },
    [team, yearKey]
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
  const { isFirstApronHardCapped, isSecondApronHardCapped, firstApronReason } =
    hardCapStatus;

  const projectedSalary = baselineTeamSalary === null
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
          <div className="text-cockpit-text-muted">TEAM SALARY</div>
          <div className="text-cockpit-text-primary font-bold text-sm tabular-nums">
            {projectedSalary !== null
              ? formatMillions(projectedSalary, 1)
              : 'Needs input'}
          </div>
        </div>
        <div className="bg-cockpit-inlay rounded-md p-2 text-center border border-cockpit-edge">
          <div className="text-cockpit-text-muted">CAP SPACE</div>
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
          {(isFirstApronHardCapped || isSecondApronHardCapped) && (
            <div className="absolute bottom-1 left-1 group">
              <div className="bg-cockpit-raised border border-cockpit-edge rounded-md p-0.5 shadow-md backdrop-blur-md">
                <Lock size={10} className="text-cockpit-text-primary" />
              </div>
              <div className="hidden group-hover:block absolute bottom-full left-0 mb-2 w-48 p-2 bg-cockpit-raised border border-cockpit-edge shadow-xl rounded-md z-50 pointer-events-none text-center">
                <div className="text-[10px] font-bold text-cockpit-text-primary mb-0.5">
                  Hard Capped at {isSecondApronHardCapped ? '2nd' : '1st'} Apron
                </div>
                <div className="text-[10px] text-cockpit-text-muted leading-tight">
                  {isSecondApronHardCapped
                    ? 'Apron Team Salary is measured against the second-apron ceiling.'
                    : firstApronReason}
                </div>
              </div>
            </div>
          )}
        </div>
        <div className="bg-cockpit-inlay rounded-md p-2 text-center border border-cockpit-edge relative">
          <div className="text-cockpit-text-muted">TAX SALARY</div>
          <div
            className={`font-bold text-sm tabular-nums ${
              taxSalary !== null ? 'text-cockpit-text-primary' : 'text-cockpit-text-muted'
            }`}
          >
            {taxSalary !== null
              ? formatMillions(taxSalary, 1)
              : taxMeasuredOn
                ? `Measured ${taxSalaryMeasuredDateLabel(taxMeasuredOn)}`
                : 'Needs input'}
          </div>
        </div>
      </div>
      {isValidating && (
        <div className="text-[10px] text-cockpit-info italic text-center mt-1 flex items-center justify-center gap-1">
          <span className="inline-block w-1.5 h-1.5 rounded-full bg-cockpit-info animate-pulse" />
          Validating...
        </div>
      )}
      {capHoldsTotal > 0 && (
        <div className="text-[10px] text-cockpit-text-muted text-center mt-1">
          Free Agent Amounts included in Team Salary: {formatMillions(capHoldsTotal, 1)}
        </div>
      )}
    </div>
  );
};

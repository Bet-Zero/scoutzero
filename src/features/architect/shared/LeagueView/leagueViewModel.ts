import { TeamListFull } from '@/constants/teamList';
import type { LeagueWorkspace } from './leagueWorkspace';
import { governedCapHoldsNeedingInput, reportedCapEstimate } from '@/features/architect/utils/governedCapHoldNeedsInput';
import { projectTaxPosition, taxSalaryMeasuredOnForDisplay } from '@/features/architect/utils/capTotals/projectTaxPosition';
import {
  createCanonicalTeamTotalsSnapshot,
} from '@/features/architect/utils/capTotals/computeTeamCapTotals';
import {
  getDefaultSeasonEndYear,
  toSeasonCode,
} from '@/features/architect/utils/seasonFormat';

type CapSheetInputLike = Parameters<typeof createCanonicalTeamTotalsSnapshot>[0];

type LeagueViewTeamSource = {
  id: string;
  code?: string;
  teamName: string;
  conference?: string;
};

export const LEAGUE_VIEW_TOTALS_DISPLAY_LABEL = 'Independent Salary Books';
const LEAGUE_VIEW_TOTALS_BOUNDARY_LABEL =
  'Team Salary / Apron Team Salary / Tax Salary';
const LEAGUE_VIEW_PRESENTATION_BOUNDARY_LABEL =
  'Conference grouping and alphabetical order only; totals are not recomputed.';
const LEAGUE_VIEW_TEAM_HANDOFF_BOUNDARY_LABEL =
  'Manage Team opens this team in the same Sandbox or saved World.';
const LEAGUE_VIEW_OPENING_SOURCE_LABEL = 'Opening your Sandbox or saved World';

type LeagueWorkspaceLabelSource = Pick<
  LeagueWorkspace,
  'kind' | 'worldName' | 'asOfDate' | 'seasonEndYear' | 'backupDate'
>;

const describeLeagueWorkspace = (workspace: LeagueWorkspaceLabelSource) => {
  const place =
    workspace.kind === 'world'
      ? `Saved World${workspace.worldName ? `: ${workspace.worldName}` : ''}`
      : 'Sandbox (saved on this browser)';
  if (workspace.kind === 'sandbox' && workspace.backupDate) {
    return `${place}, backup from ${workspace.backupDate}. Later NBA changes may be missing.`;
  }
  return workspace.asOfDate
    ? `${place}, data through ${workspace.asOfDate}`
    : place;
};

export type LeagueViewSeason = {
  endYear: number;
  asOfDate: string | null;
  seasonCode: string;
  seasonSourceLabel: string;
  sourceBoundaryLabel: string;
  totalsDisplayLabel: string;
  totalsBoundaryLabel: string;
  presentationBoundaryLabel: string;
  teamHandoffBoundaryLabel: string;
};

export type LeagueViewTeamSummary = {
  id: string;
  code?: string;
  teamName: string;
  teamSalary: number | null;
  capEstimate?: ReturnType<typeof reportedCapEstimate>;
  apronTeamSalary: number | null;
  taxSalary: number | null;
  /** Set while Tax Salary has no value yet by rule (before the last game). */
  taxSalaryMeasuredOn?: string | null;
  estimatedTaxRoom?: number | null;
  conference?: string;
  sourceState: 'loaded' | 'unavailable';
  sourceLabel: string;
  failureReason?: string;
};

export type LeagueViewConferenceSummaries = {
  eastTeams: LeagueViewTeamSummary[];
  westTeams: LeagueViewTeamSummary[];
};

const teamsList: readonly LeagueViewTeamSource[] = TeamListFull;

export const LEAGUE_VIEW_TOTAL_TEAMS = teamsList.length;

export const resolveLeagueViewSeason = (
  workspace: LeagueWorkspaceLabelSource | null = null
): LeagueViewSeason => {
  // A saved World or Sandbox is shown in its own current season, as the
  // desk opens it; the calendar default applies only before one is open.
  const workspaceEndYear = workspace?.seasonEndYear ?? null;
  const endYear = workspaceEndYear ?? getDefaultSeasonEndYear();

  return {
    endYear,
    asOfDate: workspace?.asOfDate ?? null,
    seasonCode: toSeasonCode(endYear),
    seasonSourceLabel:
      workspaceEndYear === null
        ? 'Default current season'
        : workspace?.kind === 'world'
          ? "Saved World's current season"
          : "Sandbox's current season",
    sourceBoundaryLabel: workspace
      ? describeLeagueWorkspace(workspace)
      : LEAGUE_VIEW_OPENING_SOURCE_LABEL,
    totalsDisplayLabel: LEAGUE_VIEW_TOTALS_DISPLAY_LABEL,
    totalsBoundaryLabel: LEAGUE_VIEW_TOTALS_BOUNDARY_LABEL,
    presentationBoundaryLabel: LEAGUE_VIEW_PRESENTATION_BOUNDARY_LABEL,
    teamHandoffBoundaryLabel: LEAGUE_VIEW_TEAM_HANDOFF_BOUNDARY_LABEL,
  };
};

const buildUnavailableTeamSummary = (
  team: LeagueViewTeamSource,
  failureReason: string
): LeagueViewTeamSummary => ({
  id: team.id,
  code: team.code,
  teamName: team.teamName,
  teamSalary: null,
  apronTeamSalary: null,
  taxSalary: null,
  conference: team.conference,
  sourceState: 'unavailable',
  sourceLabel: 'Unavailable',
  failureReason,
});

export const loadLeagueTeamSummary = async (
  team: LeagueViewTeamSource,
  season: LeagueViewSeason,
  readTeam: LeagueWorkspace['readTeam'],
  workspace: Pick<LeagueWorkspace, 'scopeId' | 'rightsLedgerVersion'> | null = null
): Promise<LeagueViewTeamSummary> => {
  try {
    const capSheet = await readTeam(team.code || team.id);

    if (!capSheet) {
      return buildUnavailableTeamSummary(
        team,
        'Team was not found in this Sandbox or saved World.'
      );
    }

    const capTotals = createCanonicalTeamTotalsSnapshot(
      capSheet as CapSheetInputLike,
      season.endYear,
      { asOfDate: season.asOfDate }
    );
    // Same rule as the Full Cap Table and the team header: a cap hold for
    // this Season with no governed amount leaves Team Salary as Needs input.
    const holdsNeedingInput = workspace
      ? governedCapHoldsNeedingInput(
          capSheet as Parameters<typeof governedCapHoldsNeedingInput>[0],
          {
            worldId: workspace.scopeId,
            teamId: team.code || team.id,
            asOfDate: season.asOfDate,
            worldVersion: workspace.rightsLedgerVersion,
          },
          season.endYear
        )
      : [];

    const capEstimate = reportedCapEstimate(holdsNeedingInput, capTotals);
    const measuredOn = taxSalaryMeasuredOnForDisplay(capTotals.salaryBooks);
    const position = measuredOn && (!holdsNeedingInput.length || capEstimate)
      ? projectTaxPosition(capTotals.salaryBooks)
      : null;
    return {
      id: team.id,
      code: team.code,
      teamName: team.teamName,
      teamSalary: holdsNeedingInput.length > 0 ? null : capTotals.teamSalary,
      capEstimate,
      apronTeamSalary: capTotals.apronTeamSalary,
      taxSalary: capTotals.taxSalary,
      // Same rule as the team header: before the last Regular Season game,
      // Tax Salary is shown with the day it is measured, not as missing.
      taxSalaryMeasuredOn: capTotals.taxSalary === null ? measuredOn : null,
      estimatedTaxRoom: position ? -position.distanceFromTaxLevel : null,
      conference: team.conference,
      sourceState: 'loaded',
      sourceLabel: 'Loaded',
    };
  } catch (error) {
    console.warn(`Failed to load team ${team.code || team.id}:`, error);

    return buildUnavailableTeamSummary(
      team,
      error instanceof Error ? error.message : 'Team read failed.'
    );
  }
};

export const loadLeagueTeamSummaries = async (
  season: LeagueViewSeason,
  readTeam: LeagueWorkspace['readTeam'],
  workspace: Pick<LeagueWorkspace, 'scopeId' | 'rightsLedgerVersion'> | null = null
): Promise<LeagueViewTeamSummary[]> =>
  Promise.all(
    teamsList.map((team) =>
      loadLeagueTeamSummary(team, season, readTeam, workspace)
    )
  );

export const groupLeagueTeamSummaries = (
  summaries: LeagueViewTeamSummary[]
): LeagueViewConferenceSummaries => {
  const sortByTeamName = (
    a: LeagueViewTeamSummary,
    b: LeagueViewTeamSummary
  ) => a.teamName.localeCompare(b.teamName);
  const buildConferenceRows = (conference: 'East' | 'West') =>
    summaries
      .filter((team) => team.conference === conference)
      .sort(sortByTeamName);

  // Presentation-only transform: preserve shaped summary rows and only split/order them.
  return {
    eastTeams: buildConferenceRows('East'),
    westTeams: buildConferenceRows('West'),
  };
};

export const countLoadedLeagueViewTeams = (
  summaries: LeagueViewTeamSummary[]
) => summaries.filter((team) => team.sourceState === 'loaded').length;

export const countUnavailableLeagueViewTeams = (
  summaries: LeagueViewTeamSummary[]
) => summaries.filter((team) => team.sourceState === 'unavailable').length;

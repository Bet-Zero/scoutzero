import { useEffect, useMemo, useState } from 'react';
import {
  countLoadedLeagueViewTeams,
  countUnavailableLeagueViewTeams,
  groupLeagueTeamSummaries,
  loadLeagueTeamSummaries,
  resolveLeagueViewSeason,
  type LeagueViewConferenceSummaries,
  type LeagueViewSeason,
  type LeagueViewTeamSummary,
} from './leagueViewModel';
import { openLeagueWorkspace } from './leagueWorkspace';

type LeagueViewLoadState = 'loading' | 'ready' | 'error';

type LeagueTeamSummaryState = {
  loadState: LeagueViewLoadState;
  summaries: LeagueViewTeamSummary[];
  loadError: string | null;
};

export type LeagueTeamSummaryResult = LeagueTeamSummaryState & {
  season: LeagueViewSeason;
  conferences: LeagueViewConferenceSummaries;
  loadedCount: number;
  unavailableCount: number;
};

export const useLeagueTeamSummaries = (
  userId: string
): LeagueTeamSummaryResult => {
  const [season, setSeason] = useState<LeagueViewSeason>(() =>
    resolveLeagueViewSeason()
  );
  const [state, setState] = useState<LeagueTeamSummaryState>({
    loadState: 'loading',
    summaries: [],
    loadError: null,
  });

  useEffect(() => {
    let isMounted = true;

    setState({
      loadState: 'loading',
      summaries: [],
      loadError: null,
    });

    // Same workspace as the team pages: the saved World, else this
    // browser's Sandbox. Account-only base data is never shown here.
    openLeagueWorkspace(userId)
      .then((workspace) => {
        if (!isMounted) return null;
        const workspaceSeason = resolveLeagueViewSeason(workspace);
        setSeason(workspaceSeason);
        return loadLeagueTeamSummaries(
          workspaceSeason,
          workspace.readTeam,
          workspace
        );
      })
      .then((summaries) => {
        if (!isMounted || !summaries) return;

        setState({
          loadState: 'ready',
          summaries,
          loadError: null,
        });
      })
      .catch((error) => {
        if (!isMounted) return;

        setState({
          loadState: 'error',
          summaries: [],
          loadError:
            error instanceof Error
              ? error.message
              : 'League team read failed.',
        });
      });

    return () => {
      isMounted = false;
    };
  }, [userId]);

  const conferences = useMemo(
    () => groupLeagueTeamSummaries(state.summaries),
    [state.summaries]
  );
  const loadedCount = useMemo(
    () => countLoadedLeagueViewTeams(state.summaries),
    [state.summaries]
  );
  const unavailableCount = useMemo(
    () => countUnavailableLeagueViewTeams(state.summaries),
    [state.summaries]
  );

  return {
    ...state,
    season,
    conferences,
    loadedCount,
    unavailableCount,
  };
};

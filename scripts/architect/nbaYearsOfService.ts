/**
 * Years of service for every player in a Sandbox start, from one place and by
 * one rule.
 *
 * Source: the NBA's own records (stats.nba.com). Each player is matched to his
 * NBA person ID, and his regular seasons played are read from the career
 * season list (`playercareerstats`). The salary site's count is the
 * other source. A year of service is a season on an NBA roster for at least
 * one regular-season day, so the NBA's games list is a floor: a season spent
 * on a roster without playing (injured) counts but has no games. In December
 * 2026 every rostered disagreement checked was such a season, with the salary
 * site counting it. One rule for every player:
 *
 *   - salary-site count at or above the NBA floor: the salary-site count;
 *   - salary-site count below the floor and NBA count 10 or more: the NBA
 *     count (the salary site's June 5 value cut off the second digit);
 *   - no NBA seasons, no salary-site count, drafted this season: 0;
 *   - otherwise, when the NBA count equals every season he could have been
 *     on a roster (his contracts in the NBA's transactions, since July 2015),
 *     the NBA count: two-way seasons count like any other;
 *   - anything else (a count below the NBA floor, a season under contract
 *     without games, unmatched players): null with the reason, for review.
 *
 * The NBA's SEASON_EXP field is not used: it disagreed with both sources for
 * most players checked.
 *
 * Network: run where stats.nba.com is reachable. Behind a proxy, set
 * NODE_USE_ENV_PROXY=1 so Node's fetch uses HTTPS_PROXY.
 */

export const NBA_STATS = 'https://stats.nba.com/stats';

// stats.nba.com answers only requests that look like its own site's.
export const NBA_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:120.0) Gecko/20100101 Firefox/120.0',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.5',
  'x-nba-stats-origin': 'stats',
  'x-nba-stats-token': 'true',
  Referer: 'https://stats.nba.com/',
  Origin: 'https://www.nba.com',
  Connection: 'keep-alive',
};

type ResultSet = { name: string; headers: string[]; rowSet: unknown[][] };

export async function fetchNba(path: string, attempts = 3): Promise<ResultSet[]> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetch(`${NBA_STATS}/${path}`, {
        headers: NBA_HEADERS,
        signal: AbortSignal.timeout(40_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = (await response.json()) as { resultSets: ResultSet[] };
      return body.resultSets;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 3_000 * (attempt + 1)));
    }
  }
  throw new Error(`stats.nba.com ${path}: ${String(lastError)}`);
}

const rows = (set: ResultSet) =>
  set.rowSet.map((row) => Object.fromEntries(set.headers.map((h, i) => [h, row[i]])));

/** Names compared without accents, punctuation or suffixes. */
export function nameKey(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[.,'\u2018\u2019\-]/g, ' ')
    .replace(/\b(jr|sr|ii|iii|iv)\b/g, '')
    .split(/\s+/)
    .filter(Boolean)
    .join(' ');
}

export type NbaIndexEntry = { nbaId: number; name: string; fromYear: number; toYear: number };

/** Every player in the NBA's history, for matching by name. */
export async function loadNbaIndex(season: string): Promise<NbaIndexEntry[]> {
  const [set] = await fetchNba(
    `commonallplayers?LeagueID=00&Season=${season}&IsOnlyCurrentSeason=0`
  );
  return rows(set).map((row) => ({
    nbaId: Number(row.PERSON_ID),
    name: String(row.DISPLAY_FIRST_LAST),
    fromYear: Number(row.FROM_YEAR) || 0,
    toYear: Number(row.TO_YEAR) || 0,
  }));
}

/**
 * The NBA ID for a player: a known ID wins; otherwise a unique name match,
 * narrowed by draft year and by having played recently. Ambiguous or missing
 * names return null rather than a guess.
 */
export function matchNbaId(
  player: { displayName: string; draftYear?: string | number | null },
  index: readonly NbaIndexEntry[],
  knownId?: number | null
): number | null {
  if (knownId) return knownId;
  let candidates = index.filter((entry) => nameKey(entry.name) === nameKey(player.displayName));
  const draftYear = Number(String(player.draftYear ?? '').slice(0, 4));
  if (candidates.length > 1 && Number.isInteger(draftYear) && draftYear > 0) {
    const near = candidates.filter((entry) => Math.abs(entry.fromYear - draftYear) <= 1);
    if (near.length) candidates = near;
  }
  if (candidates.length > 1) {
    const recent = candidates.filter((entry) => entry.toYear >= 2022);
    if (recent.length) candidates = recent;
  }
  return candidates.length === 1 ? candidates[0].nbaId : null;
}

/** Regular seasons the player appeared in, e.g. ["2018-19", "2019-20"]. */
export async function fetchRegularSeasons(nbaId: number): Promise<string[]> {
  const sets = await fetchNba(`playercareerstats?LeagueID=00&PerMode=Totals&PlayerID=${nbaId}`);
  const set = sets.find((entry) => entry.name === 'SeasonTotalsRegularSeason');
  if (!set) throw new Error(`No regular-season list for NBA player ${nbaId}`);
  return [...new Set(rows(set).map((row) => String(row.SEASON_ID)))].sort();
}

/** A reviewed salary-page count can fill a missing June bio only for the
 * same free agent and completed season. It still goes through the NBA check. */
export function retainedSalaryCount(
  previous: {
    nbaId: number | null;
    group?: string;
    salarySiteCount?: number | null;
    salarySiteCheckedAt?: string;
  } | undefined,
  nbaId: number | null,
  previousSeason: string | undefined,
  throughSeason: string
) {
  if (
    !nbaId || previous?.nbaId !== nbaId || previous.group !== 'free-agent' ||
    previousSeason !== throughSeason ||
    !previous.salarySiteCheckedAt || !/^\d{4}-\d{2}-\d{2}$/.test(previous.salarySiteCheckedAt)
  ) return null;
  const count = previous.salarySiteCount;
  return typeof count === 'number' && Number.isSafeInteger(count) && count >= 0
    ? { salarySiteCount: count, salarySiteCheckedAt: previous.salarySiteCheckedAt }
    : null;
}

export type YearsOfServiceStatus =
  | 'nba-and-salary-site-agree'
  | 'salary-site-above-nba-floor'
  | 'nba-10-plus'
  | 'drafted-this-season'
  | 'nba-every-possible-season'
  | 'salary-site-below-nba-floor'
  | 'no-salary-site-count'
  | 'not-in-nba-index'
  | 'nba-lookup-failed';

/** The one rule, applied to every player. */
export function decideYearsOfService(args: {
  nbaSeasons: number | null;
  salarySiteCount: number | null;
  /** True for a player drafted in the start's own season (e.g. 2026 for 2026-27). */
  draftedThisSeason?: boolean;
  /**
   * Seasons he could have been on an NBA roster for a regular-season day
   * (contracts from the NBA's transactions, plus seasons with games). When
   * the NBA count reaches it, the count is exact. Null when unknown.
   */
  possibleSeasons?: number | null;
  status?: 'not-in-nba-index' | 'nba-lookup-failed';
}): { yearsOfService: number | null; status: YearsOfServiceStatus } {
  if (args.status) return { yearsOfService: null, status: args.status };
  const { nbaSeasons, salarySiteCount } = args;
  if (nbaSeasons === null) return { yearsOfService: null, status: 'nba-lookup-failed' };
  if (salarySiteCount !== null && salarySiteCount > nbaSeasons)
    return { yearsOfService: salarySiteCount, status: 'salary-site-above-nba-floor' };
  if (salarySiteCount !== null && salarySiteCount === nbaSeasons)
    return { yearsOfService: nbaSeasons, status: 'nba-and-salary-site-agree' };
  if (nbaSeasons >= 10) return { yearsOfService: nbaSeasons, status: 'nba-10-plus' };
  if (salarySiteCount === null && nbaSeasons === 0 && args.draftedThisSeason)
    return { yearsOfService: 0, status: 'drafted-this-season' };
  // Two-way seasons count like any other (owner, 2026-12-05): a season on an
  // active or inactive list for one regular-season day. Every season with a
  // game is one; when those are all the seasons he could have been on a
  // roster, nothing else can count.
  if (args.possibleSeasons != null && args.possibleSeasons === nbaSeasons)
    return { yearsOfService: nbaSeasons, status: 'nba-every-possible-season' };
  if (salarySiteCount === null) {
    return nbaSeasons === 0 && args.draftedThisSeason
      ? { yearsOfService: 0, status: 'drafted-this-season' }
      : { yearsOfService: null, status: 'no-salary-site-count' };
  }
  return { yearsOfService: null, status: 'salary-site-below-nba-floor' };
}

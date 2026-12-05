/**
 * Years of service for every player in a Sandbox start, from one place and by
 * one rule.
 *
 * Source: the NBA's own records (stats.nba.com). Each player is matched to his
 * NBA person ID, and his regular seasons played are read from the career
 * season list (`playercareerstats`). The salary site's count is the
 * cross-check. A year of service is a season on an NBA roster for at least one
 * regular-season day, so the two can differ for real reasons: a season spent
 * on a roster without playing counts but has no games, and two-way seasons
 * may or may not count. The rule therefore sets a value only when it is safe:
 *
 *   - the two counts agree, or
 *   - the NBA count is 10 or more (10+ is one minimum-salary bracket, and the
 *     salary site's June 5 value cut off the second digit),
 *
 * and otherwise leaves it null with the reason, for review. The NBA's
 * SEASON_EXP field is not used: it disagreed with both sources for most
 * players checked in December 2026.
 *
 * Network: run where stats.nba.com is reachable. Behind a proxy, set
 * NODE_USE_ENV_PROXY=1 so Node's fetch uses HTTPS_PROXY.
 */

export const NBA_STATS = 'https://stats.nba.com/stats';

// stats.nba.com answers only requests that look like its own site's.
const NBA_HEADERS: Record<string, string> = {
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
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[.'\-]/g, ' ')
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

export type YearsOfServiceStatus =
  | 'nba-and-salary-site-agree'
  | 'nba-10-plus'
  | 'sources-disagree'
  | 'no-salary-site-count'
  | 'not-in-nba-index'
  | 'nba-lookup-failed';

/** The one rule, applied to every player. */
export function decideYearsOfService(args: {
  nbaSeasons: number | null;
  salarySiteCount: number | null;
  status?: 'not-in-nba-index' | 'nba-lookup-failed';
}): { yearsOfService: number | null; status: YearsOfServiceStatus } {
  if (args.status) return { yearsOfService: null, status: args.status };
  const { nbaSeasons, salarySiteCount } = args;
  if (nbaSeasons === null) return { yearsOfService: null, status: 'nba-lookup-failed' };
  if (nbaSeasons >= 10) return { yearsOfService: nbaSeasons, status: 'nba-10-plus' };
  if (salarySiteCount === null)
    return { yearsOfService: null, status: 'no-salary-site-count' };
  if (salarySiteCount === nbaSeasons)
    return { yearsOfService: nbaSeasons, status: 'nba-and-salary-site-agree' };
  return { yearsOfService: null, status: 'sources-disagree' };
}

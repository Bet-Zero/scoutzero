/**
 * Contract and extension history for every player in a Sandbox start, from
 * the NBA's own records: the same source as the years-of-service step
 * (nbaYearsOfService.ts), refreshed by the same normal update.
 *
 *   - Transactions: the NBA's player-movement feed (every signing, trade,
 *     waiver, claim and contract conversion since July 1, 2015). Signings
 *     carry the contract kind the NBA names: Veteran Extension, Rookie Scale
 *     Extension, Two-Way Contract and so on.
 *   - Awards: MVP, Defensive Player of the Year and All-NBA by season
 *     (`playerawards`), which decide higher-maximum extension routes.
 *   - Teams by season: the career season list (`playercareerstats`).
 *
 * Only structured facts are kept (dates, kinds, team codes, seasons), not
 * the NBA's text. These are the collected inputs for each contract's
 * extension evidence; the salary site's contract record supplies the
 * contract itself (signing date, salaries, type).
 */
import { fetchNba } from './nbaYearsOfService';

export const NBA_PLAYER_MOVEMENT_URL =
  'https://stats.nba.com/js/data/playermovement/NBA_Player_Movement.json';

/** The feed's first transaction date: earlier history is not in it. */
export const NBA_MOVEMENT_COVERAGE_START = '2015-07-01';

/** NBA team IDs to ScoutZero team codes. */
export const NBA_TEAM_CODES: Readonly<Record<number, string>> = Object.freeze({
  1610612737: 'ATL',
  1610612738: 'BOS',
  1610612751: 'BKN',
  1610612766: 'CHA',
  1610612741: 'CHI',
  1610612739: 'CLE',
  1610612742: 'DAL',
  1610612743: 'DEN',
  1610612765: 'DET',
  1610612744: 'GSW',
  1610612745: 'HOU',
  1610612754: 'IND',
  1610612746: 'LAC',
  1610612747: 'LAL',
  1610612763: 'MEM',
  1610612748: 'MIA',
  1610612749: 'MIL',
  1610612750: 'MIN',
  1610612740: 'NOP',
  1610612752: 'NYK',
  1610612760: 'OKC',
  1610612753: 'ORL',
  1610612755: 'PHI',
  1610612756: 'PHX',
  1610612757: 'POR',
  1610612758: 'SAC',
  1610612759: 'SAS',
  1610612761: 'TOR',
  1610612762: 'UTA',
  1610612764: 'WAS',
});

export type MovementRow = {
  Transaction_Type: string;
  TRANSACTION_DATE: string;
  TRANSACTION_DESCRIPTION: string;
  TEAM_ID: number;
  PLAYER_ID: number;
  Additional_Sort?: number;
};

export type TransactionKind =
  | 'signed'
  | 're-signed'
  | 'traded'
  | 'waived'
  | 'claimed'
  | 'converted-to-two-way'
  | 'converted-to-standard'
  | 'other';

export type ContractKind =
  | 'standard'
  | 'two-way'
  | '10-day'
  | 'rest-of-season'
  | 'rookie-scale'
  | 'rookie-scale-extension'
  | 'veteran-extension'
  | 'substitute'
  | 'other';

export type PlayerTransaction = {
  date: string;
  kind: TransactionKind;
  team: string | null;
  /** Trades only: the team that sent the player. */
  fromTeam?: string | null;
  /** Signings only: the contract kind the NBA names. */
  contract?: ContractKind;
};

const CONTRACT_KINDS: [RegExp, ContractKind][] = [
  [/to an? Rookie Scale Extension\.?$/i, 'rookie-scale-extension'],
  [/to an? Veteran Extension\.?$/i, 'veteran-extension'],
  [/to an? Rookie Scale Contract\.?$/i, 'rookie-scale'],
  [/to an? Two-Way Contract\.?$/i, 'two-way'],
  [/to an? 10-Day Contract\.?$/i, '10-day'],
  [/to an? Rest-of-Season Contract\.?$/i, 'rest-of-season'],
  [/to an? Substitute Player Contract\.?$/i, 'substitute'],
  [/to an? Contract\.?$/i, 'standard'],
];

const teamCode = (id: unknown): string | null =>
  NBA_TEAM_CODES[Math.round(Number(id))] ?? null;

/** One feed row as a structured fact, without the NBA's wording. */
export function classifyMovement(row: MovementRow): PlayerTransaction {
  const date = row.TRANSACTION_DATE.slice(0, 10);
  const team = teamCode(row.TEAM_ID);
  const text = row.TRANSACTION_DESCRIPTION;
  switch (row.Transaction_Type) {
    case 'Signing': {
      const contract = CONTRACT_KINDS.find(([pattern]) => pattern.test(text))?.[1] ?? 'other';
      return { date, kind: / re-signed /i.test(text) ? 're-signed' : 'signed', team, contract };
    }
    case 'Trade':
      return { date, kind: 'traded', team, fromTeam: teamCode(row.Additional_Sort) };
    case 'Waive':
      return { date, kind: 'waived', team };
    case 'AwardOnWaivers':
      return { date, kind: 'claimed', team };
    case 'ContractConverted':
      return {
        date,
        kind: /to an? Two-Way/i.test(text) ? 'converted-to-two-way' : 'converted-to-standard',
        team,
      };
    default:
      return { date, kind: 'other', team };
  }
}

/** Every player's transactions on or before `throughDate`, oldest first. */
export function transactionsByPlayer(
  rows: readonly MovementRow[],
  throughDate: string
): Map<number, PlayerTransaction[]> {
  const out = new Map<number, PlayerTransaction[]>();
  for (const row of rows) {
    const nbaId = Math.round(Number(row.PLAYER_ID));
    if (!nbaId || row.TRANSACTION_DATE.slice(0, 10) > throughDate) continue;
    const list = out.get(nbaId) ?? [];
    list.push(classifyMovement(row));
    out.set(nbaId, list);
  }
  for (const list of out.values()) list.sort((a, b) => a.date.localeCompare(b.date));
  return out;
}

export type ExtensionAward = {
  season: string;
  award: 'MVP' | 'DPOY' | 'ALL_NBA';
  allNbaTeam?: number;
};

/** The awards that decide extension routes, from `playerawards` rows. */
export function extensionAwards(
  rows: readonly Record<string, unknown>[],
  throughSeason: string
): ExtensionAward[] {
  const out: ExtensionAward[] = [];
  for (const row of rows) {
    const season = String(row.SEASON ?? '');
    if (!/^\d{4}-\d{2}$/.test(season) || season > throughSeason) continue;
    const description = String(row.DESCRIPTION ?? '');
    if (description === 'NBA Most Valuable Player') out.push({ season, award: 'MVP' });
    else if (description === 'NBA Defensive Player of the Year')
      out.push({ season, award: 'DPOY' });
    else if (description === 'All-NBA')
      out.push({ season, award: 'ALL_NBA', allNbaTeam: Number(row.ALL_NBA_TEAM_NUMBER) || undefined });
  }
  return out.sort((a, b) => a.season.localeCompare(b.season) || a.award.localeCompare(b.award));
}

export async function fetchExtensionAwards(
  nbaId: number,
  throughSeason: string
): Promise<ExtensionAward[]> {
  const [set] = await fetchNba(`playerawards?PlayerID=${nbaId}`);
  const rows = set.rowSet.map((row) =>
    Object.fromEntries(set.headers.map((header, index) => [header, row[index]]))
  );
  return extensionAwards(rows, throughSeason);
}

/** Regular seasons by team, e.g. { "2023-24": ["DEN"] } (a traded player has two). */
export async function fetchTeamSeasons(
  nbaId: number,
  throughSeason: string
): Promise<Record<string, string[]>> {
  const sets = await fetchNba(`playercareerstats?LeagueID=00&PerMode=Totals&PlayerID=${nbaId}`);
  const set = sets.find((entry) => entry.name === 'SeasonTotalsRegularSeason');
  if (!set) throw new Error(`No regular-season list for NBA player ${nbaId}`);
  const seasonAt = set.headers.indexOf('SEASON_ID');
  const teamAt = set.headers.indexOf('TEAM_ID');
  const out: Record<string, string[]> = {};
  for (const row of set.rowSet) {
    const season = String(row[seasonAt]);
    const team = teamCode(row[teamAt]); // "TOT" rows have team 0 and are skipped
    if (season > throughSeason || !team) continue;
    out[season] = [...new Set([...(out[season] ?? []), team])];
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * Cross-check: the NBA signing that matches a salary-site contract's signing
 * date (within three days, which absorbs announcement lag). Null when none.
 */
export function matchingSigning(
  transactions: readonly PlayerTransaction[],
  signingDate: string | null
): PlayerTransaction | null {
  if (!signingDate) return null;
  const target = Date.parse(signingDate);
  if (Number.isNaN(target)) return null;
  const within = transactions.filter(
    (entry) =>
      (entry.kind === 'signed' || entry.kind === 're-signed') &&
      Math.abs(Date.parse(entry.date) - target) <= 3 * 86_400_000
  );
  return (
    within.sort(
      (a, b) => Math.abs(Date.parse(a.date) - target) - Math.abs(Date.parse(b.date) - target)
    )[0] ?? null
  );
}

export type SeasonWindow = { first: string; last: string };

/** Each season's first and last regular-season game day, from the NBA's game log. */
export async function fetchSeasonWindows(
  fromSeason: string,
  throughSeason: string
): Promise<Record<string, SeasonWindow>> {
  const out: Record<string, SeasonWindow> = {};
  for (let year = Number(fromSeason.slice(0, 4)); year <= Number(throughSeason.slice(0, 4)); year += 1) {
    const season = `${year}-${String(year + 1).slice(2)}`;
    const [set] = await fetchNba(
      `leaguegamelog?LeagueID=00&Season=${season}&SeasonType=Regular%20Season&PlayerOrTeam=T&Direction=ASC&Sorter=DATE&Counter=0`
    );
    const at = set.headers.indexOf('GAME_DATE');
    const dates = set.rowSet.map((row) => String(row[at]).slice(0, 10)).sort();
    if (!dates.length) throw new Error(`No regular-season games for ${season}`);
    out[season] = { first: dates[0], last: dates[dates.length - 1] };
  }
  return out;
}

/**
 * Seasons in which the player could have been under an NBA contract on a
 * regular-season day, from his transactions. A signing, claim, trade or
 * conversion starts a contract; a waiver ends it. The feed names camp deals
 * only by their waiver, so a waiver before a season's first game means no
 * day of that season. A contract with no later waiver could still be running.
 * Null when the feed cannot tell: no transactions at all.
 */
export function possibleRosterSeasons(
  transactions: readonly PlayerTransaction[],
  windows: Readonly<Record<string, SeasonWindow>>
): string[] | null {
  if (!transactions.length) return null;
  const sorted = [...transactions].sort((a, b) => a.date.localeCompare(b.date));
  const out: string[] = [];
  for (const [season, window] of Object.entries(windows).sort(([a], [b]) => a.localeCompare(b))) {
    let under = false;
    for (const entry of sorted) {
      if (entry.date >= window.first) break;
      under = entry.kind !== 'waived';
    }
    const during = sorted.some((entry) => entry.date >= window.first && entry.date <= window.last);
    if (under || during) out.push(season);
  }
  return out;
}

/** A lower bound from games is exact only if transactions allow no extra seasons. */
export function possibleSeasonCount(
  history: readonly PlayerTransaction[],
  played: readonly string[],
  windows: Readonly<Record<string, SeasonWindow>>
): number | null {
  if (!Object.keys(windows).length || played.some((season) => !Object.hasOwn(windows, season))) return null;
  const possible = possibleRosterSeasons(history, windows);
  return possible === null ? null : new Set([...possible, ...played]).size;
}

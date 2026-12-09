/**
 * The NBA's moves since the current starting data's date (step 1 of the data
 * refresh). Reads the same player-movement feed as the history steps
 * (nbaContractHistory.ts) and lists, in plain words, what happened after the
 * date the starting data describes. Nothing here changes any data.
 */
import {
  NBA_TEAM_CODES,
  classifyMovement,
  type MovementRow,
  type PlayerTransaction,
} from './nbaContractHistory';

export type NewMove = {
  /** Stable key: date, type, team, player and wording, so a move is reported once. */
  key: string;
  date: string;
  type: string;
  team: string | null;
  /** Trades only: the team that sent the player or pick. */
  fromTeam: string | null;
  /** The NBA's player ID; 0 for a move with no player (e.g. draft consideration). */
  nbaPlayerId: number;
  kind: PlayerTransaction['kind'];
  contract: PlayerTransaction['contract'] | null;
  description: string;
  /** The move includes draft picks or "draft consideration" (pick details are not in the feed). */
  includesPicks: boolean;
};

const PICKS = /\bdraft (?:pick|consideration|rights)\b|\b(?:first|second)[- ]round pick\b/i;

/**
 * Moves dated on or after `since` (YYYY-MM-DD), newest first. The feed dates
 * moves by calendar day, so the data's own day is included: a move made later
 * that day is not yet in data built that morning.
 */
export function newMovesSince(rows: readonly MovementRow[], since: string): NewMove[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) throw new Error(`Bad date: ${since}`);
  return rows
    .filter((row) => String(row.TRANSACTION_DATE).slice(0, 10) >= since)
    .map((row) => {
      const date = String(row.TRANSACTION_DATE).slice(0, 10);
      const fact = classifyMovement(row);
      const team = fact.team ?? NBA_TEAM_CODES[Math.round(Number(row.TEAM_ID))] ?? null;
      const description = String(row.TRANSACTION_DESCRIPTION ?? '').trim();
      return {
        key: [date, row.Transaction_Type, team ?? '-', row.PLAYER_ID ?? 0, description].join('|'),
        date,
        type: row.Transaction_Type,
        team,
        fromTeam: fact.fromTeam ?? null,
        nbaPlayerId: Math.round(Number(row.PLAYER_ID)) || 0,
        kind: fact.kind,
        contract: fact.contract ?? null,
        description,
        includesPicks: PICKS.test(description),
      };
    })
    .sort((a, b) => b.date.localeCompare(a.date) || a.key.localeCompare(b.key));
}

const MARKER = /<!-- nba-moves-reported: ([0-9a-f]{16}(?:,[0-9a-f]{16})*)? -->/;

/** The move digests earlier reports listed in their hidden marker. */
export function reportedKeys(previousReports: readonly string[]): Set<string> {
  const keys = new Set<string>();
  for (const body of previousReports) {
    body.match(MARKER)?.[1]?.split(',').forEach((key) => keys.add(key));
  }
  return keys;
}

/**
 * The report for moves not reported before, or null when there are none.
 * The hidden marker records every reported move, so a later night lists only
 * moves that are new since then.
 */
export function movesReport({
  moves,
  since,
  alreadyReported,
  digest,
}: {
  moves: readonly NewMove[];
  since: string;
  alreadyReported: ReadonlySet<string>;
  /** 16 hex characters per key (the CLI uses SHA-256). */
  digest: (text: string) => string;
}): string | null {
  const fresh = moves.filter((move) => !alreadyReported.has(digest(move.key)));
  if (!fresh.length) return null;
  const all = [...alreadyReported, ...fresh.map((move) => digest(move.key))];
  const lines = fresh.map(
    (move) =>
      `- ${move.date} · ${move.team ?? '—'} · ${move.description}${
        move.includesPicks ? ' **(includes picks: details needed)**' : ''
      }`
  );
  return [
    `**${fresh.length} new NBA move${fresh.length === 1 ? '' : 's'}** since the starting data (dated ${since}):`,
    '',
    ...lines,
    '',
    `${moves.length} move${moves.length === 1 ? '' : 's'} in total since ${since}. New Worlds and the Sandbox include them after the next refresh.`,
    '',
    `<!-- nba-moves-reported: ${all.join(',')} -->`,
  ].join('\n');
}

/** Every team a move touched: the acting team, and for trades the other side. */
export function teamsTouchedBy(moves: readonly NewMove[]): string[] {
  const teams = new Set<string>();
  for (const move of moves) {
    if (move.team) teams.add(move.team);
    if (move.fromTeam) teams.add(move.fromTeam);
  }
  return [...teams].sort();
}

const normalized = (text: string) =>
  text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z ]/g, '').replace(/\s+/g, ' ');

/**
 * Moves the rosters do not show yet. For each player,
 * his latest roster move in the window decides where he should be: signed,
 * re-signed, claimed, converted or traded to a team means on it (and, for a
 * trade, off the sending team); waived means off the waiving team. A 10-day
 * contract counts only for its ten days. A move whose player cannot be
 * identified (NBA ID first, then a unique name on some roster) is listed as
 * not identified, so it is never silently passed.
 */
export function unreflectedMoves({
  moves,
  rosters,
  idByNbaId,
  today,
}: {
  moves: readonly NewMove[];
  /** Team code to its rostered players. */
  rosters: Readonly<Record<string, readonly { playerId: string; name: string }[]>>;
  idByNbaId: ReadonlyMap<number, string>;
  /** YYYY-MM-DD */
  today: string;
}): { move: NewMove; reason: 'not-reflected' | 'not-identified' }[] {
  const everyone = Object.values(rosters).flat();
  const identify = (move: NewMove): string | null => {
    const known = idByNbaId.get(move.nbaPlayerId);
    if (known) return known;
    const text = ` ${normalized(move.description)} `;
    const named = [...new Set(everyone.filter((player) => text.includes(` ${normalized(player.name)} `)).map((player) => player.playerId))];
    return named.length === 1 ? named[0] : null;
  };
  const daysAfter = (date: string, days: number) =>
    new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  // The latest day's moves per player decide. The feed dates moves by day with
  // no time, so when one day holds several (signed and waived the same day),
  // a roster matching any of them passes.
  const latestDay = new Map<number, NewMove[]>();
  for (const move of moves) {
    if (!move.nbaPlayerId || move.kind === 'other') continue;
    const seen = latestDay.get(move.nbaPlayerId);
    if (!seen || move.date > seen[0].date) latestDay.set(move.nbaPlayerId, [move]);
    else if (move.date === seen[0].date) seen.push(move);
  }
  const problems: { move: NewMove; reason: 'not-reflected' | 'not-identified' }[] = [];
  for (const dayMoves of latestDay.values()) {
    const ordered = [...dayMoves].sort((a, b) => a.key.localeCompare(b.key));
    const move = ordered[ordered.length - 1];
    // A 10-day contract that has ended asks nothing of the rosters.
    const ended = (candidate: NewMove) =>
      candidate.kind !== 'waived' && candidate.kind !== 'traded' && candidate.contract === '10-day' && daysAfter(candidate.date, 10) < today;
    if (ordered.some(ended)) continue;
    const playerId = identify(move);
    if (!playerId) {
      problems.push({ move, reason: 'not-identified' });
      continue;
    }
    const on = (team: string | null) => !!team && (rosters[team] ?? []).some((player) => player.playerId === playerId);
    const reflects = (candidate: NewMove) =>
      candidate.kind === 'waived'
        ? !on(candidate.team)
        : candidate.kind === 'traded'
          ? on(candidate.team) && !on(candidate.fromTeam)
          : on(candidate.team);
    if (!ordered.some(reflects)) problems.push({ move, reason: 'not-reflected' });
  }
  return problems;
}

// src/features/ranker/utils/rankingUpdate.ts
//
// Updating an old ranking without starting over.
//
// The old ranking's final order (`baseOrder`) is split by lines into pods.
// Each pod is re-ranked or kept as it was:
//   1. Kept pods keep their order. Seeds record it (and the order between
//      kept pods), so kept players are never asked about each other.
//   2. Each line gets one check screen: "who is better than <line player>
//      right now?". The answers let players who moved a long way cross pods
//      without climbing past every player one matchup at a time.
//   3. Re-rank players are then placed one at a time, in old order, into the
//      list built so far. Each starts at his old spot, is asked against his
//      neighbour first and, if he has moved, searches outward in growing
//      jumps and then narrows down. Answers already known (directly or by
//      transitivity) are never asked.
//   4. Players added who weren't in the old ranking go on every line check
//      too, then are placed last, by halving the range the checks left them
//      (they have no old spot to start from).
//
// Everything is worked out again from the answers, so undo is just dropping
// the last answer.

import {
  createClosureCache,
  type RankerComparison,
  type RankerGraph,
} from './rankingEngine';

export type UpdatePodMode = 'rerank' | 'keep';
export type UpdateStage = 'lines' | 'checks' | 'ranking';

export type RankingUpdateState = {
  // The ranking this update starts from
  fromSessionId: string | null;
  fromName: string;
  fromDate: number | null;
  // Its list length when it was a Top-N list (null = it ranked everyone)
  topN?: number | null;
  // Its final order, best first (players no longer available are left out)
  baseOrder: string[];
  // Each line is the number of players above it (1 .. baseOrder.length - 1), ascending
  lines: number[];
  // One per pod (lines.length + 1)
  modes: UpdatePodMode[];
  stage: UpdateStage;
  // Line checks finished so far
  checksDone: number;
  // Number of answers saved before each line check started (undo returns there)
  checkStarts: number[];
  // Players added who weren't in the old ranking, in the order added
  added?: string[];
};

type UpdateShape = Pick<RankingUpdateState, 'baseOrder' | 'lines' | 'modes' | 'added'>;

export type UpdateLineCheck = {
  // Index into state.lines
  line: number;
  anchorId: string;
};

export type UpdateResolution = {
  // The new order so far: kept players plus every re-rank player placed yet
  order: string[];
  // The next matchup to ask, or null when every player is placed
  nextPair: [string, string] | null;
  // The player being placed by `nextPair`
  placing: string | null;
  placed: number;
  toPlace: number;
};

export const createUpdateState = ({
  fromSessionId,
  fromName,
  fromDate,
  topN = null,
  baseOrder,
}: {
  fromSessionId: string | null;
  fromName: string;
  fromDate: number | null;
  topN?: number | null;
  baseOrder: string[];
}): RankingUpdateState => ({
  fromSessionId,
  fromName,
  fromDate,
  topN,
  baseOrder,
  lines: [],
  modes: ['rerank'],
  stage: 'lines',
  checksDone: 0,
  checkStarts: [],
  added: [],
});

// Valid lines only, ascending, without repeats
export const normalizeLines = (lines: readonly number[], count: number): number[] =>
  [...new Set(lines)]
    .filter((n) => Number.isInteger(n) && n >= 1 && n <= count - 1)
    .sort((a, b) => a - b);

// Add or remove the line under the player at `above` players. Pods keep their
// modes; a pod split in two gives both halves its mode, and two pods joined
// take the upper one's mode.
export const toggleLine = (
  state: Pick<RankingUpdateState, 'lines' | 'modes' | 'baseOrder'>,
  above: number
): Pick<RankingUpdateState, 'lines' | 'modes'> => {
  const { lines, modes } = state;
  const at = lines.indexOf(above);
  if (at >= 0) {
    return {
      lines: lines.filter((_, i) => i !== at),
      modes: modes.filter((_, i) => i !== at + 1),
    };
  }
  const next = normalizeLines([...lines, above], state.baseOrder.length);
  const podIndex = next.indexOf(above);
  if (podIndex < 0) return { lines, modes };
  const split = modes[podIndex] ?? 'rerank';
  return {
    lines: next,
    modes: [...modes.slice(0, podIndex + 1), split, ...modes.slice(podIndex + 1)],
  };
};

// Lines every `size` players (pods keep the re-rank mode)
export const evenLines = (
  count: number,
  size: number
): Pick<RankingUpdateState, 'lines' | 'modes'> => {
  const lines: number[] = [];
  for (let n = size; n < count; n += size) lines.push(n);
  return { lines, modes: Array(lines.length + 1).fill('rerank') };
};

// Re-rank only #from to #to (1-based, inclusive); everything else is kept
export const sectionLines = (
  count: number,
  from: number,
  to: number
): Pick<RankingUpdateState, 'lines' | 'modes'> => {
  const lo = Math.min(Math.max(Math.round(from), 1), count);
  const hi = Math.min(Math.max(Math.round(to), lo), count);
  const lines: number[] = [];
  const modes: UpdatePodMode[] = [];
  if (lo > 1) {
    lines.push(lo - 1);
    modes.push('keep');
  }
  modes.push('rerank');
  if (hi < count) {
    lines.push(hi);
    modes.push('keep');
  }
  return { lines, modes };
};

export const podsOf = (
  baseOrder: readonly string[],
  lines: readonly number[]
): string[][] => {
  const cuts = [0, ...normalizeLines(lines, baseOrder.length), baseOrder.length];
  return cuts.slice(0, -1).map((start, i) => baseOrder.slice(start, cuts[i + 1]));
};

const modeOf = (state: Pick<RankingUpdateState, 'modes'>, pod: number): UpdatePodMode =>
  state.modes[pod] === 'keep' ? 'keep' : 'rerank';

export const rerankIds = (
  state: Pick<RankingUpdateState, 'baseOrder' | 'lines' | 'modes'>
): string[] =>
  podsOf(state.baseOrder, state.lines).flatMap((pod, i) =>
    modeOf(state, i) === 'rerank' ? pod : []
  );

// Added players not already in the old ranking, without repeats
export const addedIds = (state: Pick<RankingUpdateState, 'baseOrder' | 'added'>): string[] => {
  const inBase = new Set(state.baseOrder);
  return [...new Set(state.added ?? [])].filter((id) => !inBase.has(id));
};

// Everyone whose spot is being worked out: re-rank pods, then added players
export const movingIds = (state: UpdateShape): string[] => [
  ...rerankIds(state),
  ...addedIds(state),
];

// Kept pods' order: each kept player above the next kept one
export const buildKeepSeeds = (
  state: Pick<RankingUpdateState, 'baseOrder' | 'lines' | 'modes'>
): RankerComparison[] => {
  const kept = podsOf(state.baseOrder, state.lines).flatMap((pod, i) =>
    modeOf(state, i) === 'keep' ? pod : []
  );
  return kept.slice(1).map((loser, i) => ({ winner: kept[i], loser }));
};

// The lines that get a check screen, top to bottom. A line between two kept
// pods needs none. The line player is taken from a kept side when there is
// one, since a kept player's spot is trusted.
export const updateLineChecks = (
  state: Pick<RankingUpdateState, 'baseOrder' | 'lines' | 'modes'>
): UpdateLineCheck[] => {
  const pods = podsOf(state.baseOrder, state.lines);
  const checks: UpdateLineCheck[] = [];
  for (let i = 0; i < pods.length - 1; i++) {
    const above = modeOf(state, i);
    const below = modeOf(state, i + 1);
    if (above === 'keep' && below === 'keep') continue;
    const anchorId =
      above === 'keep' || below === 'rerank'
        ? pods[i][pods[i].length - 1]
        : pods[i + 1][0];
    checks.push({ line: i, anchorId });
  }
  return checks;
};

const knows = (closure: RankerGraph, a: string, b: string): boolean =>
  Boolean(closure[a]?.has(b));

// Re-rank and added players not yet settled against the line player, in old
// order with added players last
export const lineCheckCandidates = (
  state: UpdateShape,
  anchorId: string,
  closure: RankerGraph
): string[] =>
  movingIds(state).filter(
    (id) => id !== anchorId && !knows(closure, id, anchorId) && !knows(closure, anchorId, id)
  );

type Locate = { pos: number } | { ask: number };

const boundsOf = (
  x: string,
  list: readonly string[],
  closure: RankerGraph
): { lo: number; hi: number } => {
  let lo = 0;
  let hi = list.length;
  list.forEach((id, i) => {
    if (knows(closure, id, x)) lo = Math.max(lo, i + 1);
    if (knows(closure, x, id)) hi = Math.min(hi, i);
  });
  return { lo, hi };
};

// Where `x` goes in `list` (best first). `start` is where his search began
// (his old spot, within what was known before his own matchups), or null for
// a player with no old spot. Positions already settled by known answers are
// skipped. With an old spot, the neighbour above is asked first, then the
// search grows outward from `start` (1, 2, 4, ... spots) and halves once he's
// been bracketed; without one, the range is halved from the start.
export const locate = (
  x: string,
  list: readonly string[],
  start: number | null,
  closure: RankerGraph
): Locate => {
  const { lo, hi } = boundsOf(x, list, closure);
  // Known answers are consistent, so lo <= hi
  if (lo >= hi) return { pos: lo };
  const mid = lo + Math.floor((hi - lo - 1) / 2);
  let p: number;
  if (start === null) {
    p = mid;
  } else if (hi <= start) {
    // He's above where he started: climb
    const step = Math.max(1, start - hi);
    p = hi - step;
    if (p < lo) p = mid;
  } else if (lo >= start) {
    // He's below where he started: sink
    const step = Math.max(1, lo - start);
    p = lo + step - 1;
    if (p > hi - 1) p = mid;
  } else {
    p = start - 1;
  }
  return { ask: p };
};

// Work out the new order from the answers so far. `results` are all answers
// in order; the first `seedCount` came from kept pods and line checks.
export const resolveUpdate = (
  state: UpdateShape,
  closure: RankerGraph,
  results: readonly RankerComparison[] = [],
  seedCount = 0
): UpdateResolution => {
  const pods = podsOf(state.baseOrder, state.lines);
  const baseIndex = new Map(state.baseOrder.map((id, i) => [id, i]));
  const order: string[] = pods.flatMap((pod, i) => (modeOf(state, i) === 'keep' ? pod : []));
  const toMove = movingIds(state);

  for (let k = 0; k < toMove.length; k++) {
    const x = toMove[k];
    const { lo, hi } = boundsOf(x, order, closure);
    if (lo >= hi) {
      order.splice(lo, 0, x);
      continue;
    }
    // He's the one being placed. A new player has no old spot to start from.
    const xi = baseIndex.get(x);
    if (xi === undefined) {
      const found = locate(x, order, null, closure);
      if ('pos' in found) {
        order.splice(found.pos, 0, x);
        continue;
      }
      return { order, nextPair: [order[found.ask], x], placing: x, placed: k, toPlace: toMove.length };
    }
    // His old spot: below everyone placed so far who was above him last time.
    const guess = order.filter((id) => (baseIndex.get(id) ?? Infinity) < xi).length;
    // What was known before his own matchups (only his are after the seeds
    // since he started)
    const before = createClosureCache();
    before.rebuild(
      results.filter((c, i) => i < seedCount || (c.winner !== x && c.loser !== x))
    );
    const startBounds = boundsOf(x, order, before.closure);
    const start = Math.min(Math.max(guess, startBounds.lo), startBounds.hi);
    const found = locate(x, order, start, closure);
    if ('pos' in found) {
      order.splice(found.pos, 0, x);
      continue;
    }
    return {
      order,
      nextPair: [order[found.ask], x],
      placing: x,
      placed: k,
      toPlace: toMove.length,
    };
  }
  return { order, nextPair: null, placing: null, placed: toMove.length, toPlace: toMove.length };
};

// Old rank (1-based) minus new rank: positive moved up
export const movementSince = (
  baseOrder: readonly string[],
  order: readonly string[]
): Map<string, number> => {
  const before = new Map(baseOrder.map((id, i) => [id, i]));
  const moves = new Map<string, number>();
  order.forEach((id, i) => {
    const was = before.get(id);
    if (was !== undefined) moves.set(id, was - i);
  });
  return moves;
};

// "My Top 100 (updated Dec 2)" — an update of an update keeps the root name
export const updateSessionName = (fromName: string, at: Date = new Date()): string => {
  const root = fromName.replace(/\s*\(updated [^)]*\)\s*$/i, '').trim() || 'My Rankings';
  const day = at.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  return `${root} (updated ${day})`;
};

// Drives whole ranking updates with a "perfect answer" oracle: the new order
// must come out exactly right, and a small change must cost few matchups.
import { describe, it, expect } from 'vitest';
import {
  createClosureCache,
  buildAnchorComparisons,
  type RankerComparison,
} from '@/features/ranker/utils/rankingEngine';
import {
  addedIds,
  buildKeepSeeds,
  createUpdateState,
  evenLines,
  lineCheckCandidates,
  locate,
  movementSince,
  podsOf,
  resolveUpdate,
  sectionLines,
  toggleLine,
  updateLineChecks,
  updateSessionName,
  type RankingUpdateState,
  type UpdatePodMode,
} from '@/features/ranker/utils/rankingUpdate';

const createRandom = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const ids = (n: number) => Array.from({ length: n }, (_, i) => `p${i + 1}`);

// Run an update to the end, answering from `truth` (best first)
const runUpdate = (
  baseOrder: string[],
  truth: string[],
  lines: number[],
  modes: UpdatePodMode[],
  added: string[] = []
) => {
  const state: RankingUpdateState = {
    ...createUpdateState({ fromSessionId: null, fromName: 'x', fromDate: null, baseOrder }),
    lines,
    modes,
    added,
  };
  const rank = new Map(truth.map((id, i) => [id, i]));
  const cache = createClosureCache();
  const results: RankerComparison[] = [];
  const add = (c: RankerComparison) => {
    if (!cache.closure[c.loser]?.has(c.winner) && !cache.closure[c.winner]?.has(c.loser)) {
      expect(cache.addEdge(c.winner, c.loser)).toBe(true);
      results.push(c);
    }
  };
  buildKeepSeeds(state).forEach(add);
  let screens = 0;
  for (const check of updateLineChecks(state)) {
    const candidates = lineCheckCandidates(state, check.anchorId, cache.closure);
    const better = candidates.filter((id) => rank.get(id)! < rank.get(check.anchorId)!);
    buildAnchorComparisons(
      check.anchorId,
      candidates.map((id) => ({ id })),
      better
    ).forEach(add);
    screens++;
  }
  const seedCount = results.length;
  let matchups = 0;
  for (let guard = 0; guard < 10_000; guard++) {
    const { nextPair, order } = resolveUpdate(state, cache.closure, results, seedCount);
    if (!nextPair) return { order, matchups, screens };
    const [a, b] = nextPair;
    expect(Boolean(cache.closure[a]?.has(b) || cache.closure[b]?.has(a))).toBe(false);
    add(rank.get(a)! < rank.get(b)! ? { winner: a, loser: b } : { winner: b, loser: a });
    matchups++;
  }
  throw new Error('update did not finish');
};

// Move a few players by up to `reach` spots
const nudge = (order: string[], moves: number, reach: number, random: () => number) => {
  const next = [...order];
  for (let m = 0; m < moves; m++) {
    const from = Math.floor(random() * next.length);
    const [id] = next.splice(from, 1);
    const shift = Math.round((random() * 2 - 1) * reach);
    const to = Math.min(next.length, Math.max(0, from + shift));
    next.splice(to, 0, id);
  }
  return next;
};

describe('ranking update', () => {
  it('reproduces the walkthrough example', () => {
    // Oct 27: A..L. Now J is #2, C fell to #7, small shuffles
    const base = 'ABCDEFGHIJKL'.split('');
    const truth = 'AJBDEFCGHILK'.split('');
    const { order, matchups, screens } = runUpdate(base, truth, [4, 8], [
      'rerank',
      'rerank',
      'rerank',
    ]);
    expect(order).toEqual(truth);
    expect(screens).toBe(2);
    // About a third of ranking 12 from scratch (~29)
    expect(matchups).toBeLessThanOrEqual(12);
  });

  it('confirms an unchanged list with one matchup per player', () => {
    const base = ids(30);
    const { order, matchups } = runUpdate(base, base, [], ['rerank']);
    expect(order).toEqual(base);
    expect(matchups).toBe(29);
  });

  it('always finds the true order when every pod is re-ranked', () => {
    const random = createRandom(7);
    for (let trial = 0; trial < 60; trial++) {
      const n = 5 + Math.floor(random() * 60);
      const base = ids(n);
      const truth = trial % 3 === 0
        ? [...base].sort(() => random() - 0.5)
        : nudge(base, 1 + Math.floor(random() * 8), 1 + Math.floor(random() * n), random);
      const lines = evenLines(n, 3 + Math.floor(random() * 12));
      const { order } = runUpdate(base, truth, lines.lines, lines.modes);
      expect(order).toEqual(truth);
    }
  });

  it('finds the true order around kept pods', () => {
    const random = createRandom(11);
    for (let trial = 0; trial < 60; trial++) {
      const n = 10 + Math.floor(random() * 60);
      const base = ids(n);
      const { lines } = evenLines(n, 4 + Math.floor(random() * 10));
      const modes: UpdatePodMode[] = podsOf(base, lines).map(() =>
        random() < 0.5 ? 'keep' : 'rerank'
      );
      if (!modes.includes('rerank')) modes[0] = 'rerank';
      // Re-rank players move anywhere; kept players keep their order
      const pods = podsOf(base, lines);
      const kept = pods.flatMap((pod, i) => (modes[i] === 'keep' ? pod : []));
      const moving = pods.flatMap((pod, i) => (modes[i] === 'rerank' ? pod : []));
      const truth = [...kept];
      moving.forEach((id) => truth.splice(Math.floor(random() * (truth.length + 1)), 0, id));
      const { order } = runUpdate(base, truth, lines, modes);
      expect(order).toEqual(truth);
    }
  });

  it('costs far less than ranking from scratch when little changed', () => {
    const random = createRandom(3);
    const base = ids(100);
    const truth = nudge(base, 12, 6, random);
    const { lines, modes } = evenLines(100, 20);
    const { order, matchups } = runUpdate(base, truth, lines, modes);
    expect(order).toEqual(truth);
    // From scratch needs 525+; confirming each neighbour alone is 99
    expect(matchups).toBeLessThan(160);
  });

  it('lets a player escape a single re-ranked stretch', () => {
    const base = ids(100);
    // #50 is now #20; everything else holds
    const truth = [...base];
    const [riser] = truth.splice(49, 1);
    truth.splice(19, 0, riser);
    const { order, matchups } = runUpdate(base, truth, [34, 65], ['keep', 'rerank', 'keep']);
    expect(order).toEqual(truth);
    // 31 players to confirm, plus about log2(34) to slot the riser
    expect(matchups).toBeLessThan(45);
  });

  it('takes the line player from the kept side', () => {
    const base = ids(10);
    const state = { baseOrder: base, lines: [3, 6], modes: ['keep', 'rerank', 'keep'] as UpdatePodMode[] };
    expect(updateLineChecks(state).map((c) => c.anchorId)).toEqual(['p3', 'p7']);
    const both = { baseOrder: base, lines: [3, 6], modes: ['keep', 'keep', 'rerank'] as UpdatePodMode[] };
    expect(updateLineChecks(both).map((c) => c.line)).toEqual([1]);
  });

  it('asks the neighbour above first', () => {
    const cache = createClosureCache();
    expect(locate('x', ['a', 'b', 'c'], 3, cache.closure)).toEqual({ ask: 2 });
    expect(locate('x', ['a', 'b', 'c'], 1, cache.closure)).toEqual({ ask: 0 });
  });

  it('keeps pod modes when lines are added and removed', () => {
    const base = ids(10);
    let s = { baseOrder: base, lines: [] as number[], modes: ['rerank'] as UpdatePodMode[] };
    s = { ...s, ...toggleLine(s, 5) };
    s = { ...s, modes: ['keep', 'rerank'] };
    s = { ...s, ...toggleLine(s, 2) };
    expect(s.lines).toEqual([2, 5]);
    expect(s.modes).toEqual(['keep', 'keep', 'rerank']);
    s = { ...s, ...toggleLine(s, 5) };
    expect(s.lines).toEqual([2]);
    expect(s.modes).toEqual(['keep', 'keep']);
  });

  it('reports movement and names updates', () => {
    const moves = movementSince(['a', 'b', 'c'], ['c', 'a', 'b']);
    expect(moves.get('c')).toBe(2);
    expect(moves.get('a')).toBe(-1);
    const day = new Date(2026, 11, 2);
    expect(updateSessionName('My Top 100', day)).toBe('My Top 100 (updated Dec 2)');
    expect(updateSessionName('My Top 100 (updated Nov 1)', day)).toBe('My Top 100 (updated Dec 2)');
  });

  it('sets lines for re-ranking just one section', () => {
    expect(sectionLines(100, 35, 65)).toEqual({ lines: [34, 65], modes: ['keep', 'rerank', 'keep'] });
    expect(sectionLines(100, 1, 20)).toEqual({ lines: [20], modes: ['rerank', 'keep'] });
    expect(sectionLines(100, 81, 100)).toEqual({ lines: [80], modes: ['keep', 'rerank'] });
    expect(sectionLines(100, 1, 100)).toEqual({ lines: [], modes: ['rerank'] });
    // Out-of-range numbers are pulled into the list
    expect(sectionLines(20, 15, 99)).toEqual({ lines: [14], modes: ['keep', 'rerank'] });
  });

  it('places added players anywhere, around kept and re-ranked pods', () => {
    const random = createRandom(23);
    for (let trial = 0; trial < 60; trial++) {
      const n = 8 + Math.floor(random() * 50);
      const base = ids(n);
      const { lines } = evenLines(n, 3 + Math.floor(random() * 10));
      const modes: UpdatePodMode[] = podsOf(base, lines).map(() =>
        random() < 0.5 ? 'keep' : 'rerank'
      );
      const pods = podsOf(base, lines);
      const kept = pods.flatMap((pod, i) => (modes[i] === 'keep' ? pod : []));
      const moving = pods.flatMap((pod, i) => (modes[i] === 'rerank' ? pod : []));
      const added = Array.from({ length: 1 + Math.floor(random() * 4) }, (_, i) => `new${i}`);
      const truth = [...kept];
      [...moving, ...added].forEach((id) =>
        truth.splice(Math.floor(random() * (truth.length + 1)), 0, id)
      );
      const { order } = runUpdate(base, truth, lines, modes, added);
      expect(order).toEqual(truth);
    }
  });

  it('adds new players to an otherwise unchanged list in a few matchups each', () => {
    const base = ids(100);
    const truth = [...base];
    truth.splice(7, 0, 'rookie');
    truth.splice(60, 0, 'breakout');
    const { order, matchups, screens } = runUpdate(base, truth, [], ['keep'], ['rookie', 'breakout']);
    expect(order).toEqual(truth);
    expect(screens).toBe(0);
    // About log2(100) each
    expect(matchups).toBeLessThanOrEqual(16);
  });

  it('ignores an added player who was already in the list', () => {
    const base = ids(5);
    expect(addedIds({ baseOrder: base, added: ['p2', 'x', 'x'] })).toEqual(['x']);
  });
});

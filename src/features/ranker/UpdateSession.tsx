/**
 * FILE: src/features/ranker/UpdateSession.tsx
 * PURPOSE: Runs an update of an older ranking: lines and pods, line checks, matchups, then results with movement
 * OWNERSHIP: Feature: ranker
 *
 * HISTORY:
 *  - 2026-12-02: Created for ranking updates (BZE-375)
 *
 * LINKS:
 *  - Used in: src/features/ranker/RankingBuilder.tsx; logic: utils/rankingUpdate.ts
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PlayerCompareCard } from './PlayerCompareCard';
import { RankingResults } from './RankingResults';
import { SaveSessionButton } from './SaveSessionButton';
import { UpdateLinesStep } from './UpdateLinesStep';
import { UpdateLineCheck, formatUpdateDate } from './UpdateLineCheck';
import {
  buildAnchorComparisons,
  createClosureCache,
  type ClosureCache,
  type RankerComparison,
  type RankerPlayer,
} from './utils/rankingEngine';
import {
  addedIds,
  buildKeepSeeds,
  lineCheckCandidates,
  resolveUpdate,
  updateLineChecks,
  type RankingUpdateState,
} from './utils/rankingUpdate';
import { getPlayerName } from './utils/playerDisplay';
import type { HydratedRankerDraft } from './hooks/useRankerSession';
import type { RankerDraftPatch, RankerSetupData } from './utils/rankerLocalDraft';

type SaveStatus = 'saving' | 'saved' | 'error' | null;

type UpdateSessionProps = {
  playerPool: RankerPlayer[];
  session: HydratedRankerDraft & { setupData: RankerSetupData & { update: RankingUpdateState } };
  autosave: (patch: RankerDraftPatch) => void;
  saveAdjustments: (ranking: RankerPlayer[]) => void;
  markFinished: (finishedAt: number) => void;
  onExit: () => void;
  onStartUpdate: (ranking: RankerPlayer[], topN: number | null) => void;
  isOwner: boolean;
  saveToFirestore: () => void;
  saveStatus: SaveStatus;
  saveAsList: (ranking: RankerPlayer[]) => void | Promise<unknown>;
  listSaveStatus: SaveStatus;
  savedListMeta: { listId: string; listName: string } | null;
  // Every player who can be added to the update, by id
  allPlayers?: Record<string, RankerPlayer>;
};

export const UpdateSession = ({
  playerPool,
  session,
  autosave,
  saveAdjustments,
  markFinished,
  onExit,
  onStartUpdate,
  isOwner,
  saveToFirestore,
  saveStatus,
  saveAsList,
  listSaveStatus,
  savedListMeta,
  allPlayers,
}: UpdateSessionProps) => {
  const [setupData, setSetupData] = useState(session.setupData);
  const update = setupData.update;
  const playersById = useMemo(() => {
    const map = new Map(playerPool.map((p) => [p.id, (p.original as RankerPlayer) || p]));
    // Added players come from the whole player list until the pool reloads
    (update.added ?? []).forEach((id) => {
      const player = allPlayers?.[id];
      if (player && !map.has(id)) map.set(id, player);
    });
    return map;
  }, [playerPool, allPlayers, update.added]);
  const candidates = useMemo(() => Object.values(allPlayers ?? {}), [allPlayers]);
  // Players no longer available are left out of the update
  const live = useMemo<RankingUpdateState>(() => {
    const baseOrder = update.baseOrder.filter((id) => playersById.has(id));
    const added = (update.added ?? []).filter((id) => playersById.has(id));
    return baseOrder.length === update.baseOrder.length &&
      added.length === (update.added ?? []).length
      ? update
      : { ...update, baseOrder, added };
  }, [update, playersById]);
  const [results, setResults] = useState<RankerComparison[]>(session.results);
  const [seedCount, setSeedCount] = useState(session.seedCount);
  const [isFinished, setIsFinished] = useState(session.isFinished);
  const [finishedAt, setFinishedAt] = useState<number | null>(session.finishedAt);
  const [adjustments, setAdjustments] = useState<string[] | null>(session.adjustments);
  const [checkPrefill, setCheckPrefill] = useState<string[] | null>(null);

  const cacheRef = useRef<ClosureCache | null>(null);
  if (!cacheRef.current) {
    cacheRef.current = session.closureCache ?? createClosureCache();
  }
  const cache = cacheRef.current;

  const oldRank = useMemo(
    () => new Map(live.baseOrder.map((id, i) => [id, i + 1])),
    [live.baseOrder]
  );
  const checks = useMemo(() => updateLineChecks(live), [live]);

  const resolution = useMemo(
    () =>
      live.stage === 'ranking' ? resolveUpdate(live, cache.closure, results, seedCount) : null,
    // results drive the closure cache's contents
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [live, cache, results, seedCount]
  );

  const save = useCallback(
    (nextUpdate: RankingUpdateState, patch: RankerDraftPatch = {}) => {
      const nextSetup = { ...setupData, update: nextUpdate };
      setSetupData(nextSetup);
      autosave({ setupData: nextSetup, ...patch });
    },
    [setupData, autosave]
  );

  // Every player placed: the update is done
  useEffect(() => {
    if (!resolution || resolution.nextPair || isFinished) return;
    const now = Date.now();
    setIsFinished(true);
    setFinishedAt(now);
    markFinished(now);
  }, [resolution, isFinished, markFinished]);

  const setResultsTo = (next: RankerComparison[], rebuild: boolean) => {
    if (rebuild) cache.rebuild(next);
    setResults(next);
  };

  const startChecks = () => {
    const seeds = buildKeepSeeds(live);
    setResultsTo(seeds, true);
    setSeedCount(seeds.length);
    setCheckPrefill(null);
    save(
      { ...live, stage: checks.length ? 'checks' : 'ranking', checksDone: 0, checkStarts: [] },
      { results: seeds, seedCount: seeds.length, isFinished: false, adjustments: null }
    );
  };

  const completeCheck = (betterIds: string[]) => {
    const check = checks[live.checksDone];
    if (!check) return;
    const candidates = lineCheckCandidates(live, check.anchorId, cache.closure).map((id) => ({
      id,
    }));
    const accepted = buildAnchorComparisons(check.anchorId, candidates, betterIds).filter(
      ({ winner, loser }) => cache.addEdge(winner, loser)
    );
    const next = [...results, ...accepted];
    const checksDone = live.checksDone + 1;
    setResults(next);
    setSeedCount(next.length);
    setCheckPrefill(null);
    save(
      {
        ...live,
        stage: checksDone >= checks.length ? 'ranking' : 'checks',
        checksDone,
        checkStarts: [...live.checkStarts, results.length],
      },
      { results: next, seedCount: next.length }
    );
  };

  // Back to the previous line check (or to drawing lines). Any hand-adjusted
  // order no longer matches once those answers change.
  const backAStep = () => {
    setIsFinished(false);
    setAdjustments(null);
    const k = live.checksDone - 1;
    if (k < 0) {
      setResultsTo([], true);
      setSeedCount(0);
      save(
        { ...live, stage: 'lines', checksDone: 0, checkStarts: [] },
        { results: [], seedCount: 0, isFinished: false, adjustments: null }
      );
      return;
    }
    const startAt = live.checkStarts[k] ?? 0;
    const anchorId = checks[k]?.anchorId;
    setCheckPrefill(
      results
        .slice(startAt)
        .filter((c) => c.loser === anchorId)
        .map((c) => c.winner)
    );
    const next = results.slice(0, startAt);
    setResultsTo(next, true);
    setSeedCount(next.length);
    save(
      { ...live, stage: 'checks', checksDone: k, checkStarts: live.checkStarts.slice(0, k) },
      { results: next, seedCount: next.length, isFinished: false, adjustments: null }
    );
  };

  const handleSelect = (winner: RankerPlayer, loser: RankerPlayer) => {
    if (!cache.addEdge(winner.id, loser.id)) return;
    const next = [...results, { winner: winner.id, loser: loser.id }];
    setResults(next);
    autosave({ results: next });
  };

  const handleUndo = () => {
    if (results.length > seedCount) {
      const next = results.slice(0, -1);
      setResultsTo(next, true);
      setIsFinished(false);
      setAdjustments(null);
      autosave({ results: next, isFinished: false, adjustments: null });
      return;
    }
    backAStep();
  };

  const exitBar = (
    <div className="max-w-5xl mx-auto px-4 pt-4 flex items-center justify-between gap-3">
      <button onClick={onExit} className="text-sm text-white/50 hover:text-white transition-colors">
        ← Back to pool
      </button>
      {isOwner && !isFinished && (
        <SaveSessionButton onSave={saveToFirestore} saveStatus={saveStatus} compact />
      )}
    </div>
  );

  if (live.stage === 'lines') {
    return (
      <>
        {exitBar}
        <UpdateLinesStep
          update={live}
          playersById={playersById}
          onChange={(next) => save({ ...live, ...next })}
          onStart={startChecks}
          candidates={candidates}
          onAddedChange={
            allPlayers
              ? (added) =>
                  save(
                    { ...live, added },
                    { playerPoolIds: [...live.baseOrder, ...addedIds({ ...live, added })] }
                  )
              : undefined
          }
        />
      </>
    );
  }

  if (live.stage === 'checks') {
    const check = checks[live.checksDone];
    const anchor = check ? playersById.get(check.anchorId) : undefined;
    if (!check || !anchor) {
      // Nothing left to check (e.g. the line player is gone): go on to the matchups
      return (
        <>
          {exitBar}
          <div className="text-white text-center p-8">
            <button
              onClick={() => save({ ...live, stage: 'ranking' })}
              className="px-4 py-2 rounded bg-green-600 hover:bg-green-700"
            >
              Continue to matchups
            </button>
          </div>
        </>
      );
    }
    const candidates = lineCheckCandidates(live, check.anchorId, cache.closure)
      .map((id) => playersById.get(id))
      .filter((p): p is RankerPlayer => Boolean(p));
    return (
      <>
        {exitBar}
        <UpdateLineCheck
          key={`${live.checksDone}-${results.length}`}
          anchor={anchor}
          oldRank={oldRank}
          players={candidates}
          checkNumber={live.checksDone + 1}
          checkCount={checks.length}
          fromDate={live.fromDate}
          onComplete={completeCheck}
          onBack={backAStep}
          initialBetter={checkPrefill}
        />
      </>
    );
  }

  const order = resolution?.order ?? [];
  if (isFinished || !resolution?.nextPair) {
    const generated = order
      .map((id) => playersById.get(id))
      .filter((p): p is RankerPlayer => Boolean(p));
    const adjusted = adjustments
      ?.map((id) => playersById.get(id))
      .filter((p): p is RankerPlayer => Boolean(p));
    // A Top-N list stays N long: anyone below drops out
    const keep = live.topN && addedIds(live).length ? live.topN : generated.length;
    const shown = generated.slice(0, keep);
    const droppedOut = generated.slice(keep);
    const ranking = adjusted && adjusted.length === shown.length ? adjusted : shown;
    return (
      <>
        {exitBar}
        <div className="max-w-5xl mx-auto px-4 pt-2">
          <button
            onClick={handleUndo}
            className="text-sm text-white/50 hover:text-white transition-colors"
          >
            ↶ Undo last step
          </button>
        </div>
        <RankingResults
          ranking={ranking}
          topN={live.topN ?? null}
          onRankingAdjusted={(r) => {
            setAdjustments(r.map((p) => p.id));
            saveAdjustments(r);
          }}
          isOwner={isOwner}
          onSaveAsList={saveAsList}
          saveAsListStatus={listSaveStatus}
          savedListMeta={savedListMeta}
          previousOrder={live.baseOrder}
          previousLabel={`${live.fromName} (${formatUpdateDate(live.fromDate)})`}
          onStartUpdate={(r) => onStartUpdate(r, live.topN ?? null)}
          cutPlayers={droppedOut}
          cutTitle={`Not in your Top ${live.topN} now`}
          cutNote="In order, closest to making it first."
        />
        {isOwner && <SaveSessionButton onSave={saveToFirestore} saveStatus={saveStatus} />}
        {finishedAt && (
          <div className="text-white/30 mt-8 mb-6 text-center text-sm italic px-4">
            Updated on{' '}
            {new Date(finishedAt).toLocaleDateString(undefined, {
              year: 'numeric',
              month: 'long',
              day: 'numeric',
            })}{' '}
            from {live.fromName}
          </div>
        )}
      </>
    );
  }

  const [aboveId, placingId] = resolution.nextPair;
  const above = playersById.get(aboveId);
  const placing = playersById.get(placingId);
  if (!above || !placing) return <div className="text-white">Loading...</div>;
  // Show them in their old order so "still in this order" is the left pick
  // (a new player goes on the right)
  const leftFirst =
    (oldRank.get(aboveId) ?? Infinity) < (oldRank.get(placingId) ?? Infinity);
  const oldLabel = (id: string) => {
    const rank = oldRank.get(id);
    return rank ? `#${rank}` : '(new)';
  };
  const [left, right] = leftFirst ? [above, placing] : [placing, above];
  const date = formatUpdateDate(live.fromDate);
  return (
    <>
      {exitBar}
      <div className="flex flex-col items-center pt-6 sm:pt-12 px-4">
        <PlayerCompareCard left={left} right={right} onSelect={handleSelect} onUndo={handleUndo} />
        <p className="mt-3 text-xs text-white/45 text-center">
          On {date}: {getPlayerName(left)} {oldLabel(left.id)} · {getPlayerName(right)}{' '}
          {oldLabel(right.id)}
        </p>
        <div className="w-full max-w-xs mt-4">
          <div className="w-full bg-white/20 h-3 rounded-full">
            <div
              className="bg-amber-400 h-3 rounded-full transition-all duration-300"
              style={{
                width: `${
                  resolution.toPlace ? (resolution.placed / resolution.toPlace) * 100 : 0
                }%`,
              }}
            />
          </div>
        </div>
        <div className="mt-2 text-white/60 text-sm">
          {resolution.placed} of {resolution.toPlace} players placed ·{' '}
          {results.length - seedCount} matchups
        </div>
      </div>
    </>
  );
};

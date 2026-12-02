/**
 * FILE: src/features/ranker/UpdateLineCheck.tsx
 * PURPOSE: Line check while updating a ranking: tick everyone better than the player at a line
 * OWNERSHIP: Feature: ranker
 *
 * HISTORY:
 *  - 2026-12-02: Created for ranking updates (BZE-375)
 *
 * LINKS:
 *  - Used in: src/features/ranker/UpdateSession.tsx; logic: utils/rankingUpdate.ts
 */
import React, { useState } from 'react';
import type { RankerPlayer } from './utils/rankingEngine';
import { getHeadshotSrc, getPlayerName } from './utils/playerDisplay';

export const formatUpdateDate = (at: number | null | undefined): string =>
  at
    ? new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
    : 'last time';

type UpdateLineCheckProps = {
  anchor: RankerPlayer;
  // Old rank (1-based) of every player
  oldRank: Map<string, number>;
  players: RankerPlayer[];
  checkNumber: number;
  checkCount: number;
  fromDate: number | null;
  onComplete: (betterIds: string[]) => void;
  onBack: () => void;
  // Picks made before undo came back to this screen
  initialBetter?: string[] | null;
};

export const UpdateLineCheck = ({
  anchor,
  oldRank,
  players,
  checkNumber,
  checkCount,
  fromDate,
  onComplete,
  onBack,
  initialBetter = null,
}: UpdateLineCheckProps) => {
  const [better, setBetter] = useState<Set<string>>(() => new Set(initialBetter ?? []));
  const anchorRank = oldRank.get(anchor.id) ?? 0;
  const wasAbove = players.filter((p) => (oldRank.get(p.id) ?? Infinity) < anchorRank);

  const toggle = (id: string) =>
    setBetter((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const isLast = checkNumber === checkCount;
  return (
    <div className="text-white px-4 pt-6 pb-10 max-w-3xl mx-auto">
      <p className="text-xs font-semibold uppercase tracking-wider text-orange-300">
        Line check {checkNumber} of {checkCount}
      </p>
      <div className="mt-2 flex items-center gap-3">
        <img
          src={getHeadshotSrc(anchor)}
          alt=""
          className="w-14 h-14 rounded-xl object-cover border-2 border-orange-400"
          onError={(e) => {
            e.currentTarget.onerror = null;
            e.currentTarget.src = '/assets/headshots/default.png';
          }}
        />
        <div className="min-w-0">
          <h2 className="text-xl sm:text-2xl font-bold">
            Who is better than {getPlayerName(anchor)} right now?
          </h2>
          <p className="text-sm text-white/55">
            He was #{anchorRank} on {formatUpdateDate(fromDate)}. Tick everyone you&apos;d
            take over him today. Players are in their old order.
          </p>
        </div>
      </div>

      {players.length > 0 ? (
        <>
          <div className="mt-4 flex flex-wrap gap-2 text-xs">
            {wasAbove.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  setBetter((prev) => new Set([...prev, ...wasAbove.map((p) => p.id)]))
                }
                className="h-8 px-3 rounded-lg border border-white/15 text-white/70 hover:text-white hover:border-white/35"
              >
                Tick everyone who was above him ({wasAbove.length})
              </button>
            )}
            {better.size > 0 && (
              <button
                type="button"
                onClick={() => setBetter(new Set())}
                className="h-8 px-3 rounded-lg text-white/50 hover:text-white"
              >
                Clear
              </button>
            )}
          </div>
          <div className="mt-3 grid grid-cols-1 min-[420px]:grid-cols-2 sm:grid-cols-3 gap-1.5">
            {players.map((p) => {
              const on = better.has(p.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggle(p.id)}
                  className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-left text-sm transition-colors ${
                    on
                      ? 'bg-green-500/20 border-green-400 text-white'
                      : 'bg-white/[0.04] border-white/10 text-white/80 hover:border-white/30'
                  }`}
                >
                  {oldRank.has(p.id) ? (
                    <span className="w-7 text-right text-xs tabular-nums text-white/45">
                      {oldRank.get(p.id)}
                    </span>
                  ) : (
                    <span className="w-7 text-right text-[10px] font-bold tracking-wider text-sky-300">
                      NEW
                    </span>
                  )}
                  <span className="flex-1 min-w-0 truncate">{getPlayerName(p)}</span>
                  <span className={`text-xs ${on ? 'text-green-300' : 'text-transparent'}`}>
                    ✓
                  </span>
                </button>
              );
            })}
          </div>
        </>
      ) : (
        <p className="mt-4 text-sm text-white/55">
          Everyone is already settled against him by your earlier answers.
        </p>
      )}

      <div className="mt-6 flex items-center gap-4">
        <button
          type="button"
          onClick={() => onComplete([...better])}
          className="h-10 px-5 rounded-lg bg-green-600 hover:bg-green-500 text-sm font-semibold"
        >
          {isLast ? 'Done, start matchups' : 'Done, next line'}
        </button>
        <button
          type="button"
          onClick={onBack}
          className="text-sm text-white/50 hover:text-white transition-colors"
        >
          ← Back
        </button>
        <span className="ml-auto text-xs text-white/40">{better.size} ticked</span>
      </div>
    </div>
  );
};

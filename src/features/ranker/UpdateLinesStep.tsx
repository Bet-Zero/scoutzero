/**
 * FILE: src/features/ranker/UpdateLinesStep.tsx
 * PURPOSE: First step of updating a ranking: draw lines on the old list and choose which pods to re-rank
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
import { getPlayerName, getTeamLabel } from './utils/playerDisplay';
import {
  evenLines,
  podsOf,
  rerankIds,
  addedIds,
  sectionLines,
  toggleLine,
  updateLineChecks,
  type RankingUpdateState,
  type UpdatePodMode,
} from './utils/rankingUpdate';
import { formatUpdateDate } from './UpdateLineCheck';
import { UpdateAddPlayers } from './UpdateAddPlayers';

type LinesValue = Pick<RankingUpdateState, 'lines' | 'modes'>;

type UpdateLinesStepProps = {
  update: RankingUpdateState;
  playersById: Map<string, RankerPlayer>;
  onChange: (next: LinesValue) => void;
  onStart: () => void;
  // Players who can be added, and adding or removing one
  candidates?: RankerPlayer[];
  onAddedChange?: (added: string[]) => void;
};

const POD_SIZES = [5, 10, 15, 20, 25];

// "Re-rank only #__ to #__": one re-rank pod, everything else kept
const SectionPicker = ({
  count,
  onPick,
}: {
  count: number;
  onPick: (from: number, to: number) => void;
}) => {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const a = Number(from);
  const b = Number(to);
  const valid =
    from !== '' &&
    to !== '' &&
    Number.isInteger(a) &&
    Number.isInteger(b) &&
    a >= 1 &&
    b <= count &&
    a <= b;
  const input =
    'w-16 h-8 px-2 rounded-lg bg-white/[0.05] border border-white/15 text-white text-sm tabular-nums focus:outline-none focus:border-white/40';
  return (
    <form
      className="mt-3 flex flex-wrap items-center gap-2 text-xs"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onPick(a, b);
      }}
    >
      <label htmlFor="update-section-from" className="text-white/45">
        Re-rank only #
      </label>
      <input
        id="update-section-from"
        type="number"
        inputMode="numeric"
        min={1}
        max={count}
        placeholder="35"
        value={from}
        onChange={(e) => setFrom(e.target.value)}
        className={input}
      />
      <label htmlFor="update-section-to" className="text-white/45">
        to #
      </label>
      <input
        id="update-section-to"
        type="number"
        inputMode="numeric"
        min={1}
        max={count}
        placeholder={String(Math.min(65, count))}
        value={to}
        onChange={(e) => setTo(e.target.value)}
        className={input}
      />
      <button
        type="submit"
        disabled={!valid}
        className="h-8 px-3 rounded-lg bg-amber-400 text-black font-semibold hover:bg-amber-300 disabled:opacity-40 disabled:cursor-not-allowed"
      >
        Set
      </button>
      <span className="text-white/35">Everything above and below is kept.</span>
    </form>
  );
};

const ModeToggle = ({
  mode,
  onChange,
}: {
  mode: UpdatePodMode;
  onChange: (mode: UpdatePodMode) => void;
}) => (
  <div className="inline-flex rounded-lg border border-white/15 p-0.5 text-xs" role="group">
    {(['rerank', 'keep'] as const).map((m) => (
      <button
        key={m}
        type="button"
        aria-pressed={mode === m}
        onClick={() => onChange(m)}
        className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
          mode === m
            ? m === 'rerank'
              ? 'bg-amber-400 text-black'
              : 'bg-white/20 text-white'
            : 'text-white/55 hover:text-white'
        }`}
      >
        {m === 'rerank' ? 'Re-rank' : 'Keep'}
      </button>
    ))}
  </div>
);

export const UpdateLinesStep = ({
  update,
  playersById,
  onChange,
  onStart,
  candidates = [],
  onAddedChange,
}: UpdateLinesStepProps) => {
  const { baseOrder, lines, modes } = update;
  const pods = podsOf(baseOrder, lines);
  const toRerank = rerankIds(update).length;
  const added = addedIds(update);
  const taken = new Set([...baseOrder, ...added]);
  const checks = updateLineChecks(update).length;

  const setMode = (pod: number, mode: UpdatePodMode) =>
    onChange({ lines, modes: modes.map((m, i) => (i === pod ? mode : m)) });

  let start = 0;
  return (
    <div className="text-white px-4 pt-6 pb-28 max-w-2xl mx-auto">
      <h2 className="text-2xl font-bold">Update {update.fromName}</h2>
      <p className="mt-1 text-sm text-white/55">
        Your order from {formatUpdateDate(update.fromDate)}. Draw lines to split it into
        pods, then choose which pods to re-rank. Kept pods stay in their order.
      </p>

      <div className="mt-4 flex flex-wrap items-center gap-2 text-xs">
        <span className="text-white/45">Lines every</span>
        {POD_SIZES.filter((n) => n < baseOrder.length).map((n) => (
          <button
            key={n}
            type="button"
            onClick={() => onChange(evenLines(baseOrder.length, n))}
            className="h-8 px-3 rounded-lg border border-white/15 text-white/70 hover:text-white hover:border-white/35"
          >
            {n}
          </button>
        ))}
        {lines.length > 0 && (
          <button
            type="button"
            onClick={() => onChange({ lines: [], modes: ['rerank'] })}
            className="h-8 px-3 rounded-lg text-white/50 hover:text-white"
          >
            Clear lines
          </button>
        )}
      </div>
      <SectionPicker
        count={baseOrder.length}
        onPick={(from, to) => onChange(sectionLines(baseOrder.length, from, to))}
      />
      {onAddedChange && (
        <UpdateAddPlayers
          candidates={candidates}
          taken={taken}
          added={added
            .map((id) => playersById.get(id))
            .filter((p): p is RankerPlayer => Boolean(p))}
          topN={update.topN ?? null}
          onAdd={(id) => onAddedChange([...added, id])}
          onRemove={(id) => onAddedChange(added.filter((a) => a !== id))}
        />
      )}

      <div className="mt-4 flex flex-col">
        {pods.map((pod, podIndex) => {
          const first = start + 1;
          start += pod.length;
          const last = start;
          const mode = modes[podIndex] === 'keep' ? 'keep' : 'rerank';
          return (
            <React.Fragment key={`${first}-${last}`}>
              {podIndex > 0 && (
                <div className="flex items-center gap-2 my-2">
                  <div className="flex-1 border-t-2 border-dashed border-orange-400/80" />
                  <button
                    type="button"
                    onClick={() => onChange(toggleLine(update, first - 1))}
                    className="text-xs text-orange-300 hover:text-orange-100 px-2 py-1"
                  >
                    Remove line
                  </button>
                </div>
              )}
              <section
                className={`rounded-xl border p-2 ${
                  mode === 'rerank'
                    ? 'border-amber-400/40 bg-amber-400/[0.06]'
                    : 'border-white/10 bg-white/[0.02]'
                }`}
              >
                <div className="flex items-center justify-between gap-3 px-1 pb-2">
                  <p className="text-sm font-semibold">
                    Pod {podIndex + 1}{' '}
                    <span className="font-normal text-white/45">
                      #{first}
                      {last > first ? `–${last}` : ''}
                    </span>
                  </p>
                  <ModeToggle mode={mode} onChange={(m) => setMode(podIndex, m)} />
                </div>
                <ol className="flex flex-col">
                  {pod.map((id, i) => {
                    const rank = first + i;
                    const player = playersById.get(id);
                    const canLine = i < pod.length - 1;
                    return (
                      <li
                        key={id}
                        className="group flex items-center gap-2 px-1 py-1 rounded hover:bg-white/[0.04]"
                      >
                        <span className="w-8 text-right text-xs tabular-nums text-white/45">
                          {rank}
                        </span>
                        <span
                          className={`flex-1 min-w-0 truncate text-sm ${
                            mode === 'keep' ? 'text-white/55' : 'text-white'
                          }`}
                        >
                          {player ? getPlayerName(player) : id}
                        </span>
                        <span className="text-xs text-white/35">
                          {player ? getTeamLabel(player) ?? '' : ''}
                        </span>
                        {/* The last row keeps the same width so the teams line up */}
                        <button
                          type="button"
                          onClick={() => onChange(toggleLine(update, rank))}
                          aria-label={`Draw a line below #${rank}`}
                          disabled={!canLine}
                          aria-hidden={!canLine}
                          tabIndex={canLine ? undefined : -1}
                          className={`ml-1 text-[11px] px-2 py-0.5 rounded border border-white/[0.07] text-white/30 group-hover:text-white/60 group-hover:border-white/20 hover:!text-orange-200 hover:!border-orange-400/60 ${
                            canLine ? '' : 'invisible'
                          }`}
                        >
                          Line below
                        </button>
                      </li>
                    );
                  })}
                </ol>
              </section>
            </React.Fragment>
          );
        })}
      </div>

      <div className="fixed bottom-0 inset-x-0 z-20 bg-neutral-900/95 backdrop-blur border-t border-white/10">
        <div className="max-w-2xl mx-auto px-4 py-3 flex items-center justify-between gap-3">
          <p className="text-sm text-white/65">
            <span className="text-white font-semibold">{toRerank}</span> to re-rank
            {added.length > 0 && <> · {added.length} new</>}
            {checks > 0 && (
              <>
                {' · '}
                {checks} line {checks === 1 ? 'check' : 'checks'}
              </>
            )}
          </p>
          <button
            type="button"
            onClick={onStart}
            disabled={toRerank + added.length === 0}
            className="h-9 px-4 rounded-lg bg-white text-black text-sm font-semibold hover:bg-white/90 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            Start update
          </button>
        </div>
      </div>
    </div>
  );
};

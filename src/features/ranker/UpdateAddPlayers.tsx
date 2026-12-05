/**
 * FILE: src/features/ranker/UpdateAddPlayers.tsx
 * PURPOSE: Add players who weren't in the old ranking to an update (search, chips to remove)
 * OWNERSHIP: Feature: ranker
 *
 * HISTORY:
 *  - 2026-12-02: Created for adding new players to ranking updates
 *
 * LINKS:
 *  - Used in: src/features/ranker/UpdateLinesStep.tsx; logic: utils/rankingUpdate.ts
 */
import React, { useMemo, useState } from 'react';
import { X } from 'lucide-react';
import type { RankerPlayer } from './utils/rankingEngine';
import { getPlayerName, getTeamLabel } from './utils/playerDisplay';

const MAX_RESULTS = 8;

// Lowercase without accents, so "doncic" finds "Dončić"
const fold = (text: string): string =>
  text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

type UpdateAddPlayersProps = {
  // Everyone who can be added
  candidates: RankerPlayer[];
  // Players already in the update (the old list and anyone added)
  taken: Set<string>;
  added: RankerPlayer[];
  topN: number | null;
  onAdd: (id: string) => void;
  onRemove: (id: string) => void;
};

export const UpdateAddPlayers = ({
  candidates,
  taken,
  added,
  topN,
  onAdd,
  onRemove,
}: UpdateAddPlayersProps) => {
  const [query, setQuery] = useState('');
  const folded = useMemo(
    () => candidates.map((p) => ({ p, name: fold(getPlayerName(p)) })),
    [candidates]
  );
  const q = fold(query.trim());
  const matches =
    q.length < 2
      ? []
      : folded
          .filter(({ p, name }) => !taken.has(p.id) && name.includes(q))
          .sort((a, b) => Number(!a.name.startsWith(q)) - Number(!b.name.startsWith(q)))
          .slice(0, MAX_RESULTS)
          .map(({ p }) => p);

  return (
    <section className="mt-4 rounded-xl border border-sky-400/25 bg-sky-400/[0.04] p-3">
      <label htmlFor="update-add-player" className="text-sm font-semibold">
        Add new players
      </label>
      <p className="text-xs text-white/50 mt-0.5">
        Players who weren&apos;t on this list. They go on every line check, then get placed
        with a few matchups.
        {topN ? ` Your Top ${topN} stays ${topN} long, so whoever ends up below #${topN} drops out.` : ''}
      </p>
      <div className="relative mt-2">
        <input
          id="update-add-player"
          type="search"
          autoComplete="off"
          placeholder="Search players"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="w-full h-9 px-3 rounded-lg bg-white/[0.05] border border-white/15 text-white text-sm focus:outline-none focus:border-white/40"
        />
        {matches.length > 0 && (
          <ul className="absolute z-30 left-0 right-0 mt-1 rounded-lg border border-white/15 bg-neutral-900 shadow-xl overflow-hidden">
            {matches.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  onClick={() => {
                    onAdd(p.id);
                    setQuery('');
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2 text-left text-sm hover:bg-white/[0.08]"
                >
                  <span className="flex-1 min-w-0 truncate">{getPlayerName(p)}</span>
                  <span className="text-xs text-white/40">{getTeamLabel(p) ?? ''}</span>
                  <span className="text-xs text-sky-300">Add</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {q.length >= 2 && matches.length === 0 && (
          <p className="mt-1 text-xs text-white/40">No players to add match “{query.trim()}”.</p>
        )}
      </div>
      {added.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {added.map((p) => (
            <li
              key={p.id}
              className="inline-flex items-center gap-1 pl-2.5 pr-1 py-1 rounded-full bg-sky-400/15 border border-sky-400/30 text-sm"
            >
              <span className="text-[10px] font-bold tracking-wider text-sky-300">NEW</span>
              {getPlayerName(p)}
              <button
                type="button"
                onClick={() => onRemove(p.id)}
                aria-label={`Remove ${getPlayerName(p)}`}
                className="p-0.5 rounded-full text-white/50 hover:text-white hover:bg-white/10"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};

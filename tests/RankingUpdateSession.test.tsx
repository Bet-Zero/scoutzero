import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { UpdateSession } from '@/features/ranker/UpdateSession';
import { createClosureCache } from '@/features/ranker/utils/rankingEngine';
import { createUpdateState } from '@/features/ranker/utils/rankingUpdate';

const players = [
  { id: 'a', name: 'Alpha' },
  { id: 'b', name: 'Beta' },
  { id: 'c', name: 'Gamma' },
  { id: 'd', name: 'Delta' },
  { id: 'e', name: 'Echo' },
  { id: 'f', name: 'Foxtrot' },
];
// Echo has jumped from #5 to #2
const truth = ['a', 'e', 'b', 'c', 'd', 'f'];

const session = () => ({
  name: 'My Top 6 (updated Dec 2)',
  playerPoolIds: players.map((p) => p.id),
  setupData: {
    update: createUpdateState({
      fromSessionId: 'old',
      fromName: 'My Top 6',
      fromDate: new Date(2026, 9, 27).getTime(),
      topN: 6,
      baseOrder: players.map((p) => p.id),
    }),
  },
  results: [],
  skippedPairs: new Set<string>(),
  anchorDone: false,
  isFinished: false,
  adjustments: null,
  seedCount: 0,
  finishedAt: null,
  draftUpdatedAt: Date.now(),
  firestoreSessionId: null,
  savedListId: null,
  savedListName: null,
  closureCache: createClosureCache(),
});

const idOf = (button: Element) =>
  button.querySelector('img')?.getAttribute('src')?.match(/headshots\/(\w+)\.png/)?.[1] ?? '';

describe('UpdateSession', () => {
  afterEach(cleanup);

  it('runs an update from lines to results with movement', () => {
    const autosave = vi.fn();
    const markFinished = vi.fn();
    render(
      <UpdateSession
        playerPool={players}
        session={session()}
        autosave={autosave}
        saveAdjustments={vi.fn()}
        markFinished={markFinished}
        onExit={vi.fn()}
        onStartUpdate={vi.fn()}
        isOwner={false}
        saveToFirestore={vi.fn()}
        saveStatus={null}
        saveAsList={vi.fn()}
        listSaveStatus={null}
        savedListMeta={null}
      />
    );

    // Lines: split after #3, both pods re-ranked
    fireEvent.click(screen.getByLabelText('Draw a line below #3'));
    expect(screen.getByText('Pod 2')).toBeTruthy();
    fireEvent.click(screen.getByText('Start update'));

    // Line check against Gamma (#3): Alpha, Beta and Echo are better now
    expect(screen.getByText('Who is better than Gamma right now?')).toBeTruthy();
    fireEvent.click(screen.getByText('Tick everyone who was above him (2)'));
    fireEvent.click(screen.getByText('Echo'));
    fireEvent.click(screen.getByText('Done, start matchups'));

    // Matchups, answered from the true order
    for (let i = 0; i < 20 && document.querySelector('.compare-button'); i++) {
      const [left, right] = Array.from(document.querySelectorAll('.compare-button'));
      const pickLeft = truth.indexOf(idOf(left)) < truth.indexOf(idOf(right));
      fireEvent.click(pickLeft ? left : right);
    }

    expect(markFinished).toHaveBeenCalled();
    expect(screen.getByText('Your Top 6')).toBeTruthy();
    expect(screen.getAllByLabelText('Up 3').length).toBeGreaterThan(0);
    const saved = autosave.mock.lastCall?.[0];
    expect(saved.results.length).toBeGreaterThan(0);

    // Undo goes back to the last matchup
    fireEvent.click(screen.getByText('↶ Undo last step'));
    expect(document.querySelectorAll('.compare-button')).toHaveLength(2);
  });

  it('goes back from the first line check to drawing lines', () => {
    const autosave = vi.fn();
    render(
      <UpdateSession
        playerPool={players}
        session={session()}
        autosave={autosave}
        saveAdjustments={vi.fn()}
        markFinished={vi.fn()}
        onExit={vi.fn()}
        onStartUpdate={vi.fn()}
        isOwner={false}
        saveToFirestore={vi.fn()}
        saveStatus={null}
        saveAsList={vi.fn()}
        listSaveStatus={null}
        savedListMeta={null}
      />
    );
    fireEvent.click(screen.getByLabelText('Draw a line below #3'));
    // Keep the top pod: its order is seeded, and Gamma anchors the line
    fireEvent.click(screen.getAllByText('Keep')[0]);
    fireEvent.click(screen.getByText('Start update'));
    expect(autosave.mock.lastCall?.[0].seedCount).toBe(2);
    fireEvent.click(screen.getByText('← Back'));
    expect(screen.getByText('Start update')).toBeTruthy();
    expect(autosave.mock.lastCall?.[0].results).toEqual([]);
  });
});

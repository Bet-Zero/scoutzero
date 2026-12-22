import React from 'react';

type DraftPickLogEntry = {
  date?: string | null;
  action?: string | null;
  pick?: string | null;
  partner?: string | null;
  notes?: string | null;
};

type DraftPickInventoryRow = {
  first?: string | null;
  second?: string | null;
};

type DraftPickTrackerProps = {
  pickLog?: DraftPickLogEntry[];
  currentPicks?: Record<string, DraftPickInventoryRow | undefined>;
  inventoryUnavailable?: boolean;
  usesSavedMoves?: boolean;
};

export const DraftPickTracker = ({
  pickLog = [],
  currentPicks = {},
  inventoryUnavailable = false,
  usesSavedMoves = false,
}: DraftPickTrackerProps) => {
  const years = Array.from(new Set(Object.keys(currentPicks).map(Number))).sort(
    (a, b) => a - b
  );

  return (
    <div className="text-white">
      <h3 className="text-lg font-semibold mb-2">Draft Pick Trade Log</h3>
      {pickLog.length === 0 ? (
        <p>
          {usesSavedMoves
            ? 'See Saved Moves for draft-pick trades.'
            : 'No draft pick trades logged.'}
        </p>
      ) : (
        <table
          data-testid="team-history-pick-log-table"
          className="min-w-full text-sm bg-cockpit-raised border border-cockpit-edge rounded-md"
        >
          <thead>
            <tr>
              <th className="p-2 text-left">Date</th>
              <th className="p-2 text-left">Action</th>
              <th className="p-2 text-left">Pick</th>
              <th className="p-2 text-left">Partner Team</th>
              <th className="p-2 text-left">Notes</th>
            </tr>
          </thead>
          <tbody>
            {pickLog.map((entry, idx) => (
              <tr
                key={`${entry.date}-${idx}`}
                data-testid={`team-history-pick-log-row-${idx}`}
                className="odd:bg-cockpit-slab"
              >
                <td className="p-2">{entry.date || 'Unknown'}</td>
                <td className="p-2">{entry.action || '—'}</td>
                <td className="p-2">{entry.pick || '—'}</td>
                <td className="p-2">{entry.partner || '—'}</td>
                <td className="p-2">{entry.notes || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h3 className="mt-6 text-lg font-semibold">Current Pick Inventory</h3>
      {years.length === 0 ? (
        <p>
          {inventoryUnavailable
            ? 'Open Trade Machine and select Picks on the team card to see current picks and protections.'
            : 'No picks currently owned.'}
        </p>
      ) : (
        <table
          data-testid="team-history-current-picks-table"
          className="min-w-full text-sm bg-cockpit-raised border border-cockpit-edge rounded-md"
        >
          <thead>
            <tr>
              <th className="p-2 text-left">Year</th>
              <th className="p-2 text-left">1st Round</th>
              <th className="p-2 text-left">2nd Round</th>
            </tr>
          </thead>
          <tbody>
            {years.map((year) => (
              <tr
                key={year}
                data-testid={`team-history-current-picks-row-${year}`}
                className="odd:bg-cockpit-slab"
              >
                <td className="p-2">{year}</td>
                <td className="p-2">{currentPicks[year]?.first || '—'}</td>
                <td className="p-2">{currentPicks[year]?.second || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
};

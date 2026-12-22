import React from 'react';
import type { TradeExceptionRecord } from '@/features/architect/utils/tradeMachine/constants/types';
import { tradeExceptionAtCreation } from '@/features/architect/utils/exceptionHistory/creationBalance';

type ExceptionHistoryEntry = {
  tpeId?: string | null;
  id?: string | number | null;
  amount?: number | null;
  amountRemaining?: number | null;
  amountCreated?: number | null;
  amountConsumed?: number | null;
  remainingAmountAfter?: number | null;
  createdFrom?: string | null;
  createdSeason?: number | null;
  absorbedPlayers?: Array<{ name?: string | null }> | null;
  expiresOn?: string | null;
  expires?: string | null;
  expiresAt?: string | null;
  source?: string | null;
  sourcePlayerName?: string | null;
  date?: string | null;
  timestamp?: string | null;
  action?: string | null;
  type?: string | null;
};

type MLEHistoryEntry = {
  id?: string | number | null;
  year?: string | number | null;
  total?: number | null;
  used?: number | null;
  notes?: string | null;
};

type ExceptionHistoryRow = ExceptionHistoryEntry & {
  date: string;
  action: string;
  amount: number | null;
  source: string;
  expires: string;
  usedAtCreation?: number;
};

type ExceptionHistoryTrackerProps = {
  exceptionHistory?: ExceptionHistoryEntry[];
  balances?: readonly TradeExceptionRecord[] | null;
  mleHistory?: MLEHistoryEntry[];
};

const formatAmount = (entry: ExceptionHistoryEntry) => {
  if (typeof entry.amount === 'number') return entry.amount;
  if (typeof entry.amountRemaining === 'number') return entry.amountRemaining;
  if (typeof entry.amountConsumed === 'number') return entry.amountConsumed;
  if (typeof entry.amountCreated === 'number') return entry.amountCreated;
  return null;
};

function HistoryCell({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <td className="block break-words py-1 [@container(min-width:34rem)]:table-cell [@container(min-width:34rem)]:p-2">
      <span className="block text-[10px] uppercase text-cockpit-text-muted [@container(min-width:34rem)]:hidden">
        {label}
      </span>
      {children}
    </td>
  );
}

const calendarDay = (value: string) =>
  value.match(/^(\d{4}-\d{2}-\d{2})T\d{2}:/)?.[1] ?? value;

const activityNames = new Map([
  ['TPE_CREATED', 'Created'],
  ['TPE_CONSUMED', 'Used'],
  ['TPE_EXPIRED', 'Expired'],
]);

const mapExceptionRow = (
  entry: ExceptionHistoryEntry,
  balances?: readonly TradeExceptionRecord[] | null
): ExceptionHistoryRow => {
  const expires = entry.expiresOn || entry.expires || entry.expiresAt || '—';
  const source =
    entry.createdFrom ||
    entry.absorbedPlayers
      ?.map((player) => player.name)
      .filter(Boolean)
      .join(', ') ||
    entry.source ||
    entry.sourcePlayerName ||
    '—';
  const date = entry.date || entry.timestamp || '—';
  const rawAction = entry.action || entry.type || '—';
  const action = activityNames.get(rawAction) ?? rawAction;
  const amount = formatAmount(entry);
  const opening =
    entry.type === 'TPE_CREATED' &&
    entry.tpeId &&
    typeof amount === 'number' &&
    entry.amountCreated === amount
      ? tradeExceptionAtCreation(entry.tpeId, amount, entry, balances)
      : undefined;

  return {
    ...entry,
    date: opening?.createdOn ?? calendarDay(date),
    action,
    amount,
    source,
    expires: calendarDay(expires),
    ...(opening?.used
      ? {
          usedAtCreation: opening.used,
          remainingAmountAfter: opening.remaining,
        }
      : {}),
  };
};

export const ExceptionHistoryTracker = ({
  exceptionHistory = [],
  balances,
  mleHistory = [],
}: ExceptionHistoryTrackerProps) => {
  const renderTPEHistory = () => {
    if (exceptionHistory.length === 0) return <p>No TPE activity logged.</p>;
    const rows = exceptionHistory.map((entry) =>
      mapExceptionRow(entry, balances)
    );
    return (
      <table
        data-testid="team-history-tpe-table"
        className="block w-full text-sm bg-cockpit-raised border border-cockpit-edge rounded-md [@container(min-width:34rem)]:table"
      >
        <thead className="hidden [@container(min-width:34rem)]:table-header-group">
          <tr>
            <th className="p-2 text-left">Date</th>
            <th className="p-2 text-left">Action</th>
            <th className="p-2 text-left">Amount</th>
            <th className="p-2 text-left">Player</th>
            <th className="p-2 text-left">Expires</th>
          </tr>
        </thead>
        <tbody className="block [@container(min-width:34rem)]:table-row-group">
          {rows.map((entry, idx) => (
            <tr
              key={entry.id || idx}
              data-testid={`team-history-tpe-row-${idx}`}
              className="block px-2 py-1 odd:bg-cockpit-slab [@container(min-width:34rem)]:table-row"
            >
              <HistoryCell label="Date">{entry.date}</HistoryCell>
              <HistoryCell label="Action">{entry.action}</HistoryCell>
              <HistoryCell label="Amount">
                {entry.amount == null
                  ? '—'
                  : `$${entry.amount.toLocaleString()}`}
                {entry.usedAtCreation != null && (
                  <div className="text-xs text-cockpit-text-muted">
                    ${entry.usedAtCreation.toLocaleString()} used in this trade
                  </div>
                )}
                {typeof entry.remainingAmountAfter === 'number' && (
                  <div className="text-xs text-cockpit-text-muted">
                    ${entry.remainingAmountAfter.toLocaleString()} remaining
                  </div>
                )}
              </HistoryCell>
              <HistoryCell label="Player">{entry.source || '—'}</HistoryCell>
              <HistoryCell label="Expires">{entry.expires || '—'}</HistoryCell>
            </tr>
          ))}
        </tbody>
      </table>
    );
  };

  const renderMLEHistory = () => {
    if (mleHistory.length === 0) return <p>No MLE activity logged.</p>;
    return (
      <table
        data-testid="team-history-mle-table"
        className="block w-full text-sm bg-cockpit-raised border border-cockpit-edge rounded-md [@container(min-width:34rem)]:table"
      >
        <thead className="hidden [@container(min-width:34rem)]:table-header-group">
          <tr>
            <th className="p-2 text-left">Year</th>
            <th className="p-2 text-left">Total</th>
            <th className="p-2 text-left">Used</th>
            <th className="p-2 text-left">Remaining</th>
            <th className="p-2 text-left">Notes</th>
          </tr>
        </thead>
        <tbody className="block [@container(min-width:34rem)]:table-row-group">
          {mleHistory.map((mle, idx) => (
            <tr
              key={mle.id || idx}
              data-testid={`team-history-mle-row-${idx}`}
              className="block px-2 py-1 odd:bg-cockpit-slab [@container(min-width:34rem)]:table-row"
            >
              <HistoryCell label="Year">{mle.year || '—'}</HistoryCell>
              <HistoryCell label="Total">
                ${mle.total?.toLocaleString() ?? '—'}
              </HistoryCell>
              <HistoryCell label="Used">
                ${mle.used?.toLocaleString() ?? '—'}
              </HistoryCell>
              <HistoryCell label="Remaining">
                ${((mle.total ?? 0) - (mle.used ?? 0)).toLocaleString()}
              </HistoryCell>
              <HistoryCell label="Notes">{mle.notes || '—'}</HistoryCell>
            </tr>
          ))}
        </tbody>
      </table>
    );
  };

  return (
    <div className="text-white [container-type:inline-size]">
      <h3 className="text-lg font-semibold mb-2">Trade Exception Activity</h3>
      {renderTPEHistory()}

      <h3 className="mt-6 text-lg font-semibold">MLE Usage History</h3>
      {renderMLEHistory()}
    </div>
  );
};

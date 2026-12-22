import type { TradeExceptionRecord } from '@/features/architect/utils/tradeMachine/constants/types';

const money = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

type CreationEntry = {
  createdFrom?: unknown;
  createdSeason?: unknown;
  expiresOn?: unknown;
};

function recordedDay(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(value))
    return undefined;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return undefined;
  const day = new Date(time).toISOString().slice(0, 10);
  return day === value.slice(0, 10) ? day : undefined;
}

/**
 * A Standard TPE can be used in its own trade (A02.1/2/12). The creation
 * entry records the full limit. Only the matching saved path identifies
 * that trade's usage, which must not include subsequent draws.
 * Undefined preserves legacy entries. Null means the records conflict.
 */
export function tradeExceptionAtCreation(
  id: string,
  created: number,
  entry: CreationEntry,
  balances?: readonly TradeExceptionRecord[] | null
): { used: number; remaining: number; createdOn?: string } | undefined | null {
  const matches = balances?.filter((row) => row?.id === id);
  if (!matches?.length) return undefined;
  if (matches.length !== 1) return null;
  const [saved] = matches;
  const path = saved.salaryMatchingPath;
  if (path == null) return undefined;
  if (
    path.path !== 'STANDARD_TPE' ||
    !money(created) ||
    !money(path.preTradeSalary) ||
    (path.allowance !== 0 && path.allowance !== 250_000) ||
    (entry.createdFrom != null && saved.createdFrom != null &&
      entry.createdFrom !== saved.createdFrom) ||
    (entry.createdSeason != null && saved.createdSeason != null &&
      entry.createdSeason !== saved.createdSeason) ||
    (entry.expiresOn != null && saved.expiresOn != null &&
      (!recordedDay(entry.expiresOn) ||
        recordedDay(entry.expiresOn) !== recordedDay(saved.expiresOn))) ||
    !money(path.acquiredSalary) ||
    !money(saved.usedAmount) ||
    !money(saved.remainingAmount) ||
    path.preTradeSalary + path.allowance !== created ||
    saved.totalAmount !== created ||
    (saved.amount != null && saved.amount !== created) ||
    saved.usedAmount + saved.remainingAmount !== created ||
    path.acquiredSalary > saved.usedAmount
  )
    return null;
  return {
    createdOn: recordedDay(saved.createdOn),
    used: path.acquiredSalary,
    remaining: created - path.acquiredSalary,
  };
}

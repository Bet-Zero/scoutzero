import type { TradeExceptionRecord } from '@/features/architect/utils/tradeMachine/constants/types';

const money = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

/**
 * A Standard TPE can be used in its own trade (A02.1/2/12). The creation
 * entry records the full limit. Only the matching saved path identifies
 * that trade's usage, which must not include subsequent draws.
 * Undefined preserves legacy entries. Null means the records conflict.
 */
export function tradeExceptionAtCreation(
  id: string,
  created: number,
  balances?: readonly TradeExceptionRecord[] | null
): { used: number; remaining: number } | undefined | null {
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
    !money(path.allowance) ||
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
    used: path.acquiredSalary,
    remaining: created - path.acquiredSalary,
  };
}

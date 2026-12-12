/**
 * Owner-recorded corrections to contract figures the collected contract pages
 * got wrong (scripts/architect/data/contract-corrections-<date>.json).
 *
 * Each correction names one contract of one player and lists every field it
 * changes with the page's value (`from`) and the right one (`to`). It is
 * applied only while the page still shows every `from` value. Once the page
 * shows every `to` value it is no longer needed. Any other mix means the page
 * changed in a way the owner did not see, so the correction stops.
 *
 * The same function corrects the raw page inside the contract release
 * (contractSourceReleaseBuilder.ts) and the team books' copies of the
 * contract (scripts/architect/worldPackageCorrections.ts). The two were
 * collected separately and can hold different figures, so a correction may
 * name the one copy it fixes (`appliesTo`); by default it fixes both.
 */

/** Top-level contract fields a correction may change. */
export const CORRECTABLE_CONTRACT_FIELDS = [
  'contractType',
  'isRookieScale',
  'totalValue',
  'guaranteedValue',
  'averageAnnualValue',
  'tradeKicker',
] as const;

/** Salary-row fields a correction may change (with `season`). */
export const CORRECTABLE_ROW_FIELDS = [
  'salary',
  'capHit',
  'guaranteedAmount',
  'capPercent',
] as const;

/**
 * Row fields the pages never carry: a correction records them with
 * `from: null` (absent on the page). They feed the governed contract terms
 * only, so they correct the contract pages, never the team books.
 */
const RECORDED_ROW_FIELDS: readonly string[] = ['capPercent'];

type Scalar = string | number | boolean | null;

export type ContractFieldChange = {
  /** A salary row's season; absent for a top-level contract field. */
  season?: string;
  field:
    | (typeof CORRECTABLE_CONTRACT_FIELDS)[number]
    | (typeof CORRECTABLE_ROW_FIELDS)[number];
  from: Scalar;
  to: Scalar;
};

export type ContractCopy = 'contract-pages' | 'team-books';

export type ContractCorrection = {
  playerId: string;
  contractPath: 'contract' | 'futureContract';
  /** The copy it fixes; both when absent. */
  appliesTo?: ContractCopy;
  /** Who recorded it and when, e.g. "owner, 2026-12-12". */
  source: string;
  note: string;
  changes: ContractFieldChange[];
};

export type ContractCorrectionFacts = { corrections: ContractCorrection[] };

export type ContractCorrectionState = 'pending' | 'applied' | 'conflict';

type RawContract = Record<string, unknown>;

function rowOf(contract: RawContract, season: string) {
  const rows = Array.isArray(contract.salariesByYear)
    ? (contract.salariesByYear as Record<string, unknown>[])
    : [];
  const matches = rows.filter((row) => row?.season === season);
  return matches.length === 1 ? matches[0] : null;
}

function valueOf(
  contract: RawContract,
  change: ContractFieldChange
): { found: boolean; value: unknown } {
  if (change.season === undefined) {
    if (
      !(CORRECTABLE_CONTRACT_FIELDS as readonly string[]).includes(change.field)
    )
      return { found: false, value: undefined };
    return { found: change.field in contract, value: contract[change.field] };
  }
  if (!(CORRECTABLE_ROW_FIELDS as readonly string[]).includes(change.field))
    return { found: false, value: undefined };
  const row = rowOf(contract, change.season);
  if (row && RECORDED_ROW_FIELDS.includes(change.field))
    return { found: true, value: row[change.field] ?? null };
  return row && change.field in row
    ? { found: true, value: row[change.field] }
    : { found: false, value: undefined };
}

/** Whether a page's contract still needs the correction, already has it, or conflicts. */
export function contractCorrectionState(
  contract: unknown,
  correction: ContractCorrection
): ContractCorrectionState {
  if (
    !contract ||
    typeof contract !== 'object' ||
    correction.changes.length === 0
  )
    return 'conflict';
  const values = correction.changes.map((change) => ({
    change,
    ...valueOf(contract as RawContract, change),
  }));
  if (values.some((entry) => !entry.found)) return 'conflict';
  if (values.every((entry) => entry.value === entry.change.from))
    return 'pending';
  if (values.every((entry) => entry.value === entry.change.to))
    return 'applied';
  return 'conflict';
}

/** The corrections for one copy of the contracts. */
export function correctionsFor(
  corrections: readonly ContractCorrection[],
  copy: ContractCopy
): ContractCorrection[] {
  const own = corrections.filter(
    (correction) =>
      correction.appliesTo === undefined || correction.appliesTo === copy
  );
  if (
    copy === 'team-books' &&
    own.some((correction) =>
      correction.changes.some((change) =>
        RECORDED_ROW_FIELDS.includes(change.field)
      )
    )
  )
    throw new Error(
      'A Salary-Cap percentage correction applies to the contract pages only (appliesTo: contract-pages).'
    );
  return own;
}

/**
 * The contract with every pending correction for it applied (a copy; the
 * input is not changed). A correction the page already shows changes
 * nothing; a conflicting one throws.
 */
export function applyContractCorrections(
  contract: unknown,
  playerId: string,
  contractPath: 'contract' | 'futureContract',
  corrections: readonly ContractCorrection[]
): unknown {
  const own = corrections.filter(
    (correction) =>
      correction.playerId === playerId &&
      correction.contractPath === contractPath
  );
  if (!own.length || !contract || typeof contract !== 'object') return contract;
  let next = contract as RawContract;
  for (const correction of own) {
    const state = contractCorrectionState(next, correction);
    if (state === 'conflict')
      throw new Error(
        `The contract correction for ${playerId} (${contractPath}) does not match the contract page.`
      );
    if (state === 'applied') continue;
    next = {
      ...next,
      ...(Array.isArray(next.salariesByYear)
        ? {
            salariesByYear: (
              next.salariesByYear as Record<string, unknown>[]
            ).map((row) => ({ ...row })),
          }
        : {}),
    };
    for (const change of correction.changes) {
      if (change.season === undefined) next[change.field] = change.to;
      else rowOf(next, change.season)![change.field] = change.to;
    }
  }
  return next;
}

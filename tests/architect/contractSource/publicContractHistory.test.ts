/**
 * The public contract history replaces the browser's download of the June 5
 * release for trade timing. It carries only player IDs and salary rows, no
 * source identity, and gives every current Contract exactly the same timing
 * result as the release itself.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  PUBLIC_CONTRACT_HISTORY_TIMEOUT_MS,
  PublicContractHistoryError,
  loadPublicContractHistory,
  parsePublicContractHistory,
  setPublicContractHistoryLoaderForTests,
  type PublicContractHistory,
} from '@/features/architect/utils/contractSource/publicContractHistory';
import {
  amendmentTradeRestrictions,
  signingTradeRestrictions,
} from '@/features/architect/utils/tradeMachine/utils/tradeSigningTiming';
import { parseSandboxStart } from '@/features/architect/workspace/sandboxStart';
import type { GovernedContractState } from '@/schemas/governedContractState';
import { SOURCE_TRACE } from '../../../scripts/architect/publicSandboxStart';
import { buildPublicContractHistory } from '../../../scripts/architect/publicContractHistory';

const ROOT = join(__dirname, '../../..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const HISTORY = 'public/architect/contract-history/scoutzero-contract-history-2026-06-05-v1.json';
const JUNE5 =
  'public/architect/contract-source-releases/salaryswish-retained-2026-06-05-v1.json';
const START = 'public/architect/sandbox-starts/scoutzero-start-2026-11-14-v1.json';

type Release = {
  effectiveAt: string;
  records: { playerId: string; resultingState: GovernedContractState }[];
};

let text: string;
let history: PublicContractHistory;
let june5: Release;

beforeAll(async () => {
  text = read(HISTORY);
  history = await parsePublicContractHistory(text);
  june5 = JSON.parse(read(JUNE5));
});

describe('public contract history', () => {
  it('is the exact pinned file, rebuilt from the June 5 release, with no source identity', async () => {
    expect(text).not.toMatch(SOURCE_TRACE);
    expect(history.contracts).toHaveLength(june5.records.length);
    const rebuilt = await buildPublicContractHistory(june5);
    expect(rebuilt.text).toBe(text);
    await expect(
      parsePublicContractHistory(text.replace('2026-27', '2026-28'))
    ).rejects.toThrow(PublicContractHistoryError);
  });

  it('gives every current Contract the same trade timing as the June 5 release', async () => {
    const start = await parseSandboxStart(read(START));
    const fromRelease = (playerId: string) =>
      june5.records
        .filter((record) => record.playerId === playerId)
        .map((record) => ({
          terms: record.resultingState.terms,
          effectiveAt: june5.effectiveAt,
        }));
    const fromHistory = (playerId: string) =>
      history.contracts
        .filter((record) => record.playerId === playerId)
        .map((record) => ({ terms: record.terms, effectiveAt: history.effectiveAt }));
    let withHistory = 0;
    let changedByHistory = 0;
    for (const record of start.release.records) {
      const { playerId, terms } = record.resultingState;
      const before = { historicalContracts: fromRelease(playerId) };
      const after = { historicalContracts: fromHistory(playerId) };
      if (before.historicalContracts.length) withHistory += 1;
      if (
        JSON.stringify(signingTradeRestrictions(terms, '2026-12-20', null, after)) !==
        JSON.stringify(signingTradeRestrictions(terms, '2026-12-20', null, {}))
      )
        changedByHistory += 1;
      for (const date of ['2026-11-14', '2026-12-20', '2027-01-20']) {
        expect(
          signingTradeRestrictions(terms, date, null, after),
          `${playerId} ${date}`
        ).toEqual(signingTradeRestrictions(terms, date, null, before));
        expect(amendmentTradeRestrictions(terms, date, 2027, after)).toEqual(
          amendmentTradeRestrictions(terms, date, 2027, before)
        );
      }
    }
    // The comparison covers real history, not only empty lookups.
    expect(withHistory).toBeGreaterThan(300);
    // Between December 15 and January 15 the history decides some players'
    // Bird re-signing restriction, and the clean file decides it the same way.
    expect(changedByHistory).toBeGreaterThan(0);
  }, 120_000);
});

describe('loading the public contract history', () => {
  afterEach(() => vi.useRealTimers());

  it('gives up on a stalled request so callers fall back to no history', async () => {
    vi.useFakeTimers();
    // The shared test setup injects fixture history; use the real loader here.
    setPublicContractHistoryLoaderForTests(null);
    const stalled: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError'))
        );
      });
    const load = loadPublicContractHistory(stalled);
    const settled = expect(load).rejects.toThrow(/timed out after 15000ms/);
    await vi.advanceTimersByTimeAsync(PUBLIC_CONTRACT_HISTORY_TIMEOUT_MS);
    await settled;
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TRADE_DRAFT_CHANGED_NOTICE,
  clearKeptTradeDrafts,
  fingerprintTeamData,
  forgetTradeDraft,
  hasKeptTradeDraft,
  hasKeptTradeDraftForTeam,
  keepTradeDraft,
  takeKeptTradeDraft,
  tradeDraftKey,
} from '@/features/architect/tradeMachine/utils/tradeDraftMemory';

const WORLD = 'world-abc';
const key = tradeDraftKey({
  worldId: WORLD,
  primaryTeam: 'Hawks',
  yearKey: 2027,
  asOfDate: '2026-12-08',
});

const draft = [
  { team: { id: 'hawks', teamCode: 'ATL' }, sends: [{ id: 'kispert' }], entitlementsOut: [] },
  { team: { id: 'nets', teamCode: 'BKN' }, sends: [{ id: 'mann' }], entitlementsOut: [] },
];

function memoryLoader(data: Record<string, unknown>) {
  return vi.fn(async (_world: string, code: string) => data[code] ?? null);
}

afterEach(() => clearKeptTradeDrafts());

describe('trade draft memory', () => {
  it('keys drafts by world, team, season and date', () => {
    expect(key).toBe('world-abc|hawks|2027|2026-12-08');
    expect(tradeDraftKey({ worldId: null, primaryTeam: 'hawks', yearKey: 2027, asOfDate: null })).toBeNull();
  });

  it('restores a draft when no team in it changed', async () => {
    const data = { ATL: { players: ['a'] }, BKN: { players: ['b'] } };
    const loader = memoryLoader(data);
    keepTradeDraft(key, WORLD, draft, loader);
    expect(hasKeptTradeDraft(key)).toBe(true);
    expect(hasKeptTradeDraftForTeam(WORLD, 'hawks')).toBe(true);
    expect(hasKeptTradeDraftForTeam(WORLD, 'nets')).toBe(false);

    const restored = await takeKeptTradeDraft(key, WORLD, loader);
    expect(restored).toEqual({ status: 'restored', slots: draft });
    // Taken out of memory once restored; the editor keeps it again.
    expect(hasKeptTradeDraft(key)).toBe(false);
  });

  it('clears a draft, with a notice, when a team in it changed', async () => {
    const data: Record<string, unknown> = { ATL: { players: ['a'] }, BKN: { players: ['b'] } };
    const loader = memoryLoader(data);
    keepTradeDraft(key, WORLD, draft, loader);
    // A move is applied elsewhere: Brooklyn's stored data changes.
    data.BKN = { players: ['b', 'c'] };

    expect(await takeKeptTradeDraft(key, WORLD, loader)).toEqual({
      status: 'changed',
      notice: TRADE_DRAFT_CHANGED_NOTICE,
    });
    expect(hasKeptTradeDraft(key)).toBe(false);
  });

  it('does not restore when a team can no longer be read', async () => {
    const data: Record<string, unknown> = { ATL: { players: ['a'] }, BKN: { players: ['b'] } };
    const loader = memoryLoader(data);
    keepTradeDraft(key, WORLD, draft, loader);
    delete data.BKN;
    expect((await takeKeptTradeDraft(key, WORLD, loader)).status).toBe('changed');
  });

  it('forgets the draft when nothing is staged, on reset, and has none to restore', async () => {
    const loader = memoryLoader({ ATL: {}, BKN: {} });
    keepTradeDraft(key, WORLD, draft, loader);
    keepTradeDraft(key, WORLD, [{ team: { id: 'hawks' }, sends: [], entitlementsOut: [] }], loader);
    expect(hasKeptTradeDraft(key)).toBe(false);

    keepTradeDraft(key, WORLD, draft, loader);
    forgetTradeDraft(key);
    expect(await takeKeptTradeDraft(key, WORLD, loader)).toEqual({ status: 'none' });
  });

  it('reads each team once while the draft is edited', () => {
    const loader = memoryLoader({ ATL: {}, BKN: {} });
    keepTradeDraft(key, WORLD, draft, loader);
    keepTradeDraft(key, WORLD, [draft[0], { ...draft[1], sends: [] }], loader);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('fingerprints ignore key order but not values', () => {
    expect(fingerprintTeamData({ a: 1, b: [1, 2] })).toBe(fingerprintTeamData({ b: [1, 2], a: 1 }));
    expect(fingerprintTeamData({ a: 1 })).not.toBe(fingerprintTeamData({ a: 2 }));
    expect(fingerprintTeamData(null)).toBeNull();
  });
});

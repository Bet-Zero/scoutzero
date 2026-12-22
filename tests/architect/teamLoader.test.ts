/**
 * Team Loader Tests
 *
 * Comprehensive unit tests for teamLoader.js covering fallback chain,
 * getLeague, getPlayer, mergePlayerOverride, and recursive parent fallback scenarios.
 *
 * @file tests/architect/teamLoader.test.js
 */

import { getSigningHoldTeam } from '@/features/architect/utils/mutationPipeline.read.stateLoader.lineage';
import { createHash } from 'node:crypto';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import {
  getTeam,
  getLeague,
  getPlayer,
  mergePlayerOverride,
} from '@/features/architect/utils/teamLoader';
import {
  seedBaseData,
  seedWorldMetadata,
  seedTeamSnapshot,
  createMockWorld,
  createMockTeam,
  createMockPlayer,
  seedMockData,
} from '../helpers/architectTestHelpers.js';

function requireValue<T>(value: T | null | undefined, message: string): T {
  expect(value, message).toBeDefined();

  if (value == null) {
    throw new Error(message);
  }

  return value;
}

function requireArray<T>(value: T[] | null | undefined, message: string): T[] {
  const arrayValue = requireValue(value, message);
  expect(Array.isArray(arrayValue), message).toBe(true);
  return arrayValue;
}

function getSalaryBySeason(
  player: {
    contract?: {
      salariesByYear?: Array<{
        season?: string | null;
        salary?: number | null;
        capHit?: number | null;
        guaranteed?: boolean | null;
      }>;
    } | null;
  },
  season: string,
  message: string
) {
  const salaries = requireArray(
    player.contract?.salariesByYear,
    `${message}: expected salary rows`
  );

  return requireValue(
    salaries.find((salary) => salary.season === season),
    `${message}: expected ${season} salary row`
  );
}

function findTeamByCode<T extends { teamCode?: string | null }>(
  teams: T[],
  teamCode: string,
  message: string
): T {
  return requireValue(
    teams.find((team) => team.teamCode === teamCode),
    message
  );
}

describe('Team Loader', () => {
  beforeEach(() => {
    // Seed base data for all tests
    seedBaseData(['LAL', 'GSW', 'BOS']);
  });

  it('preserves draft fallback for team and league reads without freezing rosters', async () => {
    seedBaseData([
      'ATL',
      'BOS',
      'BKN',
      'CHA',
      'CHI',
      'CLE',
      'DAL',
      'DEN',
      'DET',
      'GSW',
      'HOU',
      'IND',
      'LAC',
      'LAL',
      'MEM',
      'MIA',
      'MIL',
      'MIN',
      'NOP',
      'NYK',
      'OKC',
      'ORL',
      'PHI',
      'PHX',
      'POR',
      'SAC',
      'SAS',
      'TOR',
      'UTA',
      'WAS',
    ]);
    const worldId = 'pre-adoption';
    seedWorldMetadata(worldId, createMockWorld({ worldId }));
    const base = createMockTeam({
      teamCode: 'LAL',
    });
    seedMockData('architect_baseTeams/LAL', {
      ...base,
      draftSourceRevisions: {
        schemaVersion: 1,
        legacyExists: true,
        versions: { '1': { entitlementIds: ['new-source-pick'] } },
      },
    });
    expect((await getTeam(null, 'LAL')).entitlementIds).toEqual([
      'new-source-pick',
    ]);
    const saved = await getTeam(worldId, 'LAL');
    expect(saved.entitlementIds).toEqual([]);
    expect(saved.roster).toEqual(base.roster);
    expect(
      (await getLeague(worldId)).find((t) => t.teamCode === 'LAL')
        ?.entitlementIds
    ).toEqual([]);
    seedTeamSnapshot(
      worldId,
      'LAL',
      createMockTeam({ teamCode: 'LAL', entitlementIds: ['world-owned'] })
    );
    expect((await getTeam(worldId, 'LAL')).entitlementIds).toEqual([
      'world-owned',
    ]);
  });

  describe('getTeam', () => {
    it('returns base team when worldId is null', async () => {
      const team = await getTeam(null, 'LAL');

      expect(team).toBeDefined();
      expect(team.teamCode).toBe('LAL');
      expect(team.teamName).toBe('Los Angeles Lakers');
      expect(team.players).toBeDefined();
      expect(Array.isArray(team.players)).toBe(true);
    });

    it('returns world snapshot when exists', async () => {
      const worldId = 'world_123';
      const world = createMockWorld({ worldId });
      seedWorldMetadata(worldId, world);

      // Provide players array to avoid hydration (which would load from base)
      const modifiedTeam = createMockTeam({
        teamCode: 'LAL',
        season: '2025-26',
        roster: ['lebron_james', 'anthony_davis'],
        players: [
          createMockPlayer({
            playerId: 'lebron_james',
            displayName: 'LeBron James',
          }),
          createMockPlayer({
            playerId: 'anthony_davis',
            displayName: 'Anthony Davis',
          }),
        ],
      });
      seedTeamSnapshot(worldId, 'LAL', modifiedTeam, { padRoster: false });

      const team = await getTeam(worldId, 'LAL');
      const players = requireArray(
        team.players,
        'Expected snapshot team players'
      );

      expect(team.teamCode).toBe('LAL');
      // players array is used for roster content, roster array contains IDs
      expect(players.length).toBe(2);
      expect(players.map((player) => player.playerId)).toEqual([
        'lebron_james',
        'anthony_davis',
      ]);
    });

    it('hydrates snapshot roster from base players when players array is missing', async () => {
      const worldId = 'world_hydrate';
      const world = createMockWorld({ worldId });
      seedWorldMetadata(worldId, world);

      const snapshotWithoutPlayers = createMockTeam({
        teamCode: 'LAL',
        season: '2026-27',
        roster: ['lebron_james'],
      });
      const { players: _players, ...snapshotWithoutPlayersRecord } =
        snapshotWithoutPlayers;
      seedMockData(
        `architect_worlds/${worldId}/teams/LAL`,
        snapshotWithoutPlayersRecord
      );

      const team = await getTeam(worldId, 'LAL');
      const players = requireArray(
        team.players,
        'Expected hydrated team players'
      );

      expect(team.teamCode).toBe('LAL');
      expect(team.season).toBe('2026-27');
      expect(Array.isArray(team.players)).toBe(true);
      expect(players.map((player) => player.player_id)).toEqual([
        'lebron_james',
      ]);
    });

    it('canonicalizes stale stored totals when loading a world snapshot', async () => {
      const worldId = 'world_totals_sync';
      seedWorldMetadata(worldId, createMockWorld({ worldId }));

      const snapshotWithStaleTotals = createMockTeam({
        teamCode: 'LAL',
        season: '2025-26',
        roster: ['lebron_james'],
        players: [
          createMockPlayer({
            playerId: 'lebron_james',
            displayName: 'LeBron James',
          }),
        ],
        totals: {
          yearKey: 2024,
          capHit: 999,
          totalSalary: 999,
        },
      });

      seedTeamSnapshot(worldId, 'LAL', snapshotWithStaleTotals, {
        padRoster: false,
      });

      const team = await getTeam(worldId, 'LAL');
      const totals = requireValue(
        team.totals,
        'Expected canonicalized team totals'
      );

      expect(totals.yearKey).toBe(2026);
      expect(totals.teamSalary).toBeNull();
      expect(totals.apronTeamSalary).toBeNull();
      expect(totals.taxSalary).toBeNull();
      expect(totals.capHit).toBeNull();
      expect(totals.totalSalary).toBeNull();
      expect(totals.salaryBooks).toMatchObject({ status: 'needs-input' });
      expect(totals.capHit).not.toBe(999);
    });

    it('falls back to parent world snapshot', async () => {
      // Create parent world with snapshot
      const parentWorldId = 'world_parent';
      const parentWorld = createMockWorld({ worldId: parentWorldId });
      seedWorldMetadata(parentWorldId, parentWorld);

      const parentTeam = createMockTeam({
        teamCode: 'LAL',
        roster: ['lebron_james'],
        players: [
          createMockPlayer({
            playerId: 'lebron_james',
            displayName: 'LeBron James',
          }),
        ],
      });
      seedTeamSnapshot(parentWorldId, 'LAL', parentTeam, { padRoster: false });

      // Create child world without snapshot
      const childWorldId = 'world_child';
      const childWorld = createMockWorld({
        worldId: childWorldId,
        parentWorldId: parentWorldId,
      });
      seedWorldMetadata(childWorldId, childWorld);

      // Get team from child world - should fall back to parent
      const team = await getTeam(childWorldId, 'LAL');
      const players = requireArray(
        team.players,
        'Expected parent fallback players'
      );

      expect(team.teamCode).toBe('LAL');
      expect(players.map((player) => player.playerId)).toEqual([
        'lebron_james',
      ]);
    });

    it('falls back to base when no snapshot', async () => {
      const worldId = 'world_123';
      const world = createMockWorld({ worldId });
      seedWorldMetadata(worldId, world);

      // No snapshot exists, should fall back to base
      const team = await getTeam(worldId, 'LAL');

      expect(team.teamCode).toBe('LAL');
      expect(team.teamName).toBe('Los Angeles Lakers');
    });

    it('recursive parent fallback chain (3 levels)', async () => {
      // Create grandparent with snapshot
      const grandparentWorldId = 'world_grandparent';
      const grandparentWorld = createMockWorld({ worldId: grandparentWorldId });
      seedWorldMetadata(grandparentWorldId, grandparentWorld);

      const grandparentTeam = createMockTeam({
        teamCode: 'LAL',
        roster: ['lebron_james'],
        players: [
          createMockPlayer({
            playerId: 'lebron_james',
            displayName: 'LeBron James',
          }),
        ],
      });
      seedTeamSnapshot(grandparentWorldId, 'LAL', grandparentTeam, {
        padRoster: false,
      });

      // Create parent world
      const parentWorldId = 'world_parent';
      const parentWorld = createMockWorld({
        worldId: parentWorldId,
        parentWorldId: grandparentWorldId,
      });
      seedWorldMetadata(parentWorldId, parentWorld);

      // Create child world
      const childWorldId = 'world_child';
      const childWorld = createMockWorld({
        worldId: childWorldId,
        parentWorldId: parentWorldId,
      });
      seedWorldMetadata(childWorldId, childWorld);

      // Get team from child - should recursively fall back to grandparent
      const team = await getTeam(childWorldId, 'LAL');
      const players = requireArray(
        team.players,
        'Expected recursive parent fallback players'
      );

      expect(team.teamCode).toBe('LAL');
      expect(players.map((player) => player.playerId)).toEqual([
        'lebron_james',
      ]);
    });

    it('throws error when teamCode is missing', async () => {
      const missingTeamCode = null as unknown as string;

      await expect(getTeam('world_123', missingTeamCode)).rejects.toThrow(
        'teamCode is required'
      );
    });

    it('throws error when base team not found', async () => {
      await expect(getTeam(null, 'INVALID')).rejects.toThrow(
        'Base team INVALID not found'
      );
    });
  });

  describe('getLeague', () => {
    beforeEach(() => {
      // getLeague needs all 30 teams seeded
      seedBaseData('all');
    });

    it('returns all 30 teams in base mode', async () => {
      const teams = await getLeague(null);

      expect(teams.length).toBe(30);
      expect(teams.every((t) => t.teamCode)).toBe(true);
    });

    it('returns mix of snapshots and base teams', async () => {
      const worldId = 'world_123';
      const world = createMockWorld({ worldId });
      seedWorldMetadata(worldId, world);

      // Create snapshot for LAL only
      const modifiedTeam = createMockTeam({
        teamCode: 'LAL',
        roster: ['lebron_james'],
        players: [
          createMockPlayer({
            playerId: 'lebron_james',
            displayName: 'LeBron James',
          }),
        ],
      });
      seedTeamSnapshot(worldId, 'LAL', modifiedTeam, { padRoster: false });

      const teams = await getLeague(worldId);
      const lalTeam = findTeamByCode(
        teams,
        'LAL',
        'Expected LAL team in league'
      );
      const lalPlayers = requireArray(
        lalTeam.players,
        'Expected LAL league players'
      );
      const gswTeam = findTeamByCode(
        teams,
        'GSW',
        'Expected GSW team in league'
      );

      expect(teams.length).toBe(30);
      expect(lalPlayers.map((player) => player.playerId)).toEqual([
        'lebron_james',
      ]);
      // Other teams should come from base
      expect(gswTeam.teamCode).toBe('GSW');
    });

    it('handles parent world fallback for league view', async () => {
      // Create parent with snapshot
      const parentWorldId = 'world_parent';
      const parentWorld = createMockWorld({ worldId: parentWorldId });
      seedWorldMetadata(parentWorldId, parentWorld);

      const parentTeam = createMockTeam({
        teamCode: 'LAL',
        roster: ['lebron_james'],
        players: [
          createMockPlayer({
            playerId: 'lebron_james',
            displayName: 'LeBron James',
          }),
        ],
      });
      seedTeamSnapshot(parentWorldId, 'LAL', parentTeam, { padRoster: false });

      // Create child without snapshot
      const childWorldId = 'world_child';
      const childWorld = createMockWorld({
        worldId: childWorldId,
        parentWorldId: parentWorldId,
      });
      seedWorldMetadata(childWorldId, childWorld);

      const teams = await getLeague(childWorldId);
      const lalTeam = findTeamByCode(
        teams,
        'LAL',
        'Expected parent fallback LAL team in league'
      );
      const lalPlayers = requireArray(
        lalTeam.players,
        'Expected parent fallback league players'
      );

      expect(teams.length).toBe(30);
      expect(lalPlayers.map((player) => player.playerId)).toEqual([
        'lebron_james',
      ]);
    });
  });

  describe('getPlayer', () => {
    const snapshotId = '2026-12-22-1122aabb';
    const startId = `scoutzero-start-${snapshotId}`;
    const asOf = '2026-12-22T08:00:00.000Z';
    const pin = { snapshotId, startId, startSha256: 'sha256:' + 'a'.repeat(64) };
    function seedPublishedWorld(worldId: string, parentWorldId: string | null = null, publicStart = pin) {
      seedWorldMetadata(worldId, createMockWorld({
        worldId,
        parentWorldId,
        currentSeason: '2026-27',
        simulationFinancialBaseline: { asOf, publicStart },
      }));
    }

    it('uses the carried contract, including a newcomer and a copied World’s own override', async () => {
      seedPublishedWorld('original');
      seedPublishedWorld('copy', 'original');
      const team = {
        players: [
          { player_id: 'newcomer', displayName: 'Fresh Player', contract: { contractType: 'rookie' } },
          { id: 'lebron_james', contract: { contractType: 'published' } },
        ],
      };
      seedMockData('architect_worlds/original/teams/LAL', team);
      seedMockData('architect_worlds/copy/teams/LAL', structuredClone(team));
      seedMockData('architect_worlds/original/teams/LAL/players/lebron_james', {
        contract: { contractType: 'later-parent-change' },
      });
      seedMockData('architect_worlds/copy/teams/LAL/players/newcomer', {
        contract: { contractType: 'modified' },
      });
      expect(await getPlayer('copy', 'LAL', 'newcomer')).toMatchObject({
        displayName: 'Fresh Player', contract: { contractType: 'modified' },
      });
      expect(await getPlayer('original', 'LAL', 'newcomer')).toMatchObject({
        displayName: 'Fresh Player', contract: { contractType: 'rookie' },
      });
      expect((await getPlayer('original', 'LAL', 'lebron_james')).contract)
        .toEqual({ contractType: 'later-parent-change' });
      expect((await getPlayer('copy', 'LAL', 'lebron_james')).contract)
        .toEqual({ contractType: 'published' });
    });

    it('uses only the verified historical free agents, even with an incompatible shared player list', async () => {
      const body = JSON.stringify({
        schemaVersion: 1, startId, effectiveAt: asOf, seasonId: '2026-27',
        contracts: {
          releaseId: 'test', releaseVersion: 1, releaseDigest: 'test', effectiveAt: asOf,
          salaryCapYear: 2027, source: { evidenceCatalog: {} }, records: [],
          coverage: { completeRecordIds: [], needsInputRecordIds: [] },
        },
        financial: {
          teams: {
            ...Object.fromEntries(Array.from({ length: 28 }, (_, i) => [i, {}])),
            PHX: { capHolds: [{ playerId: 'fresh_agent', season: '2026-27' }] },
            MIL: { capHolds: [
              { playerId: 'fresh_agent', season: '2026-27', active: false },
              { playerId: 'fresh_agent', season: '2026-27', isSigned: true },
              { playerId: 'fresh_agent', season: '2027-28' },
            ] },
          },
        },
        draft: {}, draftMetadata: {},
        freeAgents: [{
          id: 'fresh_agent', playerId: 'fresh_agent', lastTeam: null,
          name: 'Free Agent', displayName: 'Free Agent', bio: {
            position: 'G', height: null, weight: null, birthdate: null, draftYear: null,
            draftRound: null, draftPick: null, draftedBy: null, yearsOfService: 2,
          },
        }],
      });
      const startSha256 = 'sha256:' + createHash('sha256').update(body).digest('hex');
      const fetchStart = vi.fn(async () => new Response(body));
      vi.stubGlobal('fetch', fetchStart);
      try {
        seedPublishedWorld('published', null, { ...pin, startSha256 });
        seedMockData('architect_worlds/published/teams/LAL', { players: [] });
        expect(await getPlayer('published', 'LAL', 'fresh_agent')).toMatchObject({
          playerId: 'fresh_agent', bio: { yearsOfService: 2 },
        });
        await expect(getPlayer('published', 'LAL', 'lebron_james')).rejects.toThrow('this World');
        expect(await getSigningHoldTeam('published', 'fresh_agent')).toBe('PHX');
        expect(fetchStart).toHaveBeenCalledTimes(1);
        expect(fetchStart).toHaveBeenCalledWith(
          `/api/architect/sandbox-start?snapshot=${snapshotId}`, { cache: 'force-cache' }
        );
        // Neither a different digest under a cached ID nor an invalid pointer may use the shared base.
        seedPublishedWorld('published');
        await expect(getPlayer('published', 'LAL', 'fresh_agent')).rejects.toThrow('does not match');
        seedPublishedWorld('published', null, { ...pin, snapshotId: '../bad' });
        await expect(getPlayer('published', 'LAL', 'lebron_james')).rejects.toThrow('invalid starting snapshot');
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('returns base player when worldId is null', async () => {
      const player = await getPlayer(null, 'LAL', 'lebron_james');

      expect(player).toBeDefined();
      expect(player.playerId).toBe('lebron_james');
      expect(player.displayName).toBe('LeBron James');
      expect(player.contract).toBeDefined();
    });

    it('returns player with override when exists', async () => {
      const worldId = 'world_123';
      const world = createMockWorld({ worldId });
      seedWorldMetadata(worldId, world);

      // Create player override
      const playerOverride = {
        contract: {
          salariesByYear: [
            {
              season: '2025-26',
              salary: 60_000_000,
              capHit: 60_000_000,
              guaranteed: true,
            },
          ],
        },
      };

      // Path: architect_worlds/{worldId}/teams/{teamCode}/players/{playerId}
      const overridePath = `architect_worlds/${worldId}/teams/LAL/players/lebron_james`;
      seedMockData(overridePath, playerOverride);

      const player = await getPlayer(worldId, 'LAL', 'lebron_james');
      const salary2526 = getSalaryBySeason(
        player,
        '2025-26',
        'Expected override salary row'
      );

      expect(player.playerId).toBe('lebron_james');
      expect(salary2526.salary).toBe(60_000_000);
    });

    it('falls back to parent world override', async () => {
      // Create parent with player override
      const parentWorldId = 'world_parent';
      const parentWorld = createMockWorld({ worldId: parentWorldId });
      seedWorldMetadata(parentWorldId, parentWorld);

      const playerOverride = {
        contract: {
          salariesByYear: [
            {
              season: '2025-26',
              salary: 55_000_000,
              capHit: 55_000_000,
              guaranteed: true,
            },
          ],
        },
      };

      // Path: architect_worlds/{worldId}/teams/{teamCode}/players/{playerId}
      const overridePath = `architect_worlds/${parentWorldId}/teams/LAL/players/lebron_james`;
      seedMockData(overridePath, playerOverride);

      // Create child without override
      const childWorldId = 'world_child';
      const childWorld = createMockWorld({
        worldId: childWorldId,
        parentWorldId: parentWorldId,
      });
      seedWorldMetadata(childWorldId, childWorld);

      const player = await getPlayer(childWorldId, 'LAL', 'lebron_james');
      const salary2526 = getSalaryBySeason(
        player,
        '2025-26',
        'Expected parent override salary row'
      );

      expect(player.playerId).toBe('lebron_james');
      expect(salary2526.salary).toBe(55_000_000);
    });

    it('throws error when teamCode is missing', async () => {
      const missingTeamCode = null as unknown as string;

      await expect(
        getPlayer('world_123', missingTeamCode, 'lebron_james')
      ).rejects.toThrow('teamCode and playerId are required');
    });

    it('throws error when playerId is missing', async () => {
      const missingPlayerId = null as unknown as string;

      await expect(
        getPlayer('world_123', 'LAL', missingPlayerId)
      ).rejects.toThrow('teamCode and playerId are required');
    });

    it('throws error when base player not found', async () => {
      await expect(
        getPlayer(null, 'LAL', 'nonexistent_player')
      ).rejects.toThrow('Base player nonexistent_player not found');
    });
  });

  describe('mergePlayerOverride', () => {
    it('merges contract changes correctly', () => {
      const basePlayer = createMockPlayer({
        playerId: 'test_player',
        displayName: 'Test Player',
      });

      const override = {
        contract: {
          contractType: 'Extension',
          totalValue: 100_000_000,
        },
      };

      const merged = mergePlayerOverride(basePlayer, override);
      const contract = requireValue(
        merged.contract,
        'Expected merged contract'
      );

      expect(merged.playerId).toBe('test_player');
      expect(contract.contractType).toBe('Extension');
      expect(contract.totalValue).toBe(100_000_000);
      // Base contract fields should still exist
      expect(contract.startSeason).toBeDefined();
    });

    it('merges salariesByYear array correctly', () => {
      const basePlayer = createMockPlayer({
        playerId: 'test_player',
      });

      const override = {
        contract: {
          salariesByYear: [
            {
              season: '2025-26',
              salary: 20_000_000,
              capHit: 20_000_000,
              guaranteed: true,
            },
            {
              season: '2026-27',
              salary: 25_000_000,
              capHit: 25_000_000,
              guaranteed: true,
            },
          ],
        },
      };

      const merged = mergePlayerOverride(basePlayer, override);
      const contract = requireValue(
        merged.contract,
        'Expected merged contract'
      );
      const salariesByYear = requireArray(
        contract.salariesByYear,
        'Expected merged salariesByYear rows'
      );

      expect(salariesByYear.length).toBe(2);
      expect(salariesByYear[0]?.salary).toBe(20_000_000);
      expect(salariesByYear[1]?.salary).toBe(25_000_000);
    });

    it('replaces, appends, and sorts salariesByYear entries by season', () => {
      const basePlayer = createMockPlayer({
        playerId: 'test_player',
      });

      const override = {
        contract: {
          salariesByYear: [
            {
              season: '2026-27',
              salary: 30_000_000,
              capHit: 30_000_000,
            },
            {
              season: '2024-25',
              salary: 8_000_000,
              capHit: 8_000_000,
              guaranteed: true,
            },
          ],
        },
      };

      const merged = mergePlayerOverride(basePlayer, override);
      const contract = requireValue(
        merged.contract,
        'Expected merged contract'
      );
      const salariesByYear = requireArray(
        contract.salariesByYear,
        'Expected merged salariesByYear rows'
      );
      const salary202627 = requireValue(
        salariesByYear.find((salary) => salary.season === '2026-27'),
        'Expected 2026-27 salary row'
      );
      const salary202526 = requireValue(
        salariesByYear.find((salary) => salary.season === '2025-26'),
        'Expected 2025-26 salary row'
      );

      expect(salariesByYear.map((salary) => salary.season)).toEqual([
        '2024-25',
        '2025-26',
        '2026-27',
      ]);
      expect(salary202627.salary).toBe(30_000_000);
      expect(salary202526.salary).toBe(10_000_000);
    });

    it('merges bio changes correctly', () => {
      const basePlayer = createMockPlayer({
        playerId: 'test_player',
      });

      const override = {
        bio: {
          position: 'PG',
          age: 30,
        },
      };

      const merged = mergePlayerOverride(basePlayer, override);
      const bio = requireValue(merged.bio, 'Expected merged bio');

      expect(bio.position).toBe('PG');
      expect(bio.age).toBe(30);
      // Other bio fields should still exist
      expect(bio.experience).toBeDefined();
    });

    it('returns base player when override is null', () => {
      const basePlayer = createMockPlayer({
        playerId: 'test_player',
      });

      const merged = mergePlayerOverride(basePlayer, null);

      expect(merged).toEqual(basePlayer);
    });

    it('handles empty override', () => {
      const basePlayer = createMockPlayer({
        playerId: 'test_player',
      });

      const merged = mergePlayerOverride(basePlayer, {});

      expect(merged.playerId).toBe('test_player');
      expect(merged.contract).toBeDefined();
    });
  });
});

/**
 * FILE: src/tests/architect/dashboardWorldBoundary.compatibility.guardrail.test.tsx
 * PURPOSE: Guardrail coverage for the E109 dashboard/world TS authorities and JSX shims.
 * OWNERSHIP: Feature: architect/GMDashboard
 *
 * @vitest-environment jsdom
 */

import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';
import { GMDashboard } from '@/features/architect/GMDashboard/GMDashboard';
import * as GMDashboardModule from '@/features/architect/GMDashboard/GMDashboard';
import { WorldSelector } from '@/features/architect/GMDashboard/components/WorldSelector';
import * as WorldSelectorModule from '@/features/architect/GMDashboard/components/WorldSelector';
import {
  SeasonAdvanceModal,
  SeasonAdvanceModal as NamedSeasonAdvanceModal,
} from '@/features/architect/GMDashboard/components/SeasonAdvanceModal';
import * as SeasonAdvanceModalModule from '@/features/architect/GMDashboard/components/SeasonAdvanceModal';

describe('E109 dashboard/world boundary compatibility guardrails', () => {
  const gmDashboardRoot = path.resolve(
    __dirname,
    '../../features/architect/GMDashboard'
  );
  const componentsRoot = path.join(gmDashboardRoot, 'components');
  const hooksRoot = path.join(gmDashboardRoot, 'hooks');
  const GMDASHBOARD_TSX_SPECIFIER =
    '../../features/architect/GMDashboard/GMDashboard.tsx';
  const WORLD_SELECTOR_TSX_SPECIFIER =
    '../../features/architect/GMDashboard/components/WorldSelector.tsx';
  const SEASON_ADVANCE_MODAL_TSX_SPECIFIER =
    '../../features/architect/GMDashboard/components/SeasonAdvanceModal.tsx';
  const readSource = (root: string, relativePath: string) =>
    fs.readFileSync(path.join(root, relativePath), 'utf-8');

  it('deletes the retired JSX shims', () => {
    expect(fs.existsSync(path.join(gmDashboardRoot, 'GMDashboard.jsx'))).toBe(
      false
    );
    expect(
      fs.existsSync(path.join(componentsRoot, 'WorldSelector.jsx'))
    ).toBe(false);
    expect(
      fs.existsSync(path.join(componentsRoot, 'SeasonAdvanceModal.jsx'))
    ).toBe(false);
  });

  // updated: Wave 3 export-shape change — GMDashboard is now named-only (see commits 10f5fed7, 692f4f8a)
  it('preserves GMDashboard named-only export parity across extensionless and TSX authority imports', async () => {
    const GMDashboardTsxModule = await import(GMDASHBOARD_TSX_SPECIFIER);

    expect(Object.keys(GMDashboardModule)).toEqual(['GMDashboard']);
    expect(Object.keys(GMDashboardTsxModule)).toEqual(['GMDashboard']);
    expect(GMDashboardModule.GMDashboard).toBe(GMDashboard);
    expect(GMDashboardTsxModule.GMDashboard).toBe(GMDashboard);
    expect('default' in GMDashboardModule).toBe(false);
    expect('default' in GMDashboardTsxModule).toBe(false);
  });

  it('preserves WorldSelector named-only export parity across extensionless and TSX authority imports', async () => {
    const WorldSelectorTsxModule = await import(WORLD_SELECTOR_TSX_SPECIFIER);

    expect(Object.keys(WorldSelectorModule)).toEqual(['WorldSelector']);
    expect(Object.keys(WorldSelectorTsxModule)).toEqual(['WorldSelector']);
    expect('default' in WorldSelectorModule).toBe(false);
    expect('default' in WorldSelectorTsxModule).toBe(false);
    expect(WorldSelectorModule.WorldSelector).toBe(WorldSelector);
    expect(WorldSelectorTsxModule.WorldSelector).toBe(WorldSelector);
  });

  // updated: Wave 3 export-shape change — SeasonAdvanceModal is now named-only (see commits 10f5fed7, 692f4f8a)
  it('preserves SeasonAdvanceModal named-only export parity across extensionless and TSX authority imports', async () => {
    const SeasonAdvanceModalTsxModule = await import(
      SEASON_ADVANCE_MODAL_TSX_SPECIFIER
    );

    expect(Object.keys(SeasonAdvanceModalModule).sort()).toEqual([
      'SeasonAdvanceModal',
    ]);
    expect(Object.keys(SeasonAdvanceModalTsxModule).sort()).toEqual([
      'SeasonAdvanceModal',
    ]);
    expect(SeasonAdvanceModalModule.SeasonAdvanceModal).toBe(SeasonAdvanceModal);
    expect(SeasonAdvanceModalModule.SeasonAdvanceModal).toBe(
      NamedSeasonAdvanceModal
    );
    expect(SeasonAdvanceModalTsxModule.SeasonAdvanceModal).toBe(SeasonAdvanceModal);
    expect(SeasonAdvanceModalTsxModule.SeasonAdvanceModal).toBe(
      NamedSeasonAdvanceModal
    );
  });

  it('keeps the TSX authorities on the expected export surfaces', () => {
    const gmDashboardSource = readSource(gmDashboardRoot, 'GMDashboard.tsx');
    const worldSelectorSource = readSource(componentsRoot, 'WorldSelector.tsx');
    const seasonAdvanceModalSource = readSource(
      componentsRoot,
      'SeasonAdvanceModal.tsx'
    );

    // updated: Wave 3 export-shape change — GMDashboard is now a named export (see commits 10f5fed7, 692f4f8a)
    expect(gmDashboardSource).toContain('export const GMDashboard = () => {');
    expect(gmDashboardSource).not.toContain('export default GMDashboard;');

    expect(worldSelectorSource).toContain('export function WorldSelector(');
    expect(worldSelectorSource).not.toContain('export default WorldSelector');
    expect(worldSelectorSource).toContain(
      'activeWorldOwner: ArchitectActiveWorldOwner;'
    );
    expect(worldSelectorSource).toContain(
      'worldModeBoundary: ArchitectWorldModeBoundary;'
    );
    expect(worldSelectorSource).toContain(
      'saveState?: ArchitectTeamPlanSaveState | null;'
    );
    expect(worldSelectorSource).toContain(
      'const { worldId, setActiveWorld } = activeWorldOwner;'
    );
    expect(worldSelectorSource).toContain(
      "const isWorldBacked = worldModeBoundary.kind === 'world';"
    );
    expect(worldSelectorSource).toContain(
      'const commitActiveWorldSelection = useCallback('
    );
    expect(worldSelectorSource).toContain('setActiveWorld(nextWorldId);');
    expect(worldSelectorSource).toContain(
      'const clearActiveWorldSelection = useCallback('
    );
    expect(worldSelectorSource).toContain('archiveWorld,');
    expect(worldSelectorSource).toContain('await archiveWorld(worldId, userId);');
    expect(worldSelectorSource).toContain(
      'const result = (await purgeWorld(deleteWorldId)) as PurgeResultLike;'
    );
    expect(worldSelectorSource).not.toContain('await deleteWorld(');
    expect(worldSelectorSource).not.toContain(
      'await updateWorldMetadata(worldId, { isArchived: true });'
    );
    expect(worldSelectorSource).not.toContain('localStorage.getItem(');
    expect(worldSelectorSource).not.toContain('localStorage.setItem(');
    expect(worldSelectorSource).not.toContain('localStorage.removeItem(');

    expect(seasonAdvanceModalSource).toContain(
      'export const SeasonAdvanceModal: SeasonAdvanceModalComponent = ({'
    );
    expect(seasonAdvanceModalSource).toContain('SeasonAdvanceModal.propTypes = {');
    // updated: Wave 3 export-shape change — SeasonAdvanceModal no longer has a default export (see commits 10f5fed7, 692f4f8a)
    expect(seasonAdvanceModalSource).not.toContain(
      'export default SeasonAdvanceModal;'
    );
  });

  it('keeps production offseason reload wiring on the GMDashboard/useArchitectState authority seam', () => {
    const gmDashboardSource = readSource(gmDashboardRoot, 'GMDashboard.tsx');
    // useArchitectState was split into satellites (.types/.worldLoader/
    // .worldTracker/.freeAgents/.helpers). Scan the whole authority family so the
    // reload/world-owner wiring assertions resolve wherever the split relocated
    // them (type shapes moved to .types, the world loader to .worldLoader).
    const useArchitectStateSource = [
      'useArchitectState.ts',
      'useArchitectState.types.ts',
      'useArchitectState.worldLoader.ts',
      'useArchitectState.worldTracker.ts',
      'useArchitectState.freeAgents.ts',
      'useArchitectState.helpers.ts',
    ]
      .map((file) => readSource(hooksRoot, file))
      .join('\n');

    expect(useArchitectStateSource).toContain(
      'export interface ReloadActiveWorldTeamDataOptions {'
    );
    expect(useArchitectStateSource).toContain('refreshRosterBundle?: boolean;');
    expect(useArchitectStateSource).toContain(
      'reloadActiveWorldTeamData: ('
    );
    expect(useArchitectStateSource).toContain(
      'options?: ReloadActiveWorldTeamDataOptions'
    );
    expect(useArchitectStateSource).toContain(
      'Promise<ReloadActiveWorldTeamDataResult | null>;'
    );
    expect(useArchitectStateSource).toContain(
      'const reloadActiveWorldTeamData = useCallback('
    );
    expect(useArchitectStateSource).toContain(
      'activeWorldOwner: ArchitectActiveWorldOwner;'
    );
    expect(useArchitectStateSource).toContain(
      'worldCurrentSeason: string | null;'
    );
    expect(useArchitectStateSource).toContain(
      'worldMetadataLoading: boolean;'
    );
    expect(useArchitectStateSource).toContain(
      'worldTimeOwner: ArchitectWorldTimeOwner;'
    );
    expect(useArchitectStateSource).toContain(
      'worldModeBoundary: ArchitectWorldModeBoundary;'
    );
    expect(useArchitectStateSource).toContain(
      'export type ArchitectWorldModeBoundary ='
    );
    expect(useArchitectStateSource).toContain(
      'const activeWorldOwner = useMemo<ArchitectActiveWorldOwner>('
    );
    expect(useArchitectStateSource).toContain(
      'const readPersistedActiveWorldId = (userId: string) =>'
    );
    expect(useArchitectStateSource).toContain(
      'const writePersistedActiveWorldId = ('
    );
    expect(useArchitectStateSource).toContain(
      'const resolveUsableActiveWorldId = async ('
    );
    expect(useArchitectStateSource).toContain(
      'const resetActiveWorldDerivedState = useCallback(() => {'
    );
    expect(useArchitectStateSource).toContain(
      'const clearActiveWorldState = useCallback(() => {'
    );
    expect(useArchitectStateSource).toContain(
      'type CoordinatedWorldRosterBundle = {'
    );
    expect(useArchitectStateSource).toContain(
      'type CoordinatedWorldLoadBundle ='
    );
    expect(useArchitectStateSource).toContain(
      'const prepareCoordinatedWorldLoad = useCallback('
    );
    expect(useArchitectStateSource).toContain(
      'const loadCoordinatedWorldBundle = useCallback('
    );
    expect(useArchitectStateSource).toContain(
      'const applyCoordinatedWorldBundle = useCallback('
    );
    expect(useArchitectStateSource).toContain(
      'const [roster, loadedMetadata] = await Promise.all(['
    );
    expect(useArchitectStateSource).toContain(
      'const worldTimeOwner = useMemo<ArchitectWorldTimeOwner>('
    );
    expect(useArchitectStateSource).toContain(
      'const worldModeBoundary = useMemo<ArchitectWorldModeBoundary>(() => {'
    );
    expect(useArchitectStateSource).toContain(
      'const updateAsOfDate = useCallback('
    );
    expect(useArchitectStateSource).toContain(
      'const addDaysToIsoDate = (isoDate: string, dayCount: number): string => {'
    );
    expect(useArchitectStateSource).toContain(
      'await updateWorldAsOfDate(worldId, nextAsOfDate);'
    );
    expect(useArchitectStateSource).not.toContain(
      'await updateWorldMetadata(worldId, { asOfDate: nextAsOfDate });'
    );
    expect(useArchitectStateSource).toContain(
      "throw new Error('Set a world date before advancing time');"
    );
    expect(useArchitectStateSource).not.toContain(
      'const currentDate = new Date(worldAsOfDate || getIsoDateString());'
    );
    expect(useArchitectStateSource).toContain(
      'const storedWorldId = readPersistedActiveWorldId(userId);'
    );
    expect(useArchitectStateSource).toContain(
      'writePersistedActiveWorldId(userId, worldId);'
    );
    expect(useArchitectStateSource).toContain(
      'const validatedWorldId = await resolveUsableActiveWorldId('
    );
    expect(
      useArchitectStateSource.match(/prepareCoordinatedWorldLoad\(worldId/g)
        ?.length
    ).toBe(2);
    expect(
      useArchitectStateSource.match(
        /const coordinatedBundle = await loadCoordinatedWorldBundle\(worldId/g
      )?.length
    ).toBe(2);
    expect(
      useArchitectStateSource.match(
        /applyCoordinatedWorldBundle\(coordinatedBundle\);/g
      )?.length
    ).toBe(2);
    expect(useArchitectStateSource).not.toContain(
      'const loadAndApplyWorldMetadata = useCallback('
    );
    expect(useArchitectStateSource).toContain('reloadActiveWorldTeamData,');
    expect(useArchitectStateSource).toContain('activeWorldOwner,');
    expect(useArchitectStateSource).toContain('worldTimeOwner,');
    expect(useArchitectStateSource).toContain('worldModeBoundary,');
    expect(gmDashboardSource).toContain('reloadActiveWorldTeamData,');
    expect(gmDashboardSource).toContain('activeWorldOwner,');
    expect(gmDashboardSource).toContain('worldTimeOwner,');
    expect(gmDashboardSource).toContain('worldModeBoundary,');
    // The date control is gated on the mode boundary: a saved World, or the
    // browser Sandbox (which keeps its own scenario date).
    expect(gmDashboardSource).toContain(
      "disabled={worldModeBoundary.kind !== 'world' && !isBrowserSandbox}"
    );
    expect(gmDashboardSource).toContain(
      "worldModeBoundary.kind === 'sandbox' && Boolean(worldId)"
    );
    expect(gmDashboardSource).not.toContain(
      "{userId && worldModeBoundary.kind === 'world' && ("
    );
    expect(gmDashboardSource).toContain('worldCurrentSeason,');
    expect(gmDashboardSource).toContain('worldMetadataLoading,');
    expect(gmDashboardSource).toContain(
      'onReloadWorldData: worldModeBoundary.onReloadWorldData,'
    );
    expect(gmDashboardSource).toContain(
      'worldSeason: worldCurrentSeason,'
    );
    expect(gmDashboardSource).toContain(
      'worldSeasonLoading: worldMetadataLoading,'
    );
    expect(gmDashboardSource).toContain(
      'activeWorldOwner={activeWorldOwner}'
    );
    expect(gmDashboardSource).toContain(
      'worldModeBoundary={worldModeBoundary}'
    );
    expect(gmDashboardSource).toContain(
      'saveState={workspaceContext.saveState}'
    );
    expect(gmDashboardSource).toContain('worldTimeOwner={worldTimeOwner}');
  });
});

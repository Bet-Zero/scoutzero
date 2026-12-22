/**
 * FILE: src/features/architect/GMDashboard/hooks/useArchitectState.ts
 * PURPOSE: Centralized state management hook for GMDashboard - manages all dashboard state, data loading, and persistence.
 * OWNERSHIP: Feature: architect/GMDashboard
 *
 * ARCHITECT OWNERSHIP:
 * - Dashboard-state adapter.
 * - Consumes the explicit read stack through worldTeamData.ts and worldManager.ts.
 * - Owns committed-world resync, metadata patching, and stale-drop once handed a committed team snapshot.
 * - Coordinates dashboard-visible state, world metadata, and roster context.
 * - Does not own world/base fallback resolution or committed writes.
 *
 * HISTORY:
 *  - 2025-12-12: Created - extracted all state from GMDashboard.tsx (Phase 2 refactor)
 *  - 2025-12-12: Converted to TypeScript with proper type annotations
 *  - 2025-12-20: Phase 2B - wired world-aware data loading via loadWorldTeamData
 *
 * LINKS:
 *  - Plan: plans/gmdashboard_state_hook_fea52793.plan.md
 *  - Gap Analysis: docs/architect/ARCHITECT_GAP_ANALYSIS.md
 */
import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useArchitectPlayerData } from '@/features/architect/hooks/useArchitectPlayerData';
import { capProjections } from '@/features/architect/utils/capProjections';
import { useWorldLoadTracker } from './useArchitectState.worldTracker';
import { useWorldLoader } from './useArchitectState.worldLoader';
import { computeFreeAgents } from './useArchitectState.freeAgents';

// Wave 11 Step 2: type definitions extracted to submodule
export * from './useArchitectState.types';
import type {
  ActiveTab,
  ArchitectActiveWorldOwner,
  ArchitectDashboardCapSheet,
  ArchitectDashboardPlayer,
  ArchitectPlayer,
  ArchitectWorldModeBoundary,
  ArchitectWorldTimeOwner,
  CapProjectionMap,
  CapSheet,
  DashboardOffseasonSummary,
  FreeAgent,
  PlayersMap,
  UseArchitectStateParams,
  UseArchitectStateReturn,
} from './useArchitectState.types';
import { mergeWorldPlayerOverride } from './useArchitectState.types';

// Wave 11 Step 3: season helpers extracted to submodule
export * from './useArchitectState.helpers';
import {
  LOCAL_SEASON_KEY,
  findClosestYear,
  getDefaultSeasonEndYear,
  normalizeLookupKey,
  readPersistedActiveWorldId,
  resolveUsableActiveWorldId,
  seasonEndYearsFromCaps,
  seasonEndYearsForWorld,
  worldViewingSeasonEndYear,
  writePersistedActiveWorldId,
} from './useArchitectState.helpers';
import { readRoomFromUrl } from './useArchitectDeskNavigation';
import { getWorldMetadata } from '@/features/architect/utils/worldManager';
import { openBrowserSandbox } from '@/features/architect/workspace/browserSandbox';
import { isSandboxScopeId } from '@/features/architect/workspace/sandboxStore';
import { sandboxStoreForScope } from '@/features/architect/workspace/workspaceRegistry';
import { loadWorldStartingFreeAgents, worldStartPin } from '@/features/architect/workspace/sandboxStart';
import type { GovernedWaiverLifecycle } from '@/schemas/governedWaiver';
import { availableFreeAgents, freeAgentRows, loadSandboxFreeAgents } from '@/features/architect/workspace/sandboxFreeAgentPool';
import { resolveWorldLineageIdsFromMetadata } from '@/features/architect/utils/worldManager.readUtils';

function deepClone<T>(obj: T): T {
  if (typeof structuredClone === 'function') {
    return structuredClone(obj);
  }
  return JSON.parse(JSON.stringify(obj));
}

export function useArchitectState({
  teamId,
  userId,
  authLoading,
}: UseArchitectStateParams): UseArchitectStateReturn {
  // === Core data state ===
  const [baselineCapSheet, setBaselineCapSheet] = useState<CapSheet | null>(
    null
  );
  const [teamCapSheet, setTeamCapSheet] = useState<CapSheet | null>(null);
  const [freeAgents, setFreeAgents] = useState<FreeAgent[]>([]);

  // A null pool belongs to a legacy World. A pending or failed load must
  // never cause a published World to list players from the shared collection.
  const [savedPool, setSavedPool] = useState<{
    worldId: string;
    agents: FreeAgent[] | null;
  } | null>(null);

  // === World state ===
  const [worldId, setWorldId] = useState<string | null>(null);
  const [worldLineage, setWorldLineage] = useState<readonly string[]>([]);
  const [activeWorldLabel, setActiveWorldLabel] = useState<string | null>(null);
  const [worldAsOfDate, setWorldAsOfDate] = useState<string | null>(null);
  const [worldCurrentSeason, setWorldCurrentSeason] = useState<string | null>(
    null
  );
  const [rightsLedgerWorldVersion, setRightsLedgerWorldVersion] = useState<
    number | null
  >(null);
  const [worldMetadataLoading, setWorldMetadataLoading] =
    useState<boolean>(false);
  const [hasRestoredActiveWorld, setHasRestoredActiveWorld] =
    useState<boolean>(false);
  const [isUpdatingWorldAsOfDate, setIsUpdatingWorldAsOfDate] =
    useState<boolean>(false);
  const [worldWaivers, setWorldWaivers] = useState<GovernedWaiverLifecycle[]>([]);
  const [worldRosterIndex, setWorldRosterIndex] = useState<Set<string> | null>(
    null
  );
  const [worldPlayerOverrides, setWorldPlayerOverrides] = useState<
    Record<string, ArchitectPlayer>
  >({});

  useEffect(() => {
    let active = true;
    setWorldLineage([]);
    setSavedPool(null);
    if (!worldId)
      return () => {
        active = false;
      };
    const metadata = Promise.resolve().then(() => getWorldMetadata(worldId));
    if (!isSandboxScopeId(worldId)) {
      void metadata
        .then(async (value) => {
          const pin = worldStartPin(value);
          if (!pin) return null;
          const agents = await loadWorldStartingFreeAgents(pin);
          return freeAgentRows(agents.map((data) => ({ id: data.id, data })));
        })
        .then((agents) => {
          if (active) setSavedPool({ worldId, agents });
        })
        .catch(() => {
          if (!active) return;
          setFreeAgents([]);
          setError('The free agents for this World could not load. Reload to try again.');
        });
    }
    void resolveWorldLineageIdsFromMetadata(worldId, (id) =>
      id === worldId ? metadata : getWorldMetadata(id)
    )
      .then((lineage) => {
        if (active && lineage[0] === worldId) {
          setWorldLineage(Object.freeze([...lineage]));
        }
      })
      .catch(() => {
        if (active) setWorldLineage([]);
      });
    return () => {
      active = false;
    };
  }, [worldId]);

  // === Selection state ===
  const requestedSeasonRef = useRef(
    Number(
      new URLSearchParams(window.location.search).get('season') ??
        localStorage.getItem(LOCAL_SEASON_KEY)
    )
  );
  const [currentYear, setCurrentYear] = useState<number>(() => {
    const availableYears = seasonEndYearsFromCaps(capProjections);

    const qp = new URLSearchParams(window.location.search).get('season');
    if (qp && Number.isFinite(parseInt(qp, 10))) {
      const year = parseInt(qp, 10);
      if (availableYears.includes(year)) return year;
    }

    const saved = localStorage.getItem(LOCAL_SEASON_KEY);
    if (saved && Number.isFinite(parseInt(saved, 10))) {
      const year = parseInt(saved, 10);
      if (availableYears.includes(year)) return year;
    }

    const defaultYear = getDefaultSeasonEndYear();
    return findClosestYear(defaultYear, availableYears);
  });

  const [selectedRulesYear, setSelectedRulesYear] =
    useState<number>(currentYear);
  useEffect(() => {
    const requested = requestedSeasonRef.current;
    if (
      worldId &&
      !seasonEndYearsFromCaps(capProjections).includes(requested) &&
      seasonEndYearsForWorld(
        capProjections,
        teamCapSheet,
        worldCurrentSeason
      ).includes(requested)
    ) {
      // Restore a deep link only after the saved software context establishes
      // that viewing year. This does not add a projected financial authority.
      requestedSeasonRef.current = 0;
      setCurrentYear(requested);
    }
  }, [worldId, teamCapSheet, worldCurrentSeason]);
  // Open each saved world on its own season, once per world and season (a
  // season advance changes it), instead of the calendar or a season saved in
  // this browser. Two choices win over it: an explicit ?season= link on the
  // page's first load (for the first world opened), and any season the
  // viewer picks before the world's season becomes viewable.
  const explicitSeasonAtLoadRef = useRef(
    Number.isFinite(
      parseInt(
        new URLSearchParams(window.location.search).get('season') ?? '',
        10
      )
    )
  );
  const worldSeasonOpeningRef = useRef<{
    key: string;
    yearAtOpen: number;
    settled: boolean;
  } | null>(null);
  useEffect(() => {
    if (!worldId || !worldCurrentSeason) return;
    const key = `${worldId}:${worldCurrentSeason}`;
    let opening = worldSeasonOpeningRef.current;
    if (opening?.key !== key) {
      opening = { key, yearAtOpen: currentYear, settled: false };
      worldSeasonOpeningRef.current = opening;
      if (explicitSeasonAtLoadRef.current) {
        explicitSeasonAtLoadRef.current = false;
        opening.settled = true;
        return;
      }
    }
    if (opening.settled) return;
    if (currentYear !== opening.yearAtOpen) {
      opening.settled = true;
      return;
    }
    const year = worldViewingSeasonEndYear(
      capProjections,
      teamCapSheet,
      worldCurrentSeason
    );
    if (year === null) return;
    opening.settled = true;
    if (year !== currentYear) setCurrentYear(year);
  }, [worldId, teamCapSheet, worldCurrentSeason, currentYear]);
  const [selectedPlayer, setSelectedPlayer] = useState<ArchitectPlayer | null>(
    null
  );
  const [activeTab, setActiveTab] = useState<ActiveTab>(
    // Full Cap Table is the home base / default landing surface. A URL ?room=
    // slug still wins (deep links, League handoff to ?room=roster are unaffected).
    () => readRoomFromUrl() ?? 'capfull'
  );

  // === Offseason state ===
  const [lastCapSheet, setLastCapSheet] = useState<CapSheet | null>(null);
  const [offseasonRun, setOffseasonRun] = useState<boolean>(false);
  const [offseasonSummary, setOffseasonSummary] =
    useState<DashboardOffseasonSummary | null>(null);

  // === Loading/error state ===
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [lastSaveError, setLastSaveError] = useState<string | null>(null);

  // === Internal hook calls ===
  const { players } = useArchitectPlayerData() as {
    players: ArchitectPlayer[];
  };

  const {
    activeWorldIdentityTokenRef,
    startWorldLoadRequest,
    isFreshWorldLoadRequest,
    resolveWorldLoadStaleDrop,
    invalidateActiveWorldAsyncWork,
    isCurrentActiveWorldIdentity,
    startWorldAsOfDateMutationRequest,
    isCurrentWorldAsOfDateMutationRequest,
  } = useWorldLoadTracker();

  const {
    applyWorldMetadata,
    applyWorldMetadataPatch,
    applyWorldRosterBundle,
    resetActiveWorldDerivedState,
    clearActiveWorldState,
    setActiveWorld,
    updateAsOfDate,
    advanceByOneDay,
    prepareCoordinatedWorldLoad,
    loadCoordinatedWorldBundle,
    applyCoordinatedWorldBundle,
    refreshWorldRosterIndex,
    reloadActiveWorldTeamData,
  } = useWorldLoader({
    worldId,
    worldAsOfDate,
    teamId,
    setWorldId,
    setBaselineCapSheet,
    setTeamCapSheet,
    setActiveWorldLabel,
    setWorldAsOfDate,
    setWorldCurrentSeason,
    setRightsLedgerWorldVersion,
    setWorldMetadataLoading,
    setIsUpdatingWorldAsOfDate,
    setWorldRosterIndex,
    setWorldPlayerOverrides,
    setWorldWaivers,
    setFreeAgents,
    setIsLoading,
    setError,
    deepClone,
    isCurrentActiveWorldIdentity,
    startWorldLoadRequest,
    isFreshWorldLoadRequest,
    resolveWorldLoadStaleDrop,
    startWorldAsOfDateMutationRequest,
    isCurrentWorldAsOfDateMutationRequest,
    invalidateActiveWorldAsyncWork,
  });

  // === Memoized derivations ===
  const worldAwarePlayers = useMemo<ArchitectPlayer[]>(() => {
    if (!worldId) return players;

    const merged = new Map<string, ArchitectPlayer>();
    players.forEach((player) => {
      const playerId = player.id || player.player_id || player.bio?.playerId;
      if (!playerId) return;
      merged.set(playerId, player);
    });

    Object.entries(worldPlayerOverrides).forEach(([playerId, override]) => {
      const basePlayer = merged.get(playerId) || null;
      merged.set(playerId, mergeWorldPlayerOverride(basePlayer, override));
    });

    return Array.from(merged.values());
  }, [players, worldId, worldPlayerOverrides]);

  const playersMap = useMemo<PlayersMap>(() => {
    const map: PlayersMap = {};
    worldAwarePlayers.forEach((p) => {
      if (p.name) {
        map[p.name] = p;
        map[normalizeLookupKey(p.name)] = p;
      }
      if (p.id) map[p.id] = p;
      if (p.player_id) map[p.player_id] = p;
      if (p.bio?.playerId) map[p.bio.playerId] = p;
    });
    return map;
  }, [worldAwarePlayers]);

  const capTableYears = useMemo<number[]>(
    () => Array.from({ length: 7 }, (_, i) => currentYear + i),
    [currentYear]
  );

  // === Effect 1: Persist currentYear to localStorage + URL query param ===
  useEffect(() => {
    localStorage.setItem(LOCAL_SEASON_KEY, String(currentYear));
    const url = new URL(window.location.href);
    url.searchParams.set('season', String(currentYear));
    window.history.replaceState({}, '', url);
  }, [currentYear]);

  // === Effect 2: Sync selectedRulesYear with currentYear ===
  useEffect(() => {
    setSelectedRulesYear(currentYear);
  }, [currentYear]);

  // === Effect 3: Restore persisted active world once per signed-in user ===
  const restoredActiveWorldUserIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!userId) {
      restoredActiveWorldUserIdRef.current = null;
      setHasRestoredActiveWorld(false);
      clearActiveWorldState();
      return;
    }

    if (restoredActiveWorldUserIdRef.current === userId) {
      return;
    }

    restoredActiveWorldUserIdRef.current = userId;
    setHasRestoredActiveWorld(false);
    clearActiveWorldState();

    let isCancelled = false;

    const restoreActiveWorld = async () => {
      const storedWorldId = readPersistedActiveWorldId(userId);

      if (!storedWorldId) {
        return;
      }

      const restoredWorldId = await resolveUsableActiveWorldId(
        storedWorldId,
        userId
      );

      if (!restoredWorldId) {
        writePersistedActiveWorldId(userId, null);
        if (!isCancelled) {
          clearActiveWorldState();
        }
        return;
      }

      if (!isCancelled) {
        setActiveWorld(restoredWorldId);
      }
    };

    void restoreActiveWorld()
      .catch(() => {
        writePersistedActiveWorldId(userId, null);
        if (!isCancelled) {
          clearActiveWorldState();
        }
      })
      .finally(() => {
        if (!isCancelled) {
          setHasRestoredActiveWorld(true);
        }
      });

    return () => {
      isCancelled = true;
    };
  }, [clearActiveWorldState, setActiveWorld, userId]);

  // === Effect 3b: With no saved World selected, open this browser's Sandbox ===
  // The Sandbox is the "no saved World" choice:
  // its scope is never persisted as an account World and grants nothing.
  const [sandboxOpenFailed, setSandboxOpenFailed] = useState(false);
  useEffect(() => {
    if (!userId || !hasRestoredActiveWorld) return;
    if (worldId) return;
    let isCancelled = false;
    void openBrowserSandbox()
      .then((store) => {
        if (isCancelled) return;
        setSandboxOpenFailed(false);
        setActiveWorld(store.scopeId);
      })
      .catch((err) => {
        if (isCancelled) return;
        const message = err instanceof Error ? err.message : String(err);
        setSandboxOpenFailed(true);
        setIsLoading(false);
        setError(`Sandbox could not open on this browser: ${message}`);
      });
    return () => {
      isCancelled = true;
    };
  }, [
    hasRestoredActiveWorld,
    setActiveWorld,
    userId,
    worldId,
  ]);

  // === Effect 4: Persist active world selection after restore ===
  useEffect(() => {
    if (!userId || !hasRestoredActiveWorld) {
      return;
    }
    // A Sandbox lives on this browser; the account's active World is "none".
    if (isSandboxScopeId(worldId)) {
      writePersistedActiveWorldId(userId, null);
      return;
    }
    writePersistedActiveWorldId(userId, worldId);
  }, [hasRestoredActiveWorld, userId, worldId]);

  // === Effect 5: Validate active world ownership/archival in the state layer ===
  useEffect(() => {
    if (
      !userId ||
      !worldId ||
      !hasRestoredActiveWorld ||
      isSandboxScopeId(worldId)
    ) {
      return;
    }

    let isCancelled = false;

    const validateActiveWorld = async () => {
      const validatedWorldId = await resolveUsableActiveWorldId(
        worldId,
        userId
      );
      if (!isCancelled && validatedWorldId !== worldId) {
        setActiveWorld(null);
      }
    };

    void validateActiveWorld();

    return () => {
      isCancelled = true;
    };
  }, [hasRestoredActiveWorld, setActiveWorld, userId, worldId]);

  // === Effect 6: Fetch team data on mount and when worldId changes ===
  useEffect(() => {
    let isCancelled = false;

    const fetchData = async () => {
      const requestWorldId = worldId;
      const worldLoadRequest = startWorldLoadRequest(requestWorldId);

      setIsLoading(true);
      setError('');
      setLastSavedAt(null);
      setLastSaveError(null);
      prepareCoordinatedWorldLoad(worldId);
      try {
        const coordinatedBundle = await loadCoordinatedWorldBundle(worldId);

        if (isCancelled || !isFreshWorldLoadRequest(worldLoadRequest)) {
          return;
        }

        applyCoordinatedWorldBundle(coordinatedBundle);

        if (!coordinatedBundle.teamSnapshot) {
          console.warn('No saved team found, using blank slate.');
        }
      } catch (err) {
        if (isCancelled || !isFreshWorldLoadRequest(worldLoadRequest)) {
          return;
        }

        console.error(err);
        const message =
          err instanceof Error ? err.message : String(err || 'Unknown error');
        setError(`Error loading team data: ${message}`);
      } finally {
        if (!isCancelled && isFreshWorldLoadRequest(worldLoadRequest)) {
          setWorldMetadataLoading(false);
          setIsLoading(false);
        }
      }
    };

    if (authLoading) {
      return () => {
        isCancelled = true;
      };
    }

    if (!userId) {
      setIsLoading(false);
      setError('Sign in to load Architect data.');
      return () => {
        isCancelled = true;
      };
    }

    if (!hasRestoredActiveWorld) {
      setIsLoading(true);
      return () => {
        isCancelled = true;
      };
    }

    // "No saved World" means this browser's Sandbox: wait while it opens,
    // and show its error if it failed. There is no unsaved local fallback.
    if (!worldId) {
      if (!sandboxOpenFailed) setIsLoading(true);
      return () => {
        isCancelled = true;
      };
    }

    fetchData();

    return () => {
      isCancelled = true;
    };
  }, [
    applyCoordinatedWorldBundle,
    authLoading,
    hasRestoredActiveWorld,
    isFreshWorldLoadRequest,
    loadCoordinatedWorldBundle,
    prepareCoordinatedWorldLoad,
    sandboxOpenFailed,
    startWorldLoadRequest,
    userId,
    worldId,
  ]);

  // === Effect 7: Derive free agents from the player pool ===
  // A Sandbox lists its own free-agent pool; reloading its rosters (after a
  // move) reloads the pool too.
  useEffect(() => {
    if (!worldId || !isSandboxScopeId(worldId) || !worldRosterIndex) return;
    let isCancelled = false;
    void Promise.resolve()
      .then(() => {
        const store = sandboxStoreForScope(worldId);
        return store ? loadSandboxFreeAgents(store) : [];
      })
      .then((pool) => {
        if (!isCancelled && worldRosterIndex) {
          setFreeAgents(availableFreeAgents(pool, worldRosterIndex, worldWaivers, worldAsOfDate));
        }
      })
      .catch((err) => {
        if (!isCancelled) {
          setFreeAgents([]);
          setError(
            `The Sandbox free agents could not load: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      });
    return () => {
      isCancelled = true;
    };
  }, [worldId, worldRosterIndex, worldWaivers, worldAsOfDate]);

  useEffect(() => {
    if (worldId && isSandboxScopeId(worldId)) return;
    if (worldId) {
      if (savedPool?.worldId !== worldId || !worldRosterIndex) return;
      if (savedPool.agents !== null) {
        setFreeAgents(availableFreeAgents(savedPool.agents, worldRosterIndex, worldWaivers, worldAsOfDate));
        return;
      }
    }
    if (!worldAwarePlayers || worldAwarePlayers.length === 0) return;
    setFreeAgents(
      computeFreeAgents(
        worldAwarePlayers,
        currentYear,
        worldId,
        worldRosterIndex
      )
    );
  }, [worldAwarePlayers, currentYear, worldId, worldRosterIndex, savedPool, worldWaivers, worldAsOfDate]);

  // === Higher-level action functions ===
  const startLoad = useCallback(() => {
    setIsLoading(true);
    setError('');
  }, []);

  const finishLoad = useCallback((errorMsg?: string) => {
    setIsLoading(false);
    if (errorMsg !== undefined) {
      setError(errorMsg);
    }
  }, []);

  const startSave = useCallback(() => {
    setIsSaving(true);
    setError('');
    setLastSaveError(null);
  }, []);

  const finishSave = useCallback((errorMsg?: string) => {
    setIsSaving(false);
    if (errorMsg !== undefined) {
      setError(errorMsg);
      setLastSaveError(errorMsg || 'Save failed');
      return;
    }

    setLastSavedAt(new Date().toISOString());
    setLastSaveError(null);
  }, []);

  const setErrorSafe = useCallback((msg: string) => {
    setError(msg);
  }, []);

  const clearError = useCallback(() => {
    setError('');
    setLastSaveError(null);
  }, []);

  const activeWorldOwner = useMemo<ArchitectActiveWorldOwner>(
    () => ({
      worldId,
      identityToken: activeWorldIdentityTokenRef.current,
      setActiveWorld,
      hasRestoredActiveWorld,
    }),
    [setActiveWorld, worldId, hasRestoredActiveWorld]
  );

  const worldTimeOwner = useMemo<ArchitectWorldTimeOwner>(
    () => ({
      worldId,
      asOfDate: worldAsOfDate,
      isUpdatingAsOfDate: isUpdatingWorldAsOfDate,
      updateAsOfDate,
      advanceByOneDay,
    }),
    [
      advanceByOneDay,
      isUpdatingWorldAsOfDate,
      updateAsOfDate,
      worldAsOfDate,
      worldId,
    ]
  );

  const worldModeBoundary = useMemo<ArchitectWorldModeBoundary>(() => {
    if (!worldId) {
      return { kind: 'sandbox', worldId: null, onReloadWorldData: null };
    }
    if (isSandboxScopeId(worldId)) {
      return {
        kind: 'sandbox',
        worldId,
        onReloadWorldData: reloadActiveWorldTeamData,
      };
    }
    return {
      kind: 'world',
      worldId,
      onReloadWorldData: reloadActiveWorldTeamData,
    };
  }, [reloadActiveWorldTeamData, worldId]);

  return {
    // Values (all state + derived)
    baselineCapSheet,
    teamCapSheet,
    currentYear,
    selectedRulesYear,
    activeTab,
    selectedPlayer,
    freeAgents,
    isLoading,
    isSaving,
    error,
    lastSavedAt,
    lastSaveError,
    lastCapSheet,
    offseasonRun,
    offseasonSummary,
    playersMap,
    capTableYears,
    players: worldAwarePlayers,
    worldId,
    worldLineage,
    activeWorldLabel,
    worldAsOfDate,
    worldCurrentSeason,
    rightsLedgerWorldVersion,
    worldMetadataLoading,
    activeWorldOwner,
    worldTimeOwner,
    worldModeBoundary,

    // Setters
    setBaselineCapSheet,
    setTeamCapSheet,
    setCurrentYear,
    setSelectedRulesYear,
    setActiveTab,
    setSelectedPlayer,
    setFreeAgents,
    setLastCapSheet,
    setOffseasonRun,
    setOffseasonSummary,

    // Higher-level state actions
    startLoad,
    finishLoad,
    startSave,
    finishSave,
    setErrorSafe,
    clearError,
    refreshWorldRosterIndex,
    reloadActiveWorldTeamData,
  };
}

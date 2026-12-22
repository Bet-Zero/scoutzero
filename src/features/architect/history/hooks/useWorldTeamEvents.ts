import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { sandboxStoreForScope } from '@/features/architect/workspace/workspaceRegistry';
import type { SandboxStore } from '@/features/architect/workspace/sandboxStore';
import {
  collection,
  getDocs,
  limit as limitTo,
  orderBy,
  query,
  startAfter,
  where,
  type DocumentData,
  type Query,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import { db } from '@/firebaseConfig';
import { requireAdmittedOverlappingEvent } from '@/features/architect/utils/draftReview/overlappingTerms';
import {
  ARCHITECT_WORLD_EVENTS_SUBCOLLECTION,
  ARCHITECT_WORLDS_COLLECTION,
} from '@/constants/collections';

const DEFAULT_LIMIT = 50;

type TeamField = 'teamCodes' | 'teamsAffected';
type OrderField = 'occurredAt' | 'timestamp';
type QueryContractId =
  | 'team-history-canonical-v1'
  | 'team-history-legacy-compat-v1';
export type WorldTeamEventsResolution =
  | 'authoritative'
  | 'legacy-compatible'
  | 'mixed-compatible'
  | 'empty';

type QueryContract = {
  id: QueryContractId;
  label: string;
  teamField: TeamField;
  orderField: OrderField;
};

export type WorldEventRecord = Record<string, unknown> & {
  id: string;
};

type FetchRequest = {
  worldId: string;
  teamCode: string;
  limit: number;
  paginationState?: WorldTeamEventsPaginationState | null;
};

type FetchResponse = {
  events: WorldEventRecord[];
  hasMore: boolean;
  paginationState: WorldTeamEventsPaginationState;
  resolution: WorldTeamEventsResolution;
};

type BufferedWorldEvent = {
  contractId: QueryContractId;
  event: WorldEventRecord;
  id: string;
};

type QueryContractState = {
  buffer: BufferedWorldEvent[];
  contract: QueryContract;
  cursor: QueryDocumentSnapshot<DocumentData> | null;
  hasMore: boolean;
  initialized: boolean;
};

export type WorldTeamEventsPaginationState = {
  contracts: Record<QueryContractId, QueryContractState>;
  seenContracts: QueryContractId[];
  sandboxScope?: { id: string; teamCode: string };
};

export type UseWorldTeamEventsArgs = {
  worldId: string | null | undefined;
  teamCode: string | null | undefined;
  limit?: number;
  enabled?: boolean;
  /**
   * Optional cache-buster: when this value changes, the initial fetch
   * re-runs. Used as a Stage 2B refresh seam so a successful committed
   * mutation can re-read the rail without inventing new event truth.
   */
  refreshKey?: number;
};

export type UseWorldTeamEventsResult = {
  events: WorldEventRecord[];
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  hasMore: boolean;
  resolution: WorldTeamEventsResolution | null;
  loadMore: (() => Promise<void>) | null;
  /**
   * Imperative refetch of the head of the timeline. Truth source is
   * unchanged — calls `fetchWorldTeamEvents` exactly as the initial
   * effect does. Without a workspace this is a no-op.
   */
  refetch: () => Promise<void>;
};

const AUTHORITATIVE_QUERY_CONTRACT: QueryContract = {
  id: 'team-history-canonical-v1',
  label: 'canonical Team History contract',
  teamField: 'teamCodes',
  orderField: 'occurredAt',
};

const LEGACY_COMPAT_QUERY_CONTRACT: QueryContract = {
  id: 'team-history-legacy-compat-v1',
  label: 'legacy Team History compatibility contract',
  teamField: 'teamsAffected',
  orderField: 'timestamp',
};

// Team History owns one authoritative query contract and one bounded legacy
// compatibility contract for older world-event documents.
const INITIAL_QUERY_CONTRACT_CHAIN = [
  AUTHORITATIVE_QUERY_CONTRACT,
  LEGACY_COMPAT_QUERY_CONTRACT,
] as const;

const QUERY_CONTRACT_PRIORITY: Record<QueryContractId, number> = {
  'team-history-canonical-v1': 0,
  'team-history-legacy-compat-v1': 1,
};

function normalizePageSize(limit: number): number {
  return Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : DEFAULT_LIMIT;
}

function buildInitialPaginationState(): WorldTeamEventsPaginationState {
  const contracts: Record<QueryContractId, QueryContractState> = {
    'team-history-canonical-v1': {
      buffer: [],
      contract: AUTHORITATIVE_QUERY_CONTRACT,
      cursor: null,
      hasMore: true,
      initialized: false,
    },
    'team-history-legacy-compat-v1': {
      buffer: [],
      contract: LEGACY_COMPAT_QUERY_CONTRACT,
      cursor: null,
      hasMore: true,
      initialized: false,
    },
  };

  return {
    contracts,
    seenContracts: [],
  };
}

function toQuery(
  worldId: string,
  teamCode: string,
  pageSize: number,
  contract: QueryContract,
  startAfterDoc: QueryDocumentSnapshot<DocumentData> | null
): Query<DocumentData> {
  const baseCollection = collection(
    db,
    ARCHITECT_WORLDS_COLLECTION,
    worldId,
    ARCHITECT_WORLD_EVENTS_SUBCOLLECTION
  );
  const constraints = [
    where(contract.teamField, 'array-contains', teamCode),
    orderBy(contract.orderField, 'desc'),
    limitTo(pageSize + 1),
  ] as const;

  if (!startAfterDoc) {
    return query(baseCollection, ...constraints);
  }

  return query(baseCollection, ...constraints, startAfter(startAfterDoc));
}

function getEventTimestamp(event: WorldEventRecord): number {
  const parsed = Date.parse(String(event?.occurredAt || event?.timestamp || ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

function compareBufferedEvents(
  a: BufferedWorldEvent,
  b: BufferedWorldEvent
): number {
  const timeDiff = getEventTimestamp(b.event) - getEventTimestamp(a.event);
  if (timeDiff !== 0) {
    return timeDiff;
  }

  const contractDiff =
    QUERY_CONTRACT_PRIORITY[a.contractId] - QUERY_CONTRACT_PRIORITY[b.contractId];
  if (contractDiff !== 0) {
    return contractDiff;
  }

  return a.id.localeCompare(b.id);
}

function mergeWorldEventPages(events: WorldEventRecord[]): WorldEventRecord[] {
  const seen = new Set<string>();
  const merged: Array<{ event: WorldEventRecord; firstSeenIndex: number }> = [];

  events.forEach((event, index) => {
    const id = String(event?.id || '').trim();
    if (!id || seen.has(id)) {
      return;
    }

    seen.add(id);
    merged.push({ event, firstSeenIndex: index });
  });

  return merged
    .sort((a, b) => {
      const timeDiff = getEventTimestamp(b.event) - getEventTimestamp(a.event);
      if (timeDiff !== 0) {
        return timeDiff;
      }

      return a.firstSeenIndex - b.firstSeenIndex;
    })
    .map(({ event }) => event);
}

function formatContractError(contract: QueryContract, error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  return new Error(`${contract.label} failed: ${message}`);
}

function mergeContractBuffer(
  existingBuffer: BufferedWorldEvent[],
  nextEntries: BufferedWorldEvent[]
): BufferedWorldEvent[] {
  const seen = new Set(existingBuffer.map((entry) => entry.id));
  const merged = [...existingBuffer];

  nextEntries.forEach((entry) => {
    if (seen.has(entry.id)) {
      return;
    }

    seen.add(entry.id);
    merged.push(entry);
  });

  return merged;
}

function countUniqueBufferedEvents(
  paginationState: WorldTeamEventsPaginationState
): number {
  const mergedEntries = Object.values(paginationState.contracts)
    .flatMap((contractState) => contractState.buffer)
    .sort(compareBufferedEvents);
  const seen = new Set<string>();

  mergedEntries.forEach((entry) => {
    seen.add(entry.id);
  });

  return seen.size;
}

function hasFetchableContracts(
  paginationState: WorldTeamEventsPaginationState
): boolean {
  return Object.values(paginationState.contracts).some(
    (contractState) => !contractState.initialized || contractState.hasMore
  );
}

function mergeSeenContracts(
  previous: QueryContractId[],
  next: Iterable<QueryContractId>
): QueryContractId[] {
  const seen = new Set<QueryContractId>(previous);

  for (const contractId of next) {
    seen.add(contractId);
  }

  return INITIAL_QUERY_CONTRACT_CHAIN.map((contract) => contract.id).filter(
    (contractId) => seen.has(contractId)
  );
}

function resolveResolution(
  seenContracts: QueryContractId[]
): WorldTeamEventsResolution {
  const hasCanonical = seenContracts.includes(AUTHORITATIVE_QUERY_CONTRACT.id);
  const hasLegacy = seenContracts.includes(LEGACY_COMPAT_QUERY_CONTRACT.id);

  if (hasCanonical && hasLegacy) {
    return 'mixed-compatible';
  }

  if (hasCanonical) {
    return 'authoritative';
  }

  if (hasLegacy) {
    return 'legacy-compatible';
  }

  return 'empty';
}

type ContractFetchResult = {
  cursor: QueryDocumentSnapshot<DocumentData> | null;
  entries: BufferedWorldEvent[];
  hasMore: boolean;
};

async function runQueryAttempt(
  worldId: string,
  teamCode: string,
  pageSize: number,
  contract: QueryContract,
  startAfterDoc: QueryDocumentSnapshot<DocumentData> | null
): Promise<ContractFetchResult> {
  const builtQuery = toQuery(
    worldId,
    teamCode,
    pageSize,
    contract,
    startAfterDoc
  );
  const snapshot = await getDocs(builtQuery);
  const pageDocs = snapshot.docs;
  const entries = pageDocs.map((docSnapshot) => ({
    contractId: contract.id,
    event: {
      id: docSnapshot.id,
      ...(docSnapshot.data() || {}),
    },
    id: docSnapshot.id,
  }));

  return {
    cursor: pageDocs.length > 0 ? pageDocs[pageDocs.length - 1] : startAfterDoc,
    entries,
    hasMore: snapshot.docs.length > pageSize,
  };
}

async function ensureBufferedRows({
  worldId,
  teamCode,
  pageSize,
  paginationState,
}: {
  worldId: string;
  teamCode: string;
  pageSize: number;
  paginationState: WorldTeamEventsPaginationState;
}): Promise<WorldTeamEventsPaginationState> {
  let nextState = paginationState;
  let availableUniqueRows = countUniqueBufferedEvents(nextState);

  while (availableUniqueRows < pageSize && hasFetchableContracts(nextState)) {
    let fetchedContract = false;

    for (const contract of INITIAL_QUERY_CONTRACT_CHAIN) {
      const contractState = nextState.contracts[contract.id];
      if (contractState.initialized && !contractState.hasMore) {
        continue;
      }

      const result = await runQueryAttempt(
        worldId,
        teamCode,
        pageSize,
        contract,
        contractState.cursor
      ).catch((error) => {
        throw formatContractError(contract, error);
      });

      fetchedContract = true;
      nextState = {
        ...nextState,
        contracts: {
          ...nextState.contracts,
          [contract.id]: {
            ...contractState,
            buffer: mergeContractBuffer(contractState.buffer, result.entries),
            cursor: result.cursor,
            hasMore: result.hasMore,
            initialized: true,
          },
        },
      };
    }

    if (!fetchedContract) {
      break;
    }

    availableUniqueRows = countUniqueBufferedEvents(nextState);
  }

  return nextState;
}

function materializeNextPage(
  paginationState: WorldTeamEventsPaginationState,
  pageSize: number
): {
  events: WorldEventRecord[];
  paginationState: WorldTeamEventsPaginationState;
} {
  const mergedEntries = Object.values(paginationState.contracts)
    .flatMap((contractState) => contractState.buffer)
    .sort(compareBufferedEvents);
  const consumedIds = new Set<string>();
  const seenIds = new Set<string>();
  const pageEvents: WorldEventRecord[] = [];
  const contributingContracts = new Set<QueryContractId>();

  for (const entry of mergedEntries) {
    if (pageEvents.length >= pageSize) {
      break;
    }

    if (seenIds.has(entry.id)) {
      continue;
    }

    seenIds.add(entry.id);
    consumedIds.add(entry.id);
    contributingContracts.add(entry.contractId);
    pageEvents.push(entry.event);
  }

  return {
    events: pageEvents,
    paginationState: {
      ...paginationState,
      contracts: Object.fromEntries(
        Object.entries(paginationState.contracts).map(([contractId, contractState]) => [
          contractId,
          {
            ...contractState,
            buffer: contractState.buffer.filter(
              (entry) => !consumedIds.has(entry.id)
            ),
          },
        ])
      ) as Record<QueryContractId, QueryContractState>,
      seenContracts: mergeSeenContracts(
        paginationState.seenContracts,
        contributingContracts
      ),
    },
  };
}

// Sandbox mutations save the same event documents in this browser. Snapshot
// the matching rows once and use the normal ordering, admission and paging.
async function bufferSandboxEvents(
  store: SandboxStore,
  teamCode: string
): Promise<WorldTeamEventsPaginationState> {
  const state = buildInitialPaginationState();
  state.sandboxScope = { id: store.scopeId, teamCode };
  const entries = await store.list(ARCHITECT_WORLD_EVENTS_SUBCOLLECTION);
  for (const bucket of Object.values(state.contracts)) {
    bucket.initialized = true;
    bucket.hasMore = false;
  }
  for (const { id, data } of entries) {
    if (data.worldId != null && data.worldId !== store.scopeId) continue;
    // Pick origin teams can be in teamsAffected without being one of
    // the financial counterparties in teamCodes. Match either, only once.
    const contract = INITIAL_QUERY_CONTRACT_CHAIN.find(({ teamField }) => {
      const teams = data[teamField];
      return Array.isArray(teams) && teams.includes(teamCode);
    });
    if (!contract) continue;
    state.contracts[contract.id].buffer.push({
      contractId: contract.id, id, event: { ...data, id },
    });
  }
  return state;
}

export async function fetchWorldTeamEvents({
  worldId,
  teamCode,
  limit,
  paginationState = null,
}: FetchRequest): Promise<FetchResponse> {
  const normalizedTeamCode = String(teamCode || '').trim();
  if (!worldId || !normalizedTeamCode) {
    throw new Error('worldId and teamCode are required to query world events');
  }

  const pageSize = normalizePageSize(limit);
  const sandbox = sandboxStoreForScope(worldId);
  // Another tab can commit or reset while this page is open.
  if (sandbox) await sandbox.refresh();
  const scope = paginationState?.sandboxScope;
  if (scope && (scope.id !== worldId || scope.teamCode !== normalizedTeamCode)) {
    throw new Error('The team or Sandbox changed. Reload its history.');
  }
  const nextState = sandbox
    ? paginationState?.sandboxScope
      ? paginationState
      : await bufferSandboxEvents(sandbox, normalizedTeamCode)
    : await ensureBufferedRows({
        worldId,
        teamCode: normalizedTeamCode,
        pageSize,
        paginationState: paginationState || buildInitialPaginationState(),
      });
  const page = materializeNextPage(nextState, pageSize);
  await Promise.all(page.events.map(requireAdmittedOverlappingEvent));

  return {
    events: page.events,
    hasMore:
      countUniqueBufferedEvents(page.paginationState) > 0 ||
      hasFetchableContracts(page.paginationState),
    paginationState: page.paginationState,
    resolution: resolveResolution(page.paginationState.seenContracts),
  };
}

export function useWorldTeamEvents({
  worldId,
  teamCode,
  limit = DEFAULT_LIMIT,
  enabled = true,
  refreshKey = 0,
}: UseWorldTeamEventsArgs): UseWorldTeamEventsResult {
  const [events, setEvents] = useState<WorldEventRecord[]>([]);
  const [loadingInitial, setLoadingInitial] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [paginationState, setPaginationState] =
    useState<WorldTeamEventsPaginationState | null>(null);
  const [resolution, setResolution] =
    useState<WorldTeamEventsResolution | null>(null);

  const canQuery = Boolean(enabled && worldId && teamCode);
  const requestScopeKey = canQuery
    ? `${worldId}:${teamCode}:${normalizePageSize(limit)}`
    : null;
  const lastRequestScopeKeyRef = useRef<string | null>(requestScopeKey);
  const requestGeneration = useRef(0);
  const matchesRequestedScope = lastRequestScopeKeyRef.current === requestScopeKey;

  useEffect(() => {
    let isActive = true;
    const generation = ++requestGeneration.current;
    const isCurrent = () => isActive && generation === requestGeneration.current;

    if (!canQuery || !worldId || !teamCode) {
      lastRequestScopeKeyRef.current = null;
      setEvents([]);
      setLoadingInitial(false);
      setLoadingMore(false);
      setError(null);
      setHasMore(false);
      setPaginationState(null);
      setResolution(null);
      return () => {
        isActive = false;
      };
    }

    const isRefreshOnly = lastRequestScopeKeyRef.current === requestScopeKey;
    lastRequestScopeKeyRef.current = requestScopeKey;

    if (!isRefreshOnly) {
      setEvents([]);
      setHasMore(false);
      setPaginationState(null);
      setResolution(null);
    }
    setLoadingInitial(true);
    setLoadingMore(false);
    setError(null);

    fetchWorldTeamEvents({
      worldId,
      teamCode,
      limit,
    })
      .then((result) => {
        if (!isCurrent()) {
          return;
        }
        setEvents(mergeWorldEventPages(result.events));
        setHasMore(result.hasMore);
        setPaginationState(result.paginationState);
        setResolution(result.resolution);
      })
      .catch((caught) => {
        if (!isCurrent()) {
          return;
        }
        if (!isRefreshOnly) {
          setEvents([]);
          setHasMore(false);
          setPaginationState(null);
          setResolution(null);
        }
        setError(caught instanceof Error ? caught.message : String(caught));
      })
      .finally(() => {
        if (!isCurrent()) {
          return;
        }
        setLoadingInitial(false);
      });

    return () => {
      isActive = false;
    };
  }, [canQuery, worldId, teamCode, limit, refreshKey, requestScopeKey]);

  const loadMore = useCallback(async () => {
    if (
      !canQuery ||
      !worldId ||
      !teamCode ||
      !paginationState ||
      loadingInitial ||
      loadingMore
    ) {
      return;
    }

    const generation = requestGeneration.current;
    setLoadingMore(true);
    setError(null);

    try {
      const result = await fetchWorldTeamEvents({
        worldId,
        teamCode,
        limit,
        paginationState,
      });

      if (generation !== requestGeneration.current) return;
      setEvents((previous) =>
        mergeWorldEventPages([...previous, ...result.events])
      );
      setHasMore(result.hasMore);
      setPaginationState(result.paginationState);
      setResolution(result.resolution);
    } catch (caught) {
      if (generation !== requestGeneration.current) return;
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      if (generation === requestGeneration.current) setLoadingMore(false);
    }
  }, [
    canQuery,
    worldId,
    teamCode,
    paginationState,
    loadingInitial,
    loadingMore,
    limit,
  ]);

  const loadMoreFn = useMemo(() => {
    if (!hasMore) {
      return null;
    }
    return loadMore;
  }, [hasMore, loadMore]);

  const refetch = useCallback(async () => {
    if (!canQuery || !worldId || !teamCode) {
      return;
    }
    const generation = ++requestGeneration.current;
    setLoadingInitial(true);
    setLoadingMore(false);
    setError(null);
    try {
      const result = await fetchWorldTeamEvents({
        worldId,
        teamCode,
        limit,
      });
      if (generation !== requestGeneration.current) return;
      setEvents(mergeWorldEventPages(result.events));
      setHasMore(result.hasMore);
      setPaginationState(result.paginationState);
      setResolution(result.resolution);
    } catch (caught) {
      if (generation !== requestGeneration.current) return;
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      if (generation === requestGeneration.current) setLoadingInitial(false);
    }
  }, [canQuery, worldId, teamCode, limit]);

  return {
    events: matchesRequestedScope ? events : [],
    loading: canQuery && (!matchesRequestedScope || loadingInitial || loadingMore),
    loadingMore: matchesRequestedScope && loadingMore,
    error: matchesRequestedScope ? error : null,
    hasMore: matchesRequestedScope && hasMore,
    resolution: matchesRequestedScope ? resolution : null,
    loadMore: matchesRequestedScope ? loadMoreFn : null,
    refetch,
  };
}

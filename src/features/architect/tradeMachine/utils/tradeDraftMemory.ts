/**
 * Keeps an unfinished trade while the user visits another team, the League
 * page or a room, so coming back to the team's Trade Machine shows the same
 * draft. Drafts live in memory for this browser tab only.
 *
 * A kept draft holds the teams as they were loaded. Before it is restored,
 * every team in it is read again: if any of them changed (a move was applied
 * anywhere), the draft is not restored and the user is told why, so a draft
 * never shows out-of-date rosters or salaries.
 */
import { loadWorldTeamData } from '@/features/architect/utils/worldTeamData';
import { getActiveSandbox } from '@/features/architect/workspace/workspaceRegistry';
import { isSandboxScopeId } from '@/features/architect/workspace/sandboxStore';

type Slot = {
  team?: { id?: unknown; teamCode?: unknown; code?: unknown } | null;
  sends?: readonly unknown[] | null;
  entitlementsOut?: readonly unknown[] | null;
  cashSent?: number | null;
};

type KeptDraft<S> = {
  slots: S[];
  /** Fingerprint of each team's stored data when it entered the draft. */
  fingerprints: Map<string, Promise<string | null>>;
};

const kept = new Map<string, KeptDraft<unknown>>();

export const TRADE_DRAFT_CHANGED_NOTICE =
  'Your unfinished trade was cleared because a team in it changed since you left. Build it again with the current rosters.';

export type TradeDraftScope = {
  worldId: string | null;
  primaryTeam: string | null | undefined;
  yearKey: number | string;
  asOfDate: string | null;
};

/**
 * One key per Sandbox reset (or saved World), team, season and world date.
 * Null when there is nothing to key on.
 */
export function tradeDraftKey(scope: TradeDraftScope): string | null {
  const prefix = teamPrefix(scope.worldId, scope.primaryTeam);
  if (!prefix) return null;
  return `${prefix}${scope.yearKey}|${scope.asOfDate ?? ''}`;
}

/** The Sandbox reset (or saved World) and team part of a draft key. */
function teamPrefix(
  worldId: string | null,
  team: string | null | undefined
): string | null {
  if (!worldId || !team) return null;
  let generation = '';
  if (isSandboxScopeId(worldId)) {
    const store = getActiveSandbox();
    if (!store || store.scopeId !== worldId) return null;
    generation = `#${store.version.sourceVersion}/${store.version.generation}`;
  }
  return `${worldId}${generation}|${String(team).toLowerCase()}|`;
}

/**
 * Whether this team may have a kept draft in this Sandbox or World. It does
 * not need the Sandbox to be open yet; restoring checks the exact key.
 */
export function hasKeptTradeDraftForTeam(
  worldId: string | null,
  team: string | null | undefined
): boolean {
  if (!worldId || !team) return false;
  const teamPart = `|${String(team).toLowerCase()}|`;
  return [...kept.keys()].some(
    (key) =>
      (key.startsWith(`${worldId}|`) || key.startsWith(`${worldId}#`)) &&
      key.includes(teamPart)
  );
}

export function hasStagedTradeAssets(slots: readonly Slot[]): boolean {
  return slots.some(
    (slot) =>
      (slot.sends?.length ?? 0) > 0 ||
      (slot.entitlementsOut?.length ?? 0) > 0 ||
      Number(slot.cashSent ?? 0) > 0
  );
}

function slotTeamCode(slot: Slot): string | null {
  const team = slot.team;
  if (!team) return null;
  const code = team.teamCode ?? team.code ?? team.id;
  return typeof code === 'string' || typeof code === 'number'
    ? String(code)
    : null;
}

/** A short stable hash of a team's stored data. */
export function fingerprintTeamData(data: unknown): string | null {
  if (data == null) return null;
  const text = stableStringify(data);
  // FNV-1a, 32-bit, plus the length: enough to notice any change.
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${(hash >>> 0).toString(16)}:${text.length}`;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'undefined';
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .filter((key) => record[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(',')}}`;
}

type Loader = (worldId: string, teamCode: string) => Promise<unknown>;

const defaultLoader: Loader = (worldId, teamCode) =>
  loadWorldTeamData(worldId, teamCode);

function readFingerprint(
  loader: Loader,
  worldId: string,
  teamCode: string
): Promise<string | null> {
  return loader(worldId, teamCode)
    .then(fingerprintTeamData)
    .catch(() => null);
}

/**
 * Keeps the draft, or forgets it once nothing is staged. A team's fingerprint
 * is read once, when it first enters the draft.
 */
export function keepTradeDraft<S extends Slot>(
  key: string | null,
  worldId: string | null,
  slots: S[],
  loader: Loader = defaultLoader
): void {
  if (!key || !worldId) return;
  if (!hasStagedTradeAssets(slots)) {
    kept.delete(key);
    return;
  }
  const previous = kept.get(key);
  const fingerprints = new Map<string, Promise<string | null>>();
  for (const slot of slots) {
    const code = slotTeamCode(slot);
    if (!code || fingerprints.has(code)) continue;
    fingerprints.set(
      code,
      previous?.fingerprints.get(code) ?? readFingerprint(loader, worldId, code)
    );
  }
  kept.set(key, { slots, fingerprints });
}

export function forgetTradeDraft(key: string | null): void {
  if (key) kept.delete(key);
}

export function hasKeptTradeDraft(key: string | null): boolean {
  return key !== null && kept.has(key);
}

export type RestoredTradeDraft<S> =
  | { status: 'none' }
  | { status: 'restored'; slots: S[] }
  | { status: 'changed'; notice: string };

/**
 * Takes the kept draft out of memory and restores it only if every team in it
 * still has the same stored data.
 */
export async function takeKeptTradeDraft<S>(
  key: string | null,
  worldId: string | null,
  loader: Loader = defaultLoader
): Promise<RestoredTradeDraft<S>> {
  if (!key || !worldId) return { status: 'none' };
  const draft = kept.get(key) as KeptDraft<S> | undefined;
  if (!draft) return { status: 'none' };
  kept.delete(key);
  const checks = await Promise.all(
    [...draft.fingerprints.entries()].map(async ([code, before]) => {
      const [then, now] = await Promise.all([
        before,
        readFingerprint(loader, worldId, code),
      ]);
      return then !== null && then === now;
    })
  );
  return checks.every(Boolean)
    ? { status: 'restored', slots: draft.slots }
    : { status: 'changed', notice: TRADE_DRAFT_CHANGED_NOTICE };
}

/** Test helper. */
export function clearKeptTradeDrafts(): void {
  kept.clear();
}

/**
 * After a new deploy, an open tab still asks for the old build's code chunks.
 * Those files are gone, so the import fails (often as a MIME-type error) and
 * the room that needed it goes blank. Reloading picks up the new build.
 *
 * The reload happens at most once per RELOAD_COOLDOWN_MS so a chunk that is
 * genuinely broken can't trap the page in a reload loop.
 */

const LAST_RELOAD_KEY = 'scoutzero:staleChunkReloadAt';
export const RELOAD_COOLDOWN_MS = 30_000;

const STALE_CHUNK_PATTERNS = [
  /Failed to fetch dynamically imported module/i, // Chrome, Edge
  /error loading dynamically imported module/i, // Firefox
  /Importing a module script failed/i, // Safari
  /Unable to preload CSS/i, // Vite's CSS preload
  /not a valid JavaScript MIME type/i,
  /Expected a JavaScript(-or-Wasm)? module script/i,
];

export function isStaleChunkError(error: unknown): boolean {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : '';
  return STALE_CHUNK_PATTERNS.some((pattern) => pattern.test(message));
}

type ReloadDeps = {
  storage: Pick<Storage, 'getItem' | 'setItem'> | null;
  reload: () => void;
  now: () => number;
};

function defaultDeps(): ReloadDeps {
  let storage: ReloadDeps['storage'] = null;
  try {
    storage = window.sessionStorage;
  } catch {
    storage = null;
  }
  return {
    storage,
    reload: () => window.location.reload(),
    now: () => Date.now(),
  };
}

/** Reloads the page unless it already reloaded for this within the cooldown. */
export function reloadForStaleChunk(deps: ReloadDeps = defaultDeps()): boolean {
  const { storage, reload, now } = deps;
  // Without storage there is no loop guard, so don't reload.
  if (!storage) return false;
  const current = now();
  try {
    const stored = storage.getItem(LAST_RELOAD_KEY);
    const last = stored === null ? Number.NaN : Number(stored);
    if (Number.isFinite(last) && current - last < RELOAD_COOLDOWN_MS) {
      return false;
    }
    storage.setItem(LAST_RELOAD_KEY, String(current));
  } catch {
    return false;
  }
  reload();
  return true;
}

/** Listens for failed chunk loads anywhere in the app. Returns an uninstall. */
export function installStaleChunkRecovery(
  target: Window = window,
  deps?: ReloadDeps
): () => void {
  const onPreloadError = (event: Event) => {
    if (reloadForStaleChunk(deps)) event.preventDefault();
  };
  const onUnhandledRejection = (event: PromiseRejectionEvent) => {
    if (isStaleChunkError(event.reason)) reloadForStaleChunk(deps);
  };
  target.addEventListener('vite:preloadError', onPreloadError);
  target.addEventListener('unhandledrejection', onUnhandledRejection);
  return () => {
    target.removeEventListener('vite:preloadError', onPreloadError);
    target.removeEventListener('unhandledrejection', onUnhandledRejection);
  };
}

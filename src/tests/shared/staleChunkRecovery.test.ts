import { describe, it, expect, vi } from 'vitest';
import {
  installStaleChunkRecovery,
  isStaleChunkError,
  reloadForStaleChunk,
  RELOAD_COOLDOWN_MS,
} from '@/shared/utils/staleChunkRecovery';

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  };
}

describe('stale chunk recovery', () => {
  it('recognizes failed chunk loads in each browser', () => {
    for (const message of [
      'Failed to fetch dynamically imported module: https://x/assets/a.js',
      'error loading dynamically imported module',
      'Importing a module script failed.',
      "Failed to load module script: Expected a JavaScript module script but the server responded with a MIME type of \"text/html\".",
      'Unable to preload CSS for /assets/a.css',
    ]) {
      expect(isStaleChunkError(new TypeError(message))).toBe(true);
    }
    expect(isStaleChunkError(new Error('Team not found'))).toBe(false);
    expect(isStaleChunkError(undefined)).toBe(false);
  });

  it('reloads once, then not again within the cooldown', () => {
    const storage = memoryStorage();
    const reload = vi.fn();
    let now = 1_000_000;
    const deps = { storage, reload, now: () => now };

    expect(reloadForStaleChunk(deps)).toBe(true);
    expect(reloadForStaleChunk(deps)).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);

    now += RELOAD_COOLDOWN_MS;
    expect(reloadForStaleChunk(deps)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('does not reload without storage, since it could not stop a loop', () => {
    const reload = vi.fn();
    expect(reloadForStaleChunk({ storage: null, reload, now: () => 1 })).toBe(
      false
    );
    expect(reload).not.toHaveBeenCalled();
  });

  it('reloads on a failed preload and on an unhandled chunk rejection', () => {
    const target = new EventTarget() as unknown as Window;
    const reload = vi.fn();
    let now = 0;
    const deps = { storage: memoryStorage(), reload, now: () => now };
    const uninstall = installStaleChunkRecovery(target, deps);

    const preload = new Event('vite:preloadError', { cancelable: true });
    target.dispatchEvent(preload);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(preload.defaultPrevented).toBe(true);

    now += RELOAD_COOLDOWN_MS;
    const other = new Event('unhandledrejection') as Event & { reason?: unknown };
    other.reason = new Error('network down');
    target.dispatchEvent(other);
    expect(reload).toHaveBeenCalledTimes(1);

    const stale = new Event('unhandledrejection') as Event & { reason?: unknown };
    stale.reason = new TypeError('Importing a module script failed.');
    target.dispatchEvent(stale);
    expect(reload).toHaveBeenCalledTimes(2);

    uninstall();
    now += RELOAD_COOLDOWN_MS;
    target.dispatchEvent(new Event('vite:preloadError', { cancelable: true }));
    expect(reload).toHaveBeenCalledTimes(2);
  });
});

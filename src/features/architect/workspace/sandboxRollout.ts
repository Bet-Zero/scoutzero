/**
 * Rollout switch for the unified Sandbox (PLAN_FINAL §7). Off by default, so
 * the normal site keeps its existing Sandbox until the new one is complete.
 *
 * On when the build sets VITE_SANDBOX_WORKSPACE=true, or when this browser
 * opts in with localStorage `scoutzero.sandboxWorkspace` = `on` (for hands-on
 * review on a deployed build). The opt-in changes only this browser.
 */
export const SANDBOX_WORKSPACE_STORAGE_KEY = 'scoutzero.sandboxWorkspace';

export function isSandboxWorkspaceEnabled(): boolean {
  if (import.meta.env.VITE_SANDBOX_WORKSPACE === 'true') return true;
  try {
    return globalThis.localStorage?.getItem(SANDBOX_WORKSPACE_STORAGE_KEY) === 'on';
  } catch {
    return false;
  }
}

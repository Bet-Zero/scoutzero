/**
 * Rollout switch for the unified Sandbox (PLAN_FINAL §7). On by default: every
 * visitor gets the Sandbox saved on this browser, with the same rules and
 * money as a saved World.
 *
 * Temporary escape hatch until the old Sandbox is removed: a build with
 * VITE_SANDBOX_WORKSPACE=false, or a browser with localStorage
 * `scoutzero.sandboxWorkspace` = `off`, keeps the old one.
 */
export const SANDBOX_WORKSPACE_STORAGE_KEY = 'scoutzero.sandboxWorkspace';

export function isSandboxWorkspaceEnabled(): boolean {
  if (import.meta.env.VITE_SANDBOX_WORKSPACE === 'false') return false;
  try {
    return globalThis.localStorage?.getItem(SANDBOX_WORKSPACE_STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

/**
 * Turns the shared starting-world plan into Sandbox's read-only baseline:
 * the same documents a saved world receives at creation, keyed by
 * workspace-relative path.
 */
import type { planFreshWorld } from '../../../../functions/src/architect/startingWorldDocuments';
import { WORKSPACE_ROOT, type WorkspaceData } from './workspaceStore';

type FreshWorldPlan = ReturnType<typeof planFreshWorld>;

export function baselineFromStartingPlan(
  plan: FreshWorldPlan
): Record<string, WorkspaceData> {
  const documents: Record<string, WorkspaceData> = {
    [WORKSPACE_ROOT]: plan.metadata,
  };
  for (const write of [...plan.staged, ...plan.atomic]) {
    documents[write.path.join('/')] = write.data;
  }
  return documents;
}

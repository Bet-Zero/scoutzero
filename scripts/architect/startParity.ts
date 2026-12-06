/**
 * Parity: a World built from the private packages and one built from the
 * public Sandbox start hold the same basketball state (digests and removed
 * source fields aside), and the public one carries no source trace. Used by
 * buildPublicSandboxStart.cli.ts and the snapshot publisher.
 */
import { canonicalStringify } from '../../src/features/architect/utils/contractSource/deterministicDigest';
import { planFreshWorld } from '../../functions/src/architect/startingWorldDocuments';
import {
  SOURCE_TRACE,
  neutralReleaseId,
  neutralString,
  type buildPublicSandboxStart,
} from './publicSandboxStart';

const NOW = () => '2026-11-29T00:00:00.000Z';

/** Comparable basketball state: digests and source-only fields removed. */
function comparable(value: unknown, releaseIds: { from: string; to: string }): unknown {
  if (typeof value === 'string')
    return neutralString(value.replace(/salaryswish:/g, 'sz:'), releaseIds, null)
      .replace(/sha256:[0-9a-f]{64}/g, 'sha256:*')
      .replace(/fnv1a64:[0-9a-f]{16}/g, 'fnv1a64:*');
  if (Array.isArray(value)) return value.map((entry) => comparable(entry, releaseIds));
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (['original', 'representation', 'playerPageUrl', 'teamPageUrl', 'scrapedAt'].includes(key))
      continue;
    if (/digest|sha256/i.test(key)) continue;
    if (key === 'source' && entry && typeof entry === 'object' && 'provider' in entry) continue;
    out[key] = comparable(entry, releaseIds);
  }
  return out;
}

/** Throws with the first difference when the two Worlds differ. Returns the document count. */
export function assertStartParity(result: Awaited<ReturnType<typeof buildPublicSandboxStart>>): number {
  const { start, privateInputs } = result;
  const releaseIds = {
    from: privateInputs.release.releaseId,
    to: neutralReleaseId(privateInputs.release.releaseId),
  };
  const plan = (inputs: {
    release: typeof start.contracts;
    teams: Record<string, Record<string, unknown>>;
    draft: { baseline: Record<string, unknown>; metadata: Record<string, unknown> };
  }) =>
    planFreshWorld({
      worldId: 'parity-world',
      worldName: 'Parity',
      description: '',
      userId: 'parity-user',
      season: start.seasonId,
      release: inputs.release,
      simulation: { asOf: start.effectiveAt, seasonId: start.seasonId, teams: inputs.teams },
      fixture: null,
      simulationDraft: inputs.draft as never,
      financialSha256: undefined,
      serverTimestamp: NOW,
    });
  const privatePlan = plan({
    release: privateInputs.release,
    teams: privateInputs.teams,
    draft: privateInputs.draft as never,
  });
  const cleanPlan = plan({
    release: start.contracts,
    teams: start.financial.teams,
    draft: { baseline: start.draft, metadata: start.draftMetadata },
  });
  const a = canonicalStringify(comparable(privatePlan, releaseIds));
  const b = canonicalStringify(comparable(cleanPlan, releaseIds));
  if (a !== b) {
    let i = 0;
    while (i < a.length && a[i] === b[i]) i += 1;
    throw new Error(
      `Parity failed near: private ${a.slice(Math.max(0, i - 200), i + 200)} | clean ${b.slice(Math.max(0, i - 200), i + 200)}`
    );
  }
  if (SOURCE_TRACE.test(JSON.stringify(cleanPlan)))
    throw new Error('The clean starting World still carries a source trace.');
  return cleanPlan.staged.length + cleanPlan.atomic.length;
}

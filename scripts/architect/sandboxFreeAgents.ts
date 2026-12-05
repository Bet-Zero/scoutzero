/**
 * Adds the free-agent pool to the public Sandbox start: players who were
 * under contract on June 5, 2026, are on no team's roster in the Nov 14
 * starting data, and were confirmed unsigned (data/sandbox-free-agents-*.json).
 *
 * Each free agent carries plain bio facts from the accepted June 5 release and
 * the properly cased name from the free-agent list. Years of service comes from
 * the list, which records the league's own count (its regular seasons played,
 * cross-checked against the league's experience field), never the June 5
 * value: that one is cut off for 10+ year players and does not include
 * 2025-26. A player the list leaves at null stays null.
 */
import { createHash } from 'node:crypto';
import { canonicalStringify } from '../../src/features/architect/utils/contractSource/deterministicDigest';
import { verifyContractSourceRelease } from '../../src/features/architect/utils/contractSource/contractSourceRelease';
import { assertNoSourceTraces } from './publicSandboxStart';

export type SandboxFreeAgent = {
  id: string;
  playerId: string;
  name: string;
  displayName: string;
  lastTeam: string | null;
  bio: {
    position: string | null;
    height: string | null;
    weight: string | null;
    birthdate: string | null;
    draftYear: string | null;
    draftRound: number | null;
    draftPick: number | null;
    draftedBy: string | null;
    /** The league's own count from the free-agent list, or null when unresolved. */
    yearsOfService: number | null;
  };
};

type JsonObject = Record<string, unknown>;
const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;
const int = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) ? value : null;

/** The free agents, from the verified June 5 release's player records. */
export async function buildSandboxFreeAgents(args: {
  june5Release: unknown;
  players: readonly {
    playerId: string;
    displayName: string;
    yearsOfService?: number | null;
  }[];
  rosteredPlayerIds: ReadonlySet<string>;
}): Promise<SandboxFreeAgent[]> {
  const release = (await verifyContractSourceRelease(
    args.june5Release
  )) as unknown as { observations: { playerId: string; artifactContent: string }[] };
  const byPlayer = new Map(
    release.observations.map((observation) => [
      observation.playerId,
      JSON.parse(observation.artifactContent) as JsonObject,
    ])
  );
  const names = new Map(
    args.players.map((player) => [player.playerId, player.displayName])
  );
  const service = new Map(
    args.players.map((player) => [player.playerId, int(player.yearsOfService)])
  );
  const agents = [...names.keys()].sort().map((playerId) => {
    if (args.rosteredPlayerIds.has(playerId))
      throw new Error(`${playerId} is on a roster in the starting data.`);
    const record = byPlayer.get(playerId);
    if (!record) throw new Error(`${playerId} has no June 5 player record.`);
    const bio = (record.bio ?? {}) as JsonObject;
    const name = text(names.get(playerId)) ?? text(record.displayName) ?? playerId;
    return {
      id: playerId,
      playerId,
      name,
      displayName: name,
      lastTeam: text(record.teamCode),
      bio: {
        position: text(bio.position),
        height: text(bio.height),
        weight: text(bio.weight),
        birthdate: text(bio.birthdate),
        draftYear: text(bio.draftYear),
        draftRound: int(bio.draftRound),
        draftPick: int(bio.draftPick),
        draftedBy: text(bio.draftedBy),
        yearsOfService: service.get(playerId) ?? null,
      },
    } satisfies SandboxFreeAgent;
  });
  assertNoSourceTraces(agents, 'Sandbox free agents');
  return agents;
}

/** The next start version: the same start plus its free-agent pool. */
export function withFreeAgents(
  start: JsonObject,
  freeAgents: readonly SandboxFreeAgent[],
  startId: string
): { start: JsonObject; text: string; sha256: string } {
  const next = { ...start, startId, freeAgents };
  assertNoSourceTraces(next, 'Sandbox start');
  const serialized = canonicalStringify(next);
  return {
    start: next,
    text: serialized,
    sha256: `sha256:${createHash('sha256').update(serialized).digest('hex')}`,
  };
}

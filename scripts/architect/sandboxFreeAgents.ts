/**
 * Adds the free-agent pool to the public Sandbox start: players who were
 * under contract on June 5, 2026, are on no team's roster in the Nov 14
 * starting data, and were confirmed unsigned (data/sandbox-free-agents-*.json).
 *
 * Each free agent carries plain bio facts from the accepted June 5 release and
 * the properly cased name from the free-agent list. Years of service comes from
 * the years-of-service file (buildNbaYearsOfService.cli.ts), the same source
 * and rule as every rostered player; never the June 5 value, which is cut off
 * for 10+ year players and does not include 2025-26. A player the file leaves
 * at null stays null.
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
    /** From the years-of-service file, or null when unresolved. */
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
  /**
   * lastTeam, when given, is the team he left (a refresh, or the previous
   * pool). profile (bio, teamCode) is used when the June 5 release has no
   * record for him: a player signed after June 5 and waived since.
   */
  players: readonly {
    playerId: string;
    displayName: string;
    lastTeam?: string | null;
    profile?: Record<string, unknown> | null;
    /** Verified years of service carried with him, for a player the file lacks. */
    yearsOfService?: number | null;
  }[];
  /** playerId → years of service from the years-of-service file. */
  yearsOfService: ReadonlyMap<string, number | null>;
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
  const profiles = new Map(
    args.players.filter((player) => player.profile).map((player) => [player.playerId, player.profile as JsonObject] as const)
  );
  const carriedYears = new Map(
    args.players.filter((player) => player.yearsOfService !== undefined).map((player) => [player.playerId, player.yearsOfService] as const)
  );
  const lastTeams = new Map(
    args.players.filter((player) => player.lastTeam !== undefined).map((player) => [player.playerId, player.lastTeam ?? null] as const)
  );
  const names = new Map(
    args.players.map((player) => [player.playerId, player.displayName])
  );
  const agents = [...names.keys()].sort().map((playerId) => {
    if (args.rosteredPlayerIds.has(playerId))
      throw new Error(`${playerId} is on a roster in the starting data.`);
    const record = byPlayer.get(playerId) ?? profiles.get(playerId);
    if (!record) throw new Error(`${playerId} has no June 5 record or profile.`);
    const bio = (record.bio ?? {}) as JsonObject;
    const name = text(names.get(playerId)) ?? text(record.displayName) ?? playerId;
    return {
      id: playerId,
      playerId,
      name,
      displayName: name,
      lastTeam: lastTeams.has(playerId) ? lastTeams.get(playerId) ?? null : text(record.teamCode),
      bio: {
        position: text(bio.position),
        height: text(bio.height),
        weight: text(bio.weight),
        birthdate: text(bio.birthdate),
        draftYear: text(bio.draftYear),
        draftRound: int(bio.draftRound),
        draftPick: int(bio.draftPick),
        draftedBy: text(bio.draftedBy),
        yearsOfService: args.yearsOfService.has(playerId)
          ? int(args.yearsOfService.get(playerId))
          : int(carriedYears.get(playerId)),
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

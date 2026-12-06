/**
 * Gives every rostered contract its extension evidence: the World package's
 * contract release is rebuilt with the NBA's records for each player and the
 * league's season figures retained beside the contract pages
 * (src/features/architect/utils/contractSource/extensionEvidence.ts).
 *
 * The rebuilt release keeps its ID, contract pages and records; it gets the
 * next version, which names the one it replaces. Building again from the
 * same data gives the same release, so an unchanged release is kept as is.
 */
import { createHash } from 'node:crypto';
import {
  buildContractSourceRelease,
  contractSourceReleaseDigestMaterial,
} from '../../src/features/architect/utils/contractSource/contractSourceReleaseBuilder';
import { verifyContractSourceRelease } from '../../src/features/architect/utils/contractSource/contractSourceRelease';
import {
  canonicalStringify,
  sha256Digest,
} from '../../src/features/architect/utils/contractSource/deterministicDigest';
import type {
  ContractSourceRelease,
  ContractSupplementObservation,
} from '../../src/schemas/contractSourceRelease';
import type {
  LeagueSeasonFacts,
  PlayerHistoryFacts,
} from '../../src/features/architect/utils/contractSource/extensionEvidence';

type JsonObject = Record<string, unknown>;

export type NbaContractHistoryFile = {
  throughDate: string;
  checkedAt: string;
  players: (Omit<PlayerHistoryFacts, 'yearsOfService'> & { contracts?: unknown })[];
};

export const LEAGUE_SEASON_PATH = 'scripts/architect/data/league-season-2026-27.json';
const HISTORY_SOURCE_URL = 'https://stats.nba.com/stats/ (player movement, awards, career stats)';
const EXTENSION_LIMITATION =
  'Extension evidence comes from the NBA records retained with each contract. Signing times are not published, so each signing date is taken at noon Eastern; the Estimated Average Player Salary is not published, so it is left unknown.';

const sha = (text: string) => `sha256:${createHash('sha256').update(text).digest('hex')}`;
const noonEastern = (date: string) => `${date}T12:00:00-05:00`;

function observation(
  fields: Omit<ContractSupplementObservation, 'artifactSha256' | 'artifactContent'>,
  facts: unknown
): ContractSupplementObservation {
  const artifactContent = canonicalStringify(facts as never);
  return { ...fields, artifactSha256: sha(artifactContent), artifactContent };
}

export function extensionSupplements(args: {
  release: ContractSourceRelease;
  history: NbaContractHistoryFile;
  yearsOfService: ReadonlyMap<string, number | null>;
  league: LeagueSeasonFacts;
}): NonNullable<ContractSourceRelease['supplements']> {
  const rostered = new Set(args.release.records.map((record) => record.playerId));
  const histories = args.history.players.filter((player) => rostered.has(player.playerId));
  const missing = [...rostered].filter(
    (playerId) => !histories.some((player) => player.playerId === playerId)
  );
  if (missing.length)
    throw new Error(`No NBA history for rostered players: ${missing.slice(0, 5).join(', ')}`);
  return {
    league: observation(
      {
        observationId: `league-season:${args.league.signingSalaryCapYear}`,
        kind: 'league-season',
        artifactPath: LEAGUE_SEASON_PATH,
        sourceProvider: args.league.document.provider,
        sourceUrl: args.league.document.url,
        observedAt: args.league.document.retrievedAt,
        factsThrough: args.history.throughDate,
        playerId: null,
      },
      args.league
    ),
    playerHistories: histories.map((player) => {
      const facts: PlayerHistoryFacts = {
        playerId: player.playerId,
        yearsOfService: args.yearsOfService.get(player.playerId) ?? null,
        transactions: player.transactions,
        awards: player.awards,
        teamSeasons: player.teamSeasons,
      };
      return observation(
        {
          observationId: `nba-history:${player.playerId}`,
          kind: 'player-history',
          artifactPath: `scripts/architect/data/nba-contract-history-${args.history.throughDate}.json#${player.playerId}`,
          sourceProvider: 'nba-stats',
          sourceUrl: HISTORY_SOURCE_URL,
          observedAt: noonEastern(args.history.checkedAt),
          factsThrough: args.history.throughDate,
          playerId: player.playerId,
        },
        facts
      );
    }),
  };
}

async function build(
  base: ContractSourceRelease,
  supplements: NonNullable<ContractSourceRelease['supplements']>,
  version: { releaseVersion: number; supersedes: ContractSourceRelease['supersedes'] }
): Promise<ContractSourceRelease> {
  const limitations = base.source.limitations.includes(EXTENSION_LIMITATION)
    ? [...base.source.limitations]
    : [...base.source.limitations, EXTENSION_LIMITATION];
  const input = {
    releaseId: base.releaseId,
    ...version,
    effectiveAt: base.effectiveAt,
    salaryCapYear: base.salaryCapYear,
    observations: base.observations,
    supplements,
    sourceDescription: { retainedCorpus: base.source.retainedCorpus, limitations },
  };
  const releaseDigest = await sha256Digest(
    canonicalStringify(contractSourceReleaseDigestMaterial(input) as never)
  );
  return buildContractSourceRelease({ ...input, releaseDigest });
}

/**
 * The financial package with its contract release carrying extension
 * evidence. Returns the package unchanged when its release already does.
 */
export async function withExtensionEvidence(
  financial: JsonObject,
  data: {
    history: NbaContractHistoryFile;
    yearsOfService: ReadonlyMap<string, number | null>;
    league: LeagueSeasonFacts;
  }
): Promise<{ financial: JsonObject; releaseChanged: boolean; contractsWithEvidence: number }> {
  const packaged = financial.contractRelease as
    | { descriptor: JsonObject; artifact: string }
    | undefined;
  if (!packaged) throw new Error('The financial package has no contract release.');
  const base = JSON.parse(packaged.artifact) as ContractSourceRelease;
  const supplements = extensionSupplements({ release: base, ...data });
  const withEvidence = (release: ContractSourceRelease) =>
    release.records.filter((record) => record.resultingState.terms.extensionEvidence).length;

  // Unchanged only when the same data, built by today's rules, reproduces
  // the release exactly. The digest covers the data, not the rules, so
  // records are compared too: changed rules produce the next version.
  const same = await build(base, supplements, {
    releaseVersion: base.releaseVersion,
    supersedes: base.supersedes,
  });
  if (canonicalStringify(JSON.parse(JSON.stringify(same))) === canonicalStringify(base as never))
    return { financial, releaseChanged: false, contractsWithEvidence: withEvidence(base) };

  const next = await build(base, supplements, {
    releaseVersion: base.releaseVersion + 1,
    supersedes: {
      releaseId: base.releaseId,
      releaseVersion: base.releaseVersion,
      releaseDigest: base.releaseDigest,
    },
  });
  // The full source check the World package will get.
  await verifyContractSourceRelease(next, next);
  const artifact = JSON.stringify(next);
  return {
    financial: {
      ...financial,
      contractRelease: {
        descriptor: {
          ...packaged.descriptor,
          releaseVersion: next.releaseVersion,
          releaseDigest: next.releaseDigest,
          artifactSha256: sha(artifact),
        },
        artifact,
      },
    },
    releaseChanged: true,
    contractsWithEvidence: withEvidence(next),
  };
}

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
  selectedObservations,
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
import {
  OPTION_TERMS_PLACEHOLDER_NOTE,
  type OptionDecisionFacts,
} from '../../src/features/architect/utils/contractSource/optionTermsFromCba';
import {
  contractCorrectionState,
  correctionsFor,
  type ContractCorrection,
  type ContractCorrectionFacts,
} from '../../src/features/architect/utils/contractSource/contractCorrections';
import {
  maxPercentCorrections,
  type MaxContractPercentagesFile,
} from './maxContractPercentages';

type JsonObject = Record<string, unknown>;

export type NbaContractHistoryFile = {
  throughDate: string;
  checkedAt: string;
  players: (Omit<PlayerHistoryFacts, 'yearsOfService'> & { contracts?: unknown })[];
};

export const LEAGUE_SEASON_PATH = 'scripts/architect/data/league-season-2026-27.json';
const HISTORY_SOURCE_URL = 'https://stats.nba.com/stats/ (player movement, awards, career stats)';
export type ContractCorrectionsFile = {
  throughDate: string;
  recordedAt: string;
  corrections: ContractCorrection[];
};

const CONTRACT_CORRECTIONS_LIMITATION =
  'Some contract figures the pages got wrong are replaced by owner-recorded corrections (contract-corrections data file); each applies only while the page still shows the figure it replaces.';
const MAX_PERCENTAGES_LIMITATION =
  "The Salary-Cap percentage of a maximum contract starting after this Season is recorded from the contract pages' notes, or from the owner where a note gives none (contract-max-percentages data file).";

/**
 * The recorded corrections the contract pages still need. One whose page
 * already shows the corrected figures drops out; one the page contradicts,
 * or that names no rostered contract, stops the build.
 */
export function pendingContractCorrections(
  release: ContractSourceRelease,
  file: ContractCorrectionsFile
): ContractCorrection[] {
  return correctionsFor(file.corrections, 'contract-pages').filter((correction) => {
    // Only the page each record is built from counts; older retained pages
    // may still show the figures a later collection fixed.
    const pages = selectedObservations(release.observations)
      .filter((observation) => observation.playerId === correction.playerId)
      .map((observation) => JSON.parse(observation.artifactContent)[correction.contractPath])
      .filter((contract) => contract && typeof contract === 'object');
    if (!pages.length)
      throw new Error(
        `Contract correction for ${correction.playerId} (${correction.contractPath}) matches no contract page.`
      );
    const states = new Set(pages.map((contract) => contractCorrectionState(contract, correction)));
    if (states.has('conflict'))
      throw new Error(
        `Contract correction for ${correction.playerId} (${correction.contractPath}) conflicts with the contract pages.`
      );
    return states.has('pending');
  });
}

export type OptionDecisionsFile = {
  throughDate: string;
  recordedAt: string;
  decisions: OptionDecisionFacts['decisions'];
};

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
  optionDecisions?: OptionDecisionsFile;
  contractCorrections?: ContractCorrectionsFile;
  maxPercentages?: MaxContractPercentagesFile;
}): NonNullable<ContractSourceRelease['supplements']> {
  const rostered = new Set(args.release.records.map((record) => record.playerId));
  const histories = args.history.players.filter((player) => rostered.has(player.playerId));
  const missing = [...rostered].filter(
    (playerId) => !histories.some((player) => player.playerId === playerId)
  );
  if (missing.length)
    throw new Error(`No NBA history for rostered players: ${missing.slice(0, 5).join(', ')}`);
  // Every recorded decision must name an option the contract pages leave open.
  // Once the pages themselves show the same decision (a later refresh), the
  // recorded one is redundant and drops out; an opposite one is a conflict.
  const pendingDecisions = (args.optionDecisions?.decisions ?? []).filter((decision) => {
    const rows = args.release.records
      .filter((record) => record.playerId === decision.playerId)
      .flatMap((record) => record.resultingState.terms.salaries)
      .filter((row) => row.season === decision.season && row.option === decision.option);
    const open = rows.some(
      (row) =>
        row.optionUsed === null ||
        (row.optionUsed === decision.exercised && row.optionDecisionDate.rawValue === decision.source)
    );
    if (open) return true;
    if (rows.some((row) => row.optionUsed === decision.exercised)) return false;
    throw new Error(
      rows.length
        ? `Option decision for ${decision.playerId} ${decision.season} ${decision.option} conflicts with the contract pages.`
        : `Option decision for ${decision.playerId} ${decision.season} ${decision.option} matches no undecided option.`
    );
  });
  // Collected maximum-contract percentages travel with the owner's
  // corrections: both are figures the contract pages lack.
  const collected = args.maxPercentages
    ? maxPercentCorrections(args.release, args.maxPercentages)
    : [];
  const latest = (values: (string | undefined)[]) =>
    values.filter((value): value is string => !!value).sort().at(-1)!;
  const recorded: ContractCorrectionsFile | null =
    args.contractCorrections || collected.length
      ? {
          throughDate: latest([
            args.contractCorrections?.throughDate,
            collected.length ? args.maxPercentages?.throughDate : undefined,
          ]),
          recordedAt: latest([
            args.contractCorrections?.recordedAt,
            collected.length ? args.maxPercentages?.recordedAt : undefined,
          ]),
          corrections: [...(args.contractCorrections?.corrections ?? []), ...collected],
        }
      : null;
  const corrections = recorded ? pendingContractCorrections(args.release, recorded) : [];
  const fromOwner = corrections.some((correction) => correction.source.startsWith('owner'));
  const fromPages = corrections.some((correction) => !correction.source.startsWith('owner'));
  return {
    ...(recorded && corrections.length
      ? {
          contractCorrections: observation(
            {
              observationId: `contract-corrections:${recorded.throughDate}`,
              kind: 'contract-corrections',
              artifactPath: [
                ...(args.contractCorrections
                  ? [`scripts/architect/data/contract-corrections-${args.contractCorrections.throughDate}.json`]
                  : []),
                ...(fromPages
                  ? [`scripts/architect/data/contract-max-percentages-${args.maxPercentages!.throughDate}.json`]
                  : []),
              ].join(' + '),
              sourceProvider: fromPages ? (fromOwner ? 'owner and contract pages' : 'contract pages') : 'owner',
              sourceUrl: fromPages
                ? 'owner-recorded contract corrections and collected maximum-contract percentages'
                : 'owner-recorded contract corrections',
              observedAt: recorded.recordedAt,
              factsThrough: recorded.throughDate,
              playerId: null,
            },
            { corrections } satisfies ContractCorrectionFacts
          ),
        }
      : {}),
    ...(args.optionDecisions
      ? {
          optionDecisions: observation(
            {
              observationId: `option-decisions:${args.optionDecisions.throughDate}`,
              kind: 'option-decisions',
              artifactPath: `scripts/architect/data/option-decisions-${args.optionDecisions.throughDate}.json`,
              sourceProvider: 'owner',
              sourceUrl: 'owner-recorded option decisions',
              observedAt: args.optionDecisions.recordedAt,
              factsThrough: args.optionDecisions.throughDate,
              playerId: null,
            },
            { decisions: pendingDecisions }
          ),
        }
      : {}),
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
    // A player whose NBA record could not be found (no seasons or awards)
    // gets no extension evidence: his extension needs input, never a guess.
    playerHistories: histories.filter((player) => player.teamSeasons != null && player.awards != null).map((player) => {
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
  const limitations = [...base.source.limitations];
  for (const note of [
    EXTENSION_LIMITATION,
    ...(supplements.optionDecisions ? [OPTION_TERMS_PLACEHOLDER_NOTE] : []),
    ...(supplements.contractCorrections ? [CONTRACT_CORRECTIONS_LIMITATION] : []),
    ...(supplements.contractCorrections?.sourceProvider.includes('contract pages')
      ? [MAX_PERCENTAGES_LIMITATION]
      : []),
  ])
    if (!limitations.includes(note)) limitations.push(note);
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
    optionDecisions?: OptionDecisionsFile;
    contractCorrections?: ContractCorrectionsFile;
    maxPercentages?: MaxContractPercentagesFile;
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

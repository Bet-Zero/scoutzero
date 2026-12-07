/**
 * The repository's bundled Sandbox start predates extension evidence, option
 * terms and the cap-hold corrections. This gives each record what the publisher adds, built by the
 * same code from the same collected files (scripts/architect/data/).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildExtensionEvidence,
  type LeagueSeasonFacts,
} from '@/features/architect/utils/contractSource/extensionEvidence';
import {
  applyOptionFacts,
  applyRfaRelevance,
} from '@/features/architect/utils/contractSource/optionTermsFromCba';
import {
  deterministicStateDigest,
  sha256Digest,
} from '@/features/architect/utils/contractSource/deterministicDigest';
import { parseSandboxStart, type SandboxStart } from '@/features/architect/workspace/sandboxStart';
import {
  playersWithLastSeasonContract,
  withoutStaleCapHolds,
} from '../../../scripts/architect/worldPackageCorrections';
import { withStartingRights } from '../../../scripts/architect/startingRights';

const ROOT = join(__dirname, '../../..');
const json = (path: string) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose JSON rows from the start file
type Row = Record<string, any>;

export async function loadSandboxStartWithEvidence(): Promise<SandboxStart> {
  const value = json('public/architect/sandbox-starts/scoutzero-start-2026-11-14-v3.json');
  const history = json('scripts/architect/data/nba-contract-history-2026-11-14.json');
  const years = json('scripts/architect/data/nba-years-of-service-2026-11-14.json');
  const league: LeagueSeasonFacts = json('scripts/architect/data/league-season-2026-27.json');
  const decisions = json('scripts/architect/data/option-decisions-2026-11-14.json');
  const yos = new Map(years.players.map((p: Row) => [p.playerId, p.yearsOfService]));
  for (const record of value.contracts.records as Row[]) {
    const player = history.players.find((p: Row) => p.playerId === record.playerId);
    if (!player) continue;
    const state = record.resultingState;
    const sourceIdentity = {
      releaseId: state.source.releaseId,
      releaseVersion: state.source.releaseVersion,
      releaseDigest: state.source.releaseDigest,
      sourceProvider: state.source.sourceProvider,
      sourceRecordVersion: state.source.sourceRecordVersion,
      sourceObservationId: state.source.sourceObservationId,
      sourceArtifactSha256: state.source.sourceArtifactSha256,
      sourceContractPath: state.source.sourceContractPath,
    };
    applyOptionFacts(state.terms, { playerId: record.playerId, draftRound: null, decisions });
    const evidence = buildExtensionEvidence({
      terms: state.terms,
      teamId: record.teamId,
      bio: { draftedBy: null, draftYear: null },
      sourceIdentity,
      history: { ...player, yearsOfService: yos.get(record.playerId) ?? null },
      historyObservedAt: '2026-12-05T12:00:00-05:00',
      factsThrough: history.throughDate,
      league,
    });
    state.terms.extensionEvidence = evidence.contract;
    state.terms.extensionLeagueEvidence = evidence.league;
    applyRfaRelevance(state.terms, {
      yearsOfService: yos.get(record.playerId) ?? null,
      salaryCapYear: 2027,
      factsThrough: history.throughDate,
      sourceIdentity,
    });
    delete state.stateDigest;
    state.stateDigest = deterministicStateDigest(state);
  }
  // The publisher's cap-hold steps: drop stale current-Season holds, then
  // give the rest their rights history (startingRights.ts).
  const june5 = json('server/assets/contract-source-releases/salaryswish-retained-2026-06-05-v1.json');
  const { financial: withoutStale } = withoutStaleCapHolds(
    value.financial,
    playersWithLastSeasonContract(june5, value.financial.seasonId)
  );
  value.financial = withStartingRights(withoutStale, {
    holdRights: json('scripts/architect/data/nba-hold-rights-2026-11-14.json'),
    june5Release: june5,
    yearsOfService: yos as Map<string, number | null>,
    salaryCap: league.salaryCaps[String(league.signingSalaryCapYear)],
  });
  const text = JSON.stringify(value);
  return parseSandboxStart(text, {
    startId: value.startId,
    sha256: await sha256Digest(text),
    url: 'memory',
  } as never);
}

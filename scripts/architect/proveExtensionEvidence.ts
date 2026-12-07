/**
 * Local proof (demo emulator only): after the publisher adds extension
 * evidence, a new World's contracts carry it and the extension rules decide
 * on it. One allowed and one refused extension are tried in the World.
 *
 *   FIRESTORE_EMULATOR_HOST=127.0.0.1:<port> npx tsx scripts/architect/proveExtensionEvidence.ts
 *
 * Needs a current snapshot in the emulator; the publisher is run once more
 * (with no change when the current snapshot already has the evidence).
 */
import { readFileSync } from 'node:fs';
import { initializeApp } from 'firebase-admin/app';
import type { DocumentReference } from 'firebase-admin/firestore';
import { getFirestore } from 'firebase-admin/firestore';
import { createArchitectWorldHandler } from '../../server/architectWorld';
import {
  decideGovernedExtension,
  inspectGovernedExtension,
  resolveGovernedExtensionLedgerAuthority,
} from '../../src/features/architect/utils/extensions/governedExtension';
import { LEAGUE_SEASON_PATH } from './contractExtensionEvidence';
import { publishNextStartingSnapshot } from './startingSnapshotPublisher';

const host = process.env.FIRESTORE_EMULATOR_HOST ?? '';
if (!/^127\.0\.0\.1:\d+$/.test(host)) throw new Error('Run against the local demo emulator only.');
const projectId = 'demo-architect-review';
const db = getFirestore(initializeApp({ projectId }, 'extension-proof'));
const env = {
  SCOUTZERO_WORLD_HTTP_ENABLED: 'true',
  SCOUTZERO_WORLD_LOCAL_PROOF: 'true',
  GCLOUD_PROJECT: projectId,
  FIRESTORE_EMULATOR_HOST: host,
  FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
  SCOUTZERO_WORLD_ORIGIN: 'http://127.0.0.1:5173',
  SCOUTZERO_SIMULATION_LIVE: 'true',
  SCOUTZERO_SIMULATION_PACKAGE_SOURCE: 'firestore',
} as NodeJS.ProcessEnv;
const handler = createArchitectWorldHandler(
  {
    db,
    verifyToken: async () =>
      ({
        uid: 'proof-owner',
        aud: projectId,
        iss: `https://securetoken.google.com/${projectId}`,
        firebase: { sign_in_provider: 'google.com', identities: { 'google.com': ['1'] } },
      }) as never,
  },
  env
);

const json = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
const published = await publishNextStartingSnapshot({
  db,
  data: {
    yearsOfService: json('scripts/architect/data/nba-years-of-service-2026-11-14.json'),
    freeAgents: json('scripts/architect/data/sandbox-free-agents-2026-11-14.json'),
    june5Release: json('server/assets/contract-source-releases/salaryswish-retained-2026-06-05-v1.json'),
    contractHistory: json('scripts/architect/data/nba-contract-history-2026-11-14.json'),
    leagueSeason: json(LEAGUE_SEASON_PATH),
    optionDecisions: json(`scripts/architect/data/option-decisions-2026-11-14.json`),
    holdRights: json(`scripts/architect/data/nba-hold-rights-2026-11-14.json`),
  },
  publishedBy: 'extension proof (emulator)',
  now: () => new Date().toISOString(),
});

const worldId = `proof-ext-${Date.now().toString(36)}`;
const res: any = { statusCode: 0, body: '', setHeader() {}, end(b: string) { this.body = b; } };
await handler(
  {
    method: 'POST',
    headers: {
      host: '127.0.0.1:5173',
      origin: 'http://127.0.0.1:5173',
      'content-type': 'application/json',
      authorization: 'Bearer proof',
    },
    body: JSON.stringify({ worldId, worldName: worldId, description: '', userId: 'proof-owner' }),
  } as never,
  res
);
if (res.statusCode !== 200) throw new Error(`World: ${res.statusCode} ${res.body}`);

// Every contract ledger the World stored.
const ledgers: any[] = [];
const walk = async (ref: DocumentReference) => {
  const snap = await ref.get();
  const data = snap.data();
  if (data && Array.isArray(data.ledgers)) ledgers.push(...data.ledgers);
  for (const collection of await ref.listCollections())
    for (const doc of await collection.listDocuments()) await walk(doc);
};
await walk(db.collection('architect_worlds').doc(worldId));

const worldAsOfDate = '2026-11-14';
const tally: Record<string, number> = {};
const notReadyReasons = new Set<string>();
for (const ledger of ledgers) {
  const event = ledger.events[0];
  const availability = inspectGovernedExtension({
    authority: resolveGovernedExtensionLedgerAuthority({ baselineLedger: ledger, baselineSalaryCapYear: 2027 }),
    worldAsOfDate,
    playerId: event.playerId,
    contractId: event.contractId,
  });
  tally[availability.status] = (tally[availability.status] ?? 0) + 1;
  if (availability.status !== 'ready') availability.reasons.forEach((reason) => notReadyReasons.add(reason));
}

function attempt(playerId: string, raise: number) {
  const ledger = ledgers.find((entry) => entry.events[0].playerId === playerId);
  if (!ledger) throw new Error(`${playerId} is not in the World.`);
  const event = ledger.events[0];
  const final = event.resultingState.terms.salaries.at(-1).salary as number;
  const first = Math.round(final * raise);
  const result = decideGovernedExtension({
    authority: resolveGovernedExtensionLedgerAuthority({ baselineLedger: ledger, baselineSalaryCapYear: 2027 }),
    worldId,
    teamId: event.teamId,
    playerId,
    contractId: event.contractId,
    worldAsOfDate,
    proposal: {
      proposalVersion: 1,
      contractId: event.contractId,
      route: 'veteran',
      signedAt: '2026-11-14T12:00:00-05:00',
      conditionalHigherMaxPercentage: null,
      agreedDesignatedVeteranPercentage: null,
      salariesByYear: Array.from({ length: 4 }, (_, i) => ({
        season: `${2027 + i}-${String(28 + i).padStart(2, '0')}`,
        salaryExcludingIncentive: first + Math.floor(first * 0.05) * i,
        regularSalary: first + Math.floor(first * 0.05) * i,
        bonuses: [],
        guaranteed: true,
        option: null,
      })),
    },
    operationId: `proof-${playerId}`,
    authoringIdentity: 'proof-owner',
    recordedAt: '2026-11-14T12:00:01-05:00',
  } as never);
  return {
    player: playerId,
    finalSalary: final,
    firstExtendedSalary: first,
    allowed: result.success,
    reasons: result.success ? [] : result.reasons,
  };
}

const result = {
  snapshot: published.snapshotId,
  contractReleaseRebuilt: published.contractReleaseRebuilt,
  contractsWithExtensionEvidence: published.contractsWithExtensionEvidence,
  world: worldId,
  worldContracts: ledgers.length,
  extensionStatus: tally,
  notReadyBecause: [...notReadyReasons],
  // Final season 2026-27, four seasons, 5% raises.
  allowed: attempt('luguentz_dort', 1.05),
  // 150% of the final salary: above what the rules allow without a league average.
  refused: attempt('luguentz_dort', 1.5),
};
console.log(JSON.stringify(result, null, 2));
const ok =
  result.worldContracts > 500 &&
  result.extensionStatus.ready === result.worldContracts &&
  result.allowed.allowed &&
  !result.refused.allowed;
console.log(ok ? 'PROOF PASSED' : 'PROOF FAILED');
process.exit(ok ? 0 : 1);

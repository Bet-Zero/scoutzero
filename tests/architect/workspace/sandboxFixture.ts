/**
 * A Sandbox built from the real June 5 contract release, through the same
 * starting-world builder a saved World uses. The financial package is
 * synthetic: full 30-team snapshots whose rosters are the release's own
 * players, as the real SIMULATION package carries.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { verifyContractSourceRelease } from '@/features/architect/utils/contractSource/contractSourceRelease';
import {
  createMemorySandboxStorage,
  openSandbox,
  type SandboxCheckpointStorage,
} from '@/features/architect/workspace/sandboxStore';
import { baselineFromStartingPlan } from '@/features/architect/workspace/sandboxBaseline';
import { registerActiveSandbox } from '@/features/architect/workspace/workspaceRegistry';
import { planFreshWorld } from '../../../functions/src/architect/startingWorldDocuments';
import type { TrustedContractRelease } from '../../../functions/src/architect/contractBaselineDocuments';

export const SANDBOX_NOW = () => '2026-11-29T12:00:00.000Z';
const RELEASE = join(
  __dirname,
  '../../../public/architect/contract-source-releases/salaryswish-retained-2026-06-05-v1.json'
);

export async function sandboxFromJune5(
  storage: SandboxCheckpointStorage = createMemorySandboxStorage()
) {
  const release = await verifyContractSourceRelease(
    JSON.parse(readFileSync(RELEASE, 'utf8'))
  );
  // Each rostered player's 2025-26 Contract, as package team snapshots carry.
  const byTeam = new Map<string, Map<string, Record<string, unknown>>>();
  for (const record of release.records) {
    if (record.teamId === 'FREE') continue;
    const salaries = record.resultingState.terms.salaries;
    if (!salaries.some((row) => row.season === '2025-26')) continue;
    const players = byTeam.get(record.teamId) ?? new Map();
    if (players.has(record.playerId)) continue;
    players.set(record.playerId, {
      id: record.playerId,
      player_id: record.playerId,
      teamCode: record.teamId,
      bio: { playerId: record.playerId },
      contract: {
        contractType: 'Standard',
        isTwoWay: false,
        startSeason: record.resultingState.terms.startSeason,
        endSeason: record.resultingState.terms.endSeason,
        salariesByYear: salaries.map((row) => ({
          season: row.season,
          salary: row.salary,
          capHit: row.capHit,
          guaranteed: row.guaranteed,
          guaranteedAmount: row.guaranteedAmount,
          option: row.option,
        })),
      },
    });
    byTeam.set(record.teamId, players);
  }
  // Synthetic: zero apron adjustments for every governed adjustment rule.
  // The real package carries each team's own adjustments here.
  const apronLines = (code: string) =>
    Array.from({ length: 10 }, (_, index) => {
      const leaf = `CBA2-C07.${index + 2}`;
      return {
        id: `fixture:${code}:apron-team-salary:${leaf}`,
        ledger: 'apron-team-salary',
        label: leaf,
        amount: 0,
        effectiveFrom: '2026-06-05T00:00:00Z',
        canonLeafIds: [leaf],
        source: {
          authority: 'external-determination',
          reference: `test-fixture:${leaf}`,
        },
      };
    });
  const teams = Object.fromEntries(
    [...byTeam.entries()].map(([code, players]) => [
      code,
      {
        teamCode: code,
        teamName: code,
        roster: [...players.keys()],
        players: [...players.values()],
        capHolds: [],
        deadCap: [],
        salaryBookInputs: {
          version: 1,
          salaryCapYear: 2026,
          apronAdjustments: { status: 'ready', lineItems: apronLines(code) },
          taxSalary: {
            status: 'not-evaluated',
            reason: 'The test fixture carries no Tax Salary ledger.',
          },
        },
      },
    ])
  );
  const store = await openSandbox({
    storage,
    currentSourceVersion: release.releaseId,
    now: SANDBOX_NOW,
    newInstanceId: () => 'abc123def456',
    buildBaseline: async (_version, scopeId) =>
      baselineFromStartingPlan(
        planFreshWorld({
          worldId: scopeId,
          worldName: 'Sandbox',
          description: '',
          userId: 'local',
          season: '2025-26',
          release: release as unknown as TrustedContractRelease,
          simulation: {
            asOf: release.effectiveAt,
            seasonId: '2025-26',
            teams,
          },
          fixture: null,
          simulationDraft: null,
          financialSha256: 'c'.repeat(64),
          serverTimestamp: SANDBOX_NOW,
        })
      ),
  });
  registerActiveSandbox(store);
  const rosters = new Map(
    [...byTeam.entries()].map(([code, players]) => [code, [...players.keys()]])
  );
  return { store, byTeam: rosters, release, storage };
}

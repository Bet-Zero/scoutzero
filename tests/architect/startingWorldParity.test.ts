/**
 * Sandbox and the trusted initializer must build the same starting contract
 * records. The browser imports the initializer's pure builder directly; this
 * pins it to the browser's existing verifier/builder for the real bundled
 * June 5 release and an arbitrary local scope ID.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildContractBaselineTeamDocuments,
  verifyContractSourceRelease,
} from '@/features/architect/utils/contractSource/contractSourceRelease';
import {
  buildTrustedContractBaselineDocuments,
  canonicalStringify,
  type TrustedContractRelease,
} from '../../functions/src/architect/contractBaselineDocuments';
import { planFreshWorld } from '../../functions/src/architect/startingWorldDocuments';

const RELEASE_PATH = join(
  __dirname,
  '../../public/architect/contract-source-releases/salaryswish-retained-2026-06-05-v1.json'
);

async function bundledRelease() {
  return verifyContractSourceRelease(
    JSON.parse(readFileSync(RELEASE_PATH, 'utf8'))
  );
}

describe('starting-world parity between Sandbox and saved worlds', () => {
  it('builds identical contract baseline shards in the browser and the initializer', async () => {
    const release = await bundledRelease();
    const scopeId = 'sandbox-local-1';
    const browser = buildContractBaselineTeamDocuments(release, scopeId);
    const shared = buildTrustedContractBaselineDocuments(
      release as unknown as TrustedContractRelease,
      scopeId
    );
    expect(shared.length).toBeGreaterThan(29);
    expect(canonicalStringify(shared)).toBe(
      canonicalStringify(JSON.parse(JSON.stringify(browser)))
    );
  });

  it('plans a fresh starting state in the browser without server services', async () => {
    const release = await bundledRelease();
    const plan = planFreshWorld({
      worldId: 'sandbox-local-1',
      worldName: 'Sandbox',
      description: '',
      userId: 'local',
      season: '2025-26',
      release: release as unknown as TrustedContractRelease,
      simulation: null,
      fixture: null,
      simulationDraft: null,
      financialSha256: undefined,
      serverTimestamp: () => '2026-11-29T00:00:00.000Z',
    });
    expect(plan.metadata).toMatchObject({
      worldId: 'sandbox-local-1',
      currentSeason: '2025-26',
      asOfDate: '2026-06-05',
      contractBaselineSalaryCapYear: 2026,
    });
    expect(plan.staged).toEqual([]);
    expect(
      plan.atomic.every((write) => write.path[0] === 'contractBaselines')
    ).toBe(true);
  });
});

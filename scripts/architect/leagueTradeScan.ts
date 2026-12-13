/**
 * League trade scan: which rostered players the trade check can use today.
 *
 * Builds a fresh Sandbox in memory from the live site's current starting data
 * (the same public file a new browser Sandbox loads, through the site's
 * /api/architect/sandbox-start), then runs the trade salary check the trade
 * machine uses on every team. Reads only that public file: no database, no
 * browser, nothing written anywhere but the output file.
 *
 *   npm run architect:scan:trades -- [--out tmp/trade-scan.json]
 *       [--site https://scoutzero.vercel.app] [--players id1,id2] [--cap-year 2027]
 *
 * Prints the count per status, every player who is not ready (with the first
 * reason), and the full detail of any --players asked for.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { openBrowserSandbox } from '@/features/architect/workspace/browserSandbox';
import { createMemorySandboxStorage } from '@/features/architect/workspace/sandboxStore';
import {
  SANDBOX_START_PIN,
  loadSandboxStart,
  resolveSandboxStartPin,
} from '@/features/architect/workspace/sandboxStart';
import { getWorldMetadata } from '@/features/architect/utils/worldManager.core';
import { getLeague } from '@/features/architect/utils/teamLoader';
import {
  loadWorldGovernedTradeSalaryBasisEntries,
  resolveTradeSalaryBasisPlayerId,
} from '@/features/architect/utils/tradeMachine/utils/governedTradeSalaryBasis';

function arg(name: string): string | undefined {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : undefined;
}

const site = arg('site') ?? 'https://scoutzero.vercel.app';
const out = arg('out') ?? 'tmp/trade-scan.json';
// The Salary Cap Year the trade machine checks (2027 = the 2026-27 Season).
const salaryCapYear = Number(arg('cap-year') ?? 2027);
const focus = new Set((arg('players') ?? '').split(',').filter(Boolean));

// The app asks for its public files by site-relative URL (the starting
// data, the public contract history); send those to the site. Loaders that
// swallow a failed load would otherwise scan with missing data.
const nodeFetch = globalThis.fetch;
const fetcher: typeof fetch = (input, init) =>
  nodeFetch(
    typeof input === 'string' || input instanceof URL
      ? new URL(String(input), site)
      : input,
    init
  );
globalThis.fetch = fetcher;

type Row = {
  team: string;
  id: string;
  name: string;
  status: string;
  reasons: unknown[];
  assumptions: unknown[];
};

async function main() {
  const pin = await resolveSandboxStartPin(fetcher);
  if (pin === SANDBOX_START_PIN)
    throw new Error(
      `${site} gave no published starting snapshot; refusing to scan the bundled start.`
    );
  const store = await openBrowserSandbox({
    storage: createMemorySandboxStorage(),
    sourceVersion: pin.startId,
    loadStart: () => loadSandboxStart(pin, fetcher),
  });
  const worldId = store.scopeId;
  const meta = await getWorldMetadata(worldId);
  const asOf = (meta as { asOfDate?: string } | null)?.asOfDate ?? null;
  const teams = await getLeague(worldId);

  const rows: Row[] = [];
  const errors: { team: string; error: string }[] = [];
  for (const team of teams as Record<string, unknown>[]) {
    const code = String(team.teamCode ?? team.id).toUpperCase();
    const players = (Array.isArray(team.players) ? team.players : []) as Record<
      string,
      unknown
    >[];
    const ids = players
      .map((player) => resolveTradeSalaryBasisPlayerId(player))
      .filter(Boolean);
    try {
      const basis = await loadWorldGovernedTradeSalaryBasisEntries({
        worldId,
        teamId: code,
        rosterPlayerIds: ids,
        worldTeams: teams,
        worldAsOfDate: asOf,
        salaryCapYear,
      } as Parameters<typeof loadWorldGovernedTradeSalaryBasisEntries>[0]);
      for (const player of players) {
        const id = resolveTradeSalaryBasisPlayerId(player);
        const entry = basis.get(id) as
          | { status?: string; reasons?: unknown[]; assumptions?: unknown[] }
          | undefined;
        const bio = (player.bio ?? {}) as Record<string, unknown>;
        rows.push({
          team: code,
          id,
          name: String(player.name ?? bio.name ?? player.displayName ?? id),
          status: entry?.status ?? 'missing',
          reasons: entry?.reasons ?? [],
          assumptions: entry?.assumptions ?? [],
        });
      }
    } catch (error) {
      errors.push({
        team: code,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(
    out,
    JSON.stringify(
      {
        site,
        startId: pin.startId,
        worldAsOfDate: asOf,
        salaryCapYear,
        errors,
        players: rows,
      },
      null,
      1
    )
  );

  const counts: Record<string, number> = {};
  for (const row of rows) counts[row.status] = (counts[row.status] ?? 0) + 1;
  console.log(
    `Start ${pin.startId}, as of ${asOf}: ${rows.length} players on ${teams.length} teams`
  );
  console.log(counts);
  for (const error of errors)
    console.log(`TEAM ERROR ${error.team}: ${error.error}`);
  for (const row of rows.filter((r) => r.status !== 'ready'))
    console.log(
      `${row.status}\t${row.team}\t${row.name}\t${JSON.stringify(row.reasons[0] ?? '')}`.slice(
        0,
        300
      )
    );
  for (const row of rows.filter((r) => focus.has(r.id)))
    console.log(JSON.stringify(row, null, 1));
  console.log(`Full result: ${out}`);
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  }
);

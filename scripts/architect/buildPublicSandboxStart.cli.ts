/**
 * Builds the public Sandbox starting file from the pinned private package.
 *
 *   npx tsx scripts/architect/buildPublicSandboxStart.cli.ts \
 *     <financial.json> <draft.json> <output.json>
 *
 * Runs the full private source check, cleans, then proves parity: a World
 * built from the private inputs and one built from the clean inputs hold the
 * same basketball state (digests and removed source fields aside).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { buildPublicSandboxStart } from './publicSandboxStart';
import { assertStartParity } from './startParity';

const [financialPath, draftPath, outputPath] = process.argv.slice(2);
if (!financialPath || !draftPath || !outputPath) {
  console.error(
    'Usage: buildPublicSandboxStart.cli.ts <financial.json> <draft.json> <output.json>'
  );
  process.exit(2);
}

const result = await buildPublicSandboxStart({
  financialBytes: readFileSync(financialPath),
  draftBytes: readFileSync(draftPath),
});
const { start, text, sha256 } = result;
const documents = assertStartParity(result);

writeFileSync(outputPath, text);
console.log(
  JSON.stringify(
    {
      startId: start.startId,
      sha256,
      bytes: text.length,
      gzipBytes: gzipSync(text, { level: 9 }).length,
      contracts: start.contracts.records.length,
      teams: Object.keys(start.financial.teams).length,
      documents,
      parity: 'private and clean Worlds hold the same basketball state',
    },
    null,
    2
  )
);

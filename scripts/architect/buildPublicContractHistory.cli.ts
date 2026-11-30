/**
 * Builds the public contract history from the accepted June 5 release.
 *
 *   npx tsx scripts/architect/buildPublicContractHistory.cli.ts \
 *     <june5-release.json> <output.json>
 *
 * Prints the history ID and SHA-256 to pin in publicContractHistory.ts.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { buildPublicContractHistory } from './publicContractHistory';

const [releasePath, outputPath] = process.argv.slice(2);
if (!releasePath || !outputPath) {
  console.error(
    'Usage: buildPublicContractHistory.cli.ts <june5-release.json> <output.json>'
  );
  process.exit(2);
}

const { history, text, sha256 } = await buildPublicContractHistory(
  JSON.parse(readFileSync(releasePath, 'utf8'))
);
writeFileSync(outputPath, text);
console.log(
  JSON.stringify({
    historyId: history.historyId,
    sha256,
    contracts: history.contracts.length,
    bytes: Buffer.byteLength(text),
  })
);

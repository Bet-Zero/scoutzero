/**
 * Builds the corrected private World financial package from the installed one
 * (worldPackageCorrections.ts): Mid-Levels in their slots and rostered years
 * of service from the years-of-service file. The draft package is unchanged.
 *
 *   npx tsx scripts/architect/buildCorrectedWorldPackage.cli.ts \
 *     <financial.json> <years-of-service.json> <output-financial.json>
 *
 * Checks the result with World creation's own package parser, then prints the
 * new SHA-256 and what changed. The output is private: keep it out of Git.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { parseSimulationFinancialBaseline } from '../../functions/src/architect/simulationFinancialBaseline';
import { correctWorldFinancialPackage, type YearsOfServiceRecord } from './worldPackageCorrections';

const [financialPath, yearsPath, outputPath] = process.argv.slice(2);
if (!financialPath || !yearsPath || !outputPath) {
  console.error(
    'Usage: buildCorrectedWorldPackage.cli.ts <financial.json> <years-of-service.json> <output-financial.json>'
  );
  process.exit(2);
}

const inputBytes = readFileSync(financialPath);
const records = (JSON.parse(readFileSync(yearsPath, 'utf8')) as { players: YearsOfServiceRecord[] })
  .players;
const { financial, mleMoved, yearsOfServiceChanges } = correctWorldFinancialPackage(
  JSON.parse(inputBytes.toString('utf8')),
  records
);
const text = JSON.stringify(financial);
parseSimulationFinancialBaseline(Buffer.from(text));
writeFileSync(outputPath, text, { mode: 0o600 });

const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
console.log(
  JSON.stringify(
    {
      input: sha(inputBytes),
      output: sha(text),
      mleSlotsMoved: mleMoved.map((entry) => `${entry.team}:${entry.slot}`),
      yearsOfServiceChanges: yearsOfServiceChanges.length,
      byStatus: yearsOfServiceChanges.reduce<Record<string, number>>((counts, change) => {
        counts[change.status] = (counts[change.status] ?? 0) + 1;
        return counts;
      }, {}),
      notDraftees: yearsOfServiceChanges.filter((change) => change.status !== 'drafted-this-season'),
    },
    null,
    2
  )
);

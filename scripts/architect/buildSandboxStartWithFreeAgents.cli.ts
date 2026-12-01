/**
 * Builds the next public Sandbox start from the current one plus its
 * free-agent pool.
 *
 *   npx tsx scripts/architect/buildSandboxStartWithFreeAgents.cli.ts \
 *     <current-start.json> <free-agents.json> <june5-release.json> \
 *     <new-start-id> <output.json>
 *
 * Prints the new start ID and SHA-256 to pin in sandboxStart.ts.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { buildSandboxFreeAgents, withFreeAgents } from './sandboxFreeAgents';

const [startPath, idsPath, june5Path, startId, outputPath] = process.argv.slice(2);
if (!startPath || !idsPath || !june5Path || !startId || !outputPath) {
  console.error(
    'Usage: buildSandboxStartWithFreeAgents.cli.ts <current-start.json> <free-agents.json> <june5-release.json> <new-start-id> <output.json>'
  );
  process.exit(2);
}

const start = JSON.parse(readFileSync(startPath, 'utf8'));
const rostered = new Set<string>(
  start.contracts.records.map((record: { playerId: string }) => record.playerId)
);
const freeAgents = await buildSandboxFreeAgents({
  june5Release: JSON.parse(readFileSync(june5Path, 'utf8')),
  players: JSON.parse(readFileSync(idsPath, 'utf8')).players,
  rosteredPlayerIds: rostered,
});
const { text, sha256 } = withFreeAgents(start, freeAgents, startId);
writeFileSync(outputPath, text);
console.log(JSON.stringify({ startId, sha256, freeAgents: freeAgents.length, bytes: Buffer.byteLength(text) }));

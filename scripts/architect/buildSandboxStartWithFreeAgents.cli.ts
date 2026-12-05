/**
 * Builds the next public Sandbox start from the current one plus its
 * free-agent pool, with years of service from the years-of-service file
 * (buildNbaYearsOfService.cli.ts) and every team's Mid-Level in the slot its
 * amount names (sandboxMleSlots.ts).
 *
 *   npx tsx scripts/architect/buildSandboxStartWithFreeAgents.cli.ts \
 *     <current-start.json> <free-agents.json> <june5-release.json> \
 *     <years-of-service.json> <new-start-id> <output.json>
 *
 * Prints the new start ID and SHA-256 to pin in sandboxStart.ts.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { buildSandboxFreeAgents, withFreeAgents } from './sandboxFreeAgents';
import { withCorrectedMleSlots } from './sandboxMleSlots';

const [startPath, idsPath, june5Path, yearsPath, startId, outputPath] = process.argv.slice(2);
if (!startPath || !idsPath || !june5Path || !yearsPath || !startId || !outputPath) {
  console.error(
    'Usage: buildSandboxStartWithFreeAgents.cli.ts <current-start.json> <free-agents.json> <june5-release.json> <years-of-service.json> <new-start-id> <output.json>'
  );
  process.exit(2);
}

const { start, moved } = withCorrectedMleSlots(
  JSON.parse(readFileSync(startPath, 'utf8'))
);
const rostered = new Set<string>(
  (start.contracts as { records: { playerId: string }[] }).records.map(
    (record) => record.playerId
  )
);
const freeAgents = await buildSandboxFreeAgents({
  june5Release: JSON.parse(readFileSync(june5Path, 'utf8')),
  players: JSON.parse(readFileSync(idsPath, 'utf8')).players,
  yearsOfService: new Map(
    (
      JSON.parse(readFileSync(yearsPath, 'utf8')) as {
        players: { playerId: string; yearsOfService: number | null }[];
      }
    ).players.map((record) => [record.playerId, record.yearsOfService])
  ),
  rosteredPlayerIds: rostered,
});
const { text, sha256 } = withFreeAgents(start, freeAgents, startId);
writeFileSync(outputPath, text);
console.log(
  JSON.stringify({
    startId,
    sha256,
    freeAgents: freeAgents.length,
    withYearsOfService: freeAgents.filter((agent) => agent.bio.yearsOfService != null).length,
    mleSlotsMoved: moved.map((entry) => `${entry.team}:${entry.slot}`),
    bytes: Buffer.byteLength(text),
  })
);

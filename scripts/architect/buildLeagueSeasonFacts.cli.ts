/**
 * Collects the league's season figures that extension rules need, next to
 * the NBA history steps and from the league's own records:
 *
 *   - the Salary Cap and the moratorium end, read from a downloaded copy of
 *     the league's official release (kept private: NBA source copies never go
 *     in this public repository; the file records its address and SHA-256);
 *   - each season's first game and completed seasons' last regular-season
 *     game, from the NBA's game log.
 *
 *   NODE_USE_ENV_PROXY=1 npx tsx scripts/architect/buildLeagueSeasonFacts.cli.ts \
 *     <downloaded-release.html> <release-url> <published-date> <season> <output.json>
 *
 * The league's release does not state the Estimated Average Player Salary,
 * so it is written as null. Record it by hand afterwards from the yearly
 * published cap figures: `estimatedAveragePlayerSalary` for this season and
 * `estimatedAveragePlayerSalaries` by Salary Cap Year, keeping the earlier
 * years. Until then the extension rules allow only the raise based on the
 * player's own salary.
 */
import { createHash } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fetchSeasonWindows } from './nbaContractHistory';

const [htmlPath, url, publishedAt, season, outputPath] = process.argv.slice(2);
if (
  !htmlPath ||
  !/^https:\/\//.test(url ?? '') ||
  !/^\d{4}-\d{2}-\d{2}$/.test(publishedAt ?? '') ||
  !/^\d{4}-\d{2}$/.test(season ?? '') ||
  !outputPath
) {
  console.error('Usage: buildLeagueSeasonFacts.cli.ts <release.html> <release-url> <published-date> <season> <output.json>');
  process.exit(2);
}

const html = readFileSync(htmlPath);
const text = html.toString('utf8').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
const capYear = Number(season.slice(0, 4)) + 1;

// "the Salary Cap for the 2026-27 season has been set at $164.961 million"
const cap = new RegExp(
  `Salary Cap for the ${season} season has been set at \\$(\\d{2,3})\\.(\\d{3}) million`
).exec(text);
if (!cap) throw new Error(`The release does not state the ${season} Salary Cap to the thousand.`);
const salaryCap = Number(cap[1]) * 1_000_000 + Number(cap[2]) * 1_000;
// "The moratorium period ends at noon ET on Monday, July 6."
const moratorium = /moratorium period ends at noon ET on \w+, July (\d{1,2})/.exec(text);
if (!moratorium) throw new Error('The release does not state when the moratorium ends.');
const moratoriumDay = `${capYear - 1}-07-${moratorium[1].padStart(2, '0')}`;

const windows = await fetchSeasonWindows('2015-16', season);
const firstGameDays = Object.fromEntries(
  Object.entries(windows).map(([key, window]) => [key, window.first])
);

const sha256 = `sha256:${createHash('sha256').update(html).digest('hex')}`;
const facts = {
  signingSalaryCapYear: capYear,
  salaryCaps: { [String(capYear)]: salaryCap },
  estimatedAveragePlayerSalary: null,
  moratoriumEndsAt: `${moratoriumDay}T12:00:00-04:00`,
  regularSeasonFirstDay: firstGameDays[season],
  firstGameDays,
  lastGameDays: Object.fromEntries(
    Object.entries(windows).filter(([key]) => key < season).map(([key, window]) => [key, window.last])
  ),
  document: {
    provider: 'nba-communications',
    url,
    // The copy stays private; its address and digest let anyone re-check it.
    path: `private:${basename(htmlPath)}`,
    sha256,
    bytes: statSync(htmlPath).size,
    retrievedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    publishedAt,
  },
};
writeFileSync(outputPath, `${JSON.stringify(facts, null, 2)}\n`);
console.log(JSON.stringify({ salaryCap, moratoriumEndsAt: facts.moratoriumEndsAt, seasons: Object.keys(firstGameDays).length }));

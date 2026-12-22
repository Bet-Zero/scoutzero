/** Temporary release check only. No credentials, stored data or workflow changes. */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const hosted = process.env.GITHUB_HEAD_REF === 'architect-december-site-check';
const site = 'https://scoutzero.vercel.app';
const file = 'tmp/december-trade-scan.json';

it.runIf(hosted)('checks all current rosters with the existing league command', () => {
  execFileSync('npm', ['run', 'architect:scan:trades', '--', '--site', site, '--out', file], {
    stdio: ['ignore', 'ignore', 'inherit'],
    timeout: 300000,
  });
  const scan = JSON.parse(readFileSync(file, 'utf8'));
  const rows: {team: string, id: string, status: string, reasons: string[]}[] = scan.players;
  const teams = new Set(rows.map(row => row.team));
  console.log('Live trade scan', scan.startId, scan.worldAsOfDate, teams.size, rows.length);
  const groups = new Map<string,string[]>();
  for (const row of rows) {
    const key = row.status+' '+row.reasons.map(reason=>reason.replace(/[0-9,]+/g,'#')).join(' / ');
    const players = groups.get(key) ?? [];
    players.push(row.id);
    groups.set(key,players);
  }
  for (const [reason,ids] of groups) console.log('Result',ids.length,reason.slice(0,360),ids.slice(0,3).join(' '));
  expect(scan.errors).toHaveLength(0);
  expect(scan.worldAsOfDate).toMatch(/^2026-12-2/);
  expect(teams.size).toBe(30);
  expect(new Set(rows.map(row => row.id)).size).toBe(rows.length);
  expect(rows.filter(r=>r.status==='ready').length).toBeGreaterThan(350);
}, 320000);

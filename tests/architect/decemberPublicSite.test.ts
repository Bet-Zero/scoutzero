/** Temporary release check only. No credentials, stored data or workflow changes. */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chromium, type Locator } from 'playwright';

const hosted = process.env.GITHUB_HEAD_REF === 'architect-december-site-check';
const site = 'https://scoutzero.vercel.app';
const file = 'tmp/december-trade-scan.json';

it.runIf(hosted)('checks all current rosters with the existing league command', () => {
  execFileSync('npm', ['run', 'architect:scan:trades', '--', '--site', site, '--out', file], {
    stdio: ['ignore', 'ignore', 'inherit'],
    timeout: 420000,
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
  expect(rows.length).toBe(527);
  const needs = rows.filter(row=>row.status==='needs-input');
  expect(rows.filter(row=>row.status==='ready').length).toBe(496);
  expect(needs).toHaveLength(31);
  expect(needs.filter(row=>row.reasons[0].startsWith('Bird re-signing needs'))).toHaveLength(10);
  expect(needs.filter(row=>row.reasons[0].startsWith('This extension'))).toHaveLength(13);
  expect(needs.filter(row=>row.reasons[0].startsWith('Two-Way'))).toHaveLength(2);
  expect(needs.filter(row=>row.reasons[0].startsWith('Free-agent'))).toHaveLength(6);
  expect(rows.find(row=>row.id==='khris_middleton')?.status).toBe('ready');
  console.log('496 players ready. 21 timing restrictions and 10 open signing-day questions.');
}, 450000);

async function checkPublishedBooks() {
  const url = site + '/api/architect/sandbox-start';
  const response = await fetch(url);
  assert(response.ok);
  const pin = await response.json();
  assert.match(pin.startId,/^scoutzero-start-2026-12-22-/);
  const startResponse = await fetch(url + '?snapshot=' + encodeURIComponent(pin.snapshotId));
  assert(startResponse.ok);
  const raw = await startResponse.text();
  assert.equal('sha256:' + createHash('sha256').update(raw).digest('hex'), pin.startSha256);
  const start = JSON.parse(raw);
  assert.equal(start.startId, pin.startId);
  assert.equal(start.seasonId, '2026-27');
  assert.equal(start.draft.releaseId,'simulation-current-connected-2026-12-16-v1');
  assert.equal(start.draft.asOf, start.financial.asOf);
  const owners: Record<string, {entitlementIds:string[]}> = start.draft.initialTeams;
  assert.equal(Object.keys(owners).length, 30);
  for (const [owner, right] of [
    ['LAC','ent:CLE:2031:1:own:01d967b1'],
    ['LAC','sim-interest:delivery-SAC_2032_2nd'],
    ['PHX','sim-interest:delivery-NOP_2033_2nd'],
    ['NOP','sim-interest:nyk-bkn-nop-2027:1'],
    ['NOP','sim-interest:delivery-BKN_2028_2nd'],
    ['NOP','sim-interest:hou-dal-phx-2029:last'],
    ['NOP','sim-interest:lal-mem-2027:counter-BKN']
  ]) {
    assert.deepEqual(Object.keys(owners).filter(code=>owners[code].entitlementIds.includes(right)), [owner]);
  }
  const teams = start.financial.teams;
  console.log('Published Team Salary by team', Object.keys(teams).sort().map(team=>
    team+'='+teams[team].totals.totalSalary).join(' '));
  for (const team of ['CHI', 'WAS']) {
    const lines = teams[team].players.map((p: {displayName:string,contract:{salariesByYear:{season:string,capHit:number}[]}}) =>
      p.displayName+'='+p.contract.salariesByYear.find(r=>r.season==='2026-27')?.capHit);
    const dead = teams[team].deadCap.flatMap((p:{amountByYear:{season:string,amount:number}[]}) =>
      p.amountByYear.filter(r=>r.season==='2026-27').map(r=>r.amount));
    console.log('Public cap table', team, lines.join(', '),'dead charges',dead.join(', '));
  }
  const amounts: Record<string,number> = {DEN:211603905, LAC:192491037, IND:207890648,
    ATL:203529923, BOS:200907522, SAC:209692789, TOR:203638309, CHI:167731358, WAS:194462515};
  for (const [code, total] of Object.entries(amounts)) assert.equal(teams[code].totals.totalSalary,total,code);
  assert.equal(teams.DEN.hardCapLevel, 'none');
  assert.equal(teams.LAC.hardCapLevel, 'firstApron');
  const rui = start.contracts.records.find((row:{playerId:string})=>row.playerId==='rui_hachimura');
  assert.equal(rui.resultingState.terms.signingTeam,'LAC');
  assert.equal(rui.resultingState.terms.signedByCurrentTeam,false);
  for (const [team, id, salary, cap] of [
    ['DEN','rui_hachimura',14000000,14000000],
    ['IND','blake_wesley',1705149,1590716],
    ['IND','braden_smith',678882,0],
    ['TOR','tyreke_key',444785,0],
  ] as const) {
    const player = teams[team].players.find((row:{id:string})=>row.id===id);
    const row = player.contract.salariesByYear.find((item:{season:string})=>item.season==='2026-27');
    assert.equal(row.salary,salary);
    assert.equal(row.capHit,cap);
  }
  for (const [team, id] of [['ATL','keaton_wallace'],['BOS','max_shulga'],['SAC','killian_hayes'],['TOR','aj_lawson']]) {
    const event=teams[team].rightsLedger.events.find((row:{playerId:string})=>row.playerId===id);
    assert.equal(event.freeAgentStatus,'UFA');
    assert.equal(event.priorContract.wasOneSeasonMinimumContract,true);
  }
  console.log('Published snapshot matches manifest, current salary books, four cap holds and seven unique draft interests', pin.startId);
}

it.runIf(hosted)('checks the current public data', checkPublishedBooks, 90000);

// Exercises only a disposable, unsigned browser's own Sandbox on the normal URL.
async function checkProductionGuest() {
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true });
  try {
    const page = await browser.newPage({viewport: {width: 1280, height: 720}});
    page.setDefaultTimeout(80000);
    const visit = async (team: string, name: string) => {
      await page.goto(site + '/gm/' + team, {waitUntil:'domcontentloaded'});
      await page.getByText(new RegExp('^' + name + '$', 'i')).first().waitFor();
      const body = await page.locator('body').innerText();
      assert(body.includes('Sandbox') && body.includes('2026-12-22'), team + ' current Sandbox');
      return body;
    };
    const denver = await visit('DEN','Rui Hachimura');
    assert(!/Aaron Gordon/i.test(denver) && /15 \/ 15 roster · 3 \/ 3 two-way/i.test(denver));
    for (const value of ['$211,603,905', '−$46.6M', '$216.6M']) assert(denver.includes(value), 'Denver payroll ' + value);
    const clippers = await visit('LAC','Aaron Gordon');
    assert(!/Rui Hachimura/i.test(clippers));
    const indiana = await visit('IND','Blake Wesley');
    assert(/Braden Smith/i.test(indiana));
    const tor = await visit('TOR','Tyreke Key');
    assert(tor.includes('$203,638,309'));
    const signButton = page.getByTestId('cap-sheet-full-sign-free-agent-button');
    assert(await signButton.evaluate(el=>getComputedStyle(el).backgroundColor!==getComputedStyle(el).color));
    await signButton.click();
    await page.getByLabel('Search free agents', {exact:true}).first().waitFor({timeout:9000})
      .catch(async()=>{await page.getByText(/203 eligible players/i).first().waitFor()});
    await visit('TOR','Tyreke Key');
    await page.setViewportSize({width:390,height:844});
    const row = page.getByTestId('cap-sheet-full-fa-decision-row').first();
    const cell = row.getByTestId('cap-sheet-full-fa-resign-cell');
    await cell.waitFor();
    assert.equal(await cell.getByTestId('fa-bird-rights').getAttribute('title'),'Non-Bird rights');
    await page.waitForFunction(()=>{
      const el = document.querySelector('[data-testid="cap-sheet-full-fa-resign-cell"]')!;
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.right-1,r.top+r.height/2));
    });
    await cell.click();
    await page.getByText('Re-sign Player',{exact:true}).first().waitFor();
    assert((await page.locator('body').innerText()).includes('A.J. Lawson is currently a Free Agent'));
    await page.getByRole('button',{name:'Cancel',exact:true}).first().click();
    await page.setViewportSize({width:1280,height:720});
    console.log('Guest roster, contract and money checks passed for Denver, LA, Indiana and Toronto');
    const chi = await visit('CHI','Matas Buzelis');
    const startSalary = Number((chi.match(/TEAM SALARY\s+\$([\d,]{8,})/i)?.[1] ?? '').replaceAll(',',''));
    assert(startSalary>0,'Chicago team salary visible');
    const payroll = (amount:number) => '$'+amount.toLocaleString('en-US');
    const dialog = page.getByRole('dialog', {name:/Trade Machine/i});
    const card = (team:string) => dialog.getByTestId('trade-team-card-' + team);
    const open = async () => {
      await page.getByRole('tab',{name:/^Trade Machine$/i}).click();
      await card('CHI').waitFor();
      const picker = dialog.locator('label',{hasText:/^Select Team$/}).locator('xpath=following-sibling::select[1]');
      if (!await picker.count()) await dialog.getByRole('button',{name:/^Add Team$/i}).click();
      await picker.first().selectOption('wizards');
      await card('WAS').waitFor();
    };
    const move = async (row:Locator,to:string) => {
      await row.getByRole('button',{name:'•••'}).click();
      await page.getByRole('button',{name:new RegExp('^Trade to '+to+'$','i')}).click();
    };
    const players = async (team:string) => card(team).getByRole('button',{name:/^(Players|Plr)( \(\d+\))?$/i}).click();
    const playerRow = (team:string,name:string) => card(team).getByAltText(new RegExp('^'+name+'$','i')).first().locator('xpath=ancestor::div[.//button[normalize-space()="•••"]][1]');
    const picks = async (team:string) => card(team).getByRole('button',{name:/^(Picks|Pck)( \(\d+\))?$/i}).click();
    const first = (team:string,year:number) => card(team).locator('[data-entitlement-id^="ent:CHI:'+year+':1:own:"]');
    const validate = dialog.getByRole('button',{name:/^Validate Trade$/i});
    const apply = dialog.getByRole('button',{name:/^Apply Trade$/i});
    await open();
    await picks('CHI');
    await move(first('CHI',2028),'Washington Wizards');
    await move(first('CHI',2029),'Washington Wizards');
    await picks('WAS');
    await move(card('WAS').locator('[data-entitlement-id^="ent:WAS:2033:1:own:"]'),'Chicago Bulls');
    await validate.click();
    await dialog.getByText(/Stepien rule.*CHI.*2028 and 2029/i).first().waitFor();
    assert(!/invalid destination|connected-possession/.test(await dialog.innerText()));
    assert(await apply.isDisabled(), 'consecutive outgoing firsts must block Apply');
    console.log('Invalid pick trade blocked');
    await dialog.getByRole('button',{name:'Reset Trade',exact:true}).click();
    await visit('CHI','Matas Buzelis');
    await open();
    await players('CHI');
    await move(playerRow('CHI','Matas Buzelis'),'Washington Wizards');
    await players('WAS');
    await move(playerRow('WAS','Khris Middleton'),'Chicago Bulls');
    await picks('CHI');
    await move(first('CHI',2028),'Washington Wizards');
    for (const team of ['CHI','WAS']) await card(team).getByLabel('Elected path',{exact:true}).selectOption('STANDARD_TPE');
    await validate.click();
    await dialog.getByText(/^Ready( with warnings)?$/i).first().waitFor();
    assert(await apply.isEnabled());
    await validate.click();
    await dialog.getByText(/^Ready( with warnings)?$/i).first().waitFor();
    assert(await apply.isEnabled());
    await apply.click();
    await dialog.waitFor({state:'hidden',timeout:90000});
    await page.getByRole('tab',{name:/^Trade Machine$/i}).waitFor();
    await page.getByText(/^Khris Middleton$/i).first().waitFor();
    console.log('Player-plus-pick trade validated and applied');
    await page.reload({waitUntil:'domcontentloaded'});
    await page.getByText(/^Khris Middleton$/i).first().waitFor();
    const after = await page.locator('body').innerText();
    assert(after.includes(payroll(startSalary-124248)) && !/Matas Buzelis/i.test(after),'Chicago payroll and reload');
    const was = await visit('WAS','Matas Buzelis');
    assert(was.includes('$194,586,763') && !/Khris Middleton/i.test(was),'Washington payroll and reload');
    await visit('CHI','Khris Middleton');
    await open();
    await picks('CHI');
    await first('CHI',2029).waitFor();
    assert.equal(await first('CHI',2028).count(),0);
    await picks('WAS');
    await first('WAS',2028).waitFor();
    assert.equal(await first('WAS',2028).count(),1);
    assert.equal(await first('WAS',2029).count(),0);
    console.log('Reload retained the exact $124,248 transfer, new rosters and single ownership of the correct pick');
    await visit('CHI','Khris Middleton');
    await page.getByTestId('cockpit-world-menu-trigger').click();
    page.once('dialog', dlg=>dlg.accept());
    await page.getByRole('button',{name:'Reset Sandbox',exact:true}).click();
    await page.getByText(/^Matas Buzelis$/i).first().waitFor();
    assert((await page.locator('body').innerText()).includes(payroll(startSalary)));
    console.log('Reset restored original payroll and players');
    await visit('DEN','Rui Hachimura');
    await page.getByTestId('cockpit-world-menu-trigger').click();
    await page.getByTitle('Create new world',{exact:true}).click();
    await page.getByLabel('World Name',{exact:true}).waitFor();
    console.log('World creation dialog opened without submitting an account change');
  } finally {
    await browser.close();
  }
}

it.runIf(hosted)('checks a disposable guest Sandbox on the normal site', checkProductionGuest, 660000);

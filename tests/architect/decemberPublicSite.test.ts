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
  const amounts: Record<string,number> = {"ATL":203529923,"BKN":164794850,"BOS":200907522,"CHA":171030614,"CHI":167731358,"CLE":207150518,"DAL":189066094,"DEN":211603905,"DET":196683294,"GSW":223287852,"HOU":204682781,"IND":207890648,"LAC":192491037,"LAL":200897322,"MEM":161868236,"MIA":206189256,"MIL":187760790,"MIN":217380376,"NOP":194948652,"NYK":220861653,"OKC":217648521,"ORL":220297090,"PHI":209635892,"PHX":216208832,"POR":192093473,"SAC":209692789,"SAS":226275120,"TOR":203638309,"UTA":191462722,"WAS":194462515};
  for (const [code, total] of Object.entries(amounts)) assert.equal(teams[code].totals.totalSalary,total,code);
  const uplift=teams.MEM.salaryBookInputs.apronAdjustments.lineItems.find((x:{id:string})=>x.id.includes('lawson_lovering:dead-'));
  assert.equal(uplift?.amount,Math.round(2449421 * 10 / 174) - 125581);
  assert.equal(teams.MIN.totals.guaranteedSalary,212172096);
  assert.equal(teams.LAL.totals.guaranteedSalary,196891381);
  console.log('Confirmed 30 payrolls, Memphis apron adjustment and reported guarantees');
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
    ['CHI','drew_peterson',1750018,1750018],
    ['LAL','luka_doncic',49488300,49488300],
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
  const freeAgents: { id: string, bio: { yearsOfService: number | null } }[] = start.freeAgents;
  assert.equal(freeAgents.length, 203);
  assert(freeAgents.every(p => Number.isSafeInteger(p.bio.yearsOfService) && Number(p.bio.yearsOfService) >= 0));
  for (const id of ['alex_toohey','eli_john_ndiaye','tamar_bates']) {
    assert.equal(freeAgents.find(p => p.id === id)?.bio.yearsOfService, 1);
  }
  console.log('All 203 available free agents have service counts including the three prior Two-Way seasons.');
  // An older World still needs its original public version after the
  // Memphis charge changed. Read the immutable start without opening a World.
  const previousId = '2026-12-22-e805d317373a';
  const previous = await fetch(url + '?snapshot=' + previousId);
  assert(previous.ok);
  const previousStart = await previous.json();
  assert.equal(previousStart.startId, 'scoutzero-start-' + previousId);
  assert.equal(previousStart.financial.teams.MEM.totals.totalSalary, 161_742_655);
  assert.equal(teams.MEM.totals.totalSalary, 161_868_236);
  assert.equal((await fetch(site + '/api/architect/world')).status, 405);
  console.log('The previous public snapshot retained its original payroll and the World endpoint is present.');
  console.log('Published snapshot matches manifest, current salary books, four cap holds and seven unique draft interests', pin.startId);
  return amounts;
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
      await page.waitForFunction(()=>document.body.innerText.includes('Sandbox') && document.body.innerText.includes('2026-12-22'));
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
    const offer=page.getByTestId('edit-contract-modal');
    const button=offer.getByTestId('edit-contract-confirm-action-button');
    const startOffer=async (amount:string) => {
      await offer.getByTestId('contract-action-resign').check();
      await offer.getByText(/Rights\/Exception: Non-Bird/).waitFor();
      assert((await offer.innerText()).includes('Raises up to 5% • Max 4 yrs'));
      const years=offer.getByTestId('contract-years');
      assert.equal(await years.inputValue(),'1');
      assert(await years.locator('option[value="5"]').isDisabled());
      const salary=offer.getByLabel('Salary for 2026-27');
      await salary.fill('');
      await salary.pressSequentially(amount, {delay:20});
      assert.equal(await salary.inputValue(),'$'+Number(amount).toLocaleString('en-US'));
      assert(await offer.evaluate(el=>Array.from(el.querySelectorAll('select,input[inputmode=decimal]')).every(control=>control.getBoundingClientRect().right<=innerWidth)));
    };
    await startOffer('2850000');
    await button.click();
    await offer.getByText(/Signing would exceed first apron hard cap ceiling/i).first().waitFor();
    console.log('Toronto Non-Bird rights displayed and hard cap enforced at phone width');
    await offer.getByRole('button',{name:'Cancel',exact:true}).first().click();
    await page.setViewportSize({width:1280,height:720});
    const torReload=await visit('TOR','Tyreke Key');
    assert(torReload.includes('$203,638,309'));
    const beforeBoston = await visit('BOS','Max Shulga');
    assert(beforeBoston.includes('$200,907,522'));
    await page.getByTestId('cap-sheet-full-fa-decision-row').filter({hasText:/Shulga/}).first().getByTestId('cap-sheet-full-fa-resign-cell').click();
    await startOffer('2420000');
    await button.click();
    await offer.waitFor({state:'hidden'});
    const signed=await visit('BOS','Max Shulga');
    assert(signed.includes('$201,142,406') && signed.includes('15 / 15 roster'));
    assert.equal(await page.getByTestId('cap-sheet-full-fa-decision-row').filter({hasText:/Shulga/}).count(),0);
    console.log('Boston re-sign replaced the hold with a one-year salary and survived reload');
    console.log('Guest roster, contract and money checks passed for Denver, LA, Indiana and Toronto');
    const portland = await visit('POR', 'Damian Lillard');
    assert(portland.includes('$192,093,473'));
    await page.getByRole('tab', { name: /Free Agency/i }).first().click();
    await page.getByText('202 results', { exact: true }).first().waitFor();
    const search = page.getByPlaceholder('Search name, team, or position...');
    await search.fill('Coffey');
    await page.getByText(/Coffey/i).first().waitFor();
    await page.getByRole('button', { name: '•••', exact: true }).first().click();
    await page.getByRole('button', { name: /^Sign Free Agent$/i }).click();
    await offer.waitFor();
    await offer.getByRole('radio',{name:/Sign Free Agent/i}).first().check();
    await offer.getByLabel('Signing mechanism').selectOption('Full MLE');
    await offer.getByTestId('contract-years').selectOption('1');
    assert((await offer.innerText()).includes('$2,096,496 - $15,044,000'), 'Dated salary floor');
    await offer.getByText('No active contract', {exact:true}).waitFor();
    const incoming = offer.getByLabel('Salary for 2026-27');
    await incoming.fill('');
    await incoming.pressSequentially('5000000', { delay: 25 });
    assert.equal(await incoming.inputValue(), '$5,000,000');
    await button.click();
    await offer.waitFor({ state: 'hidden' });
    await page.getByRole('tab',{name:/Full Cap Table/i}).first().click();
    await page.getByText('$197,093,473',{exact:true}).first().waitFor();
    assert((await visit('POR', 'Amir Coffey')).includes('$197,093,473'));
    const phoenix = await visit('PHX', 'Devin Booker');
    assert(phoenix.includes('$213,759,411') && !/Coffey/i.test(phoenix));
    console.log('Free-agent signing survived reload and removed the $2,449,421 hold from Phoenix');
    const chi = await visit('CHI','Matas Buzelis');
    const startSalary=167731358;
    const payroll = (amount:number) => '$'+amount.toLocaleString('en-US');
    assert(chi.includes(payroll(startSalary)),'Chicago payroll reflects revised contract');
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
    await page.getByRole('tab',{name:/Full Cap Table/i}).first().click();
    await page.getByText(/^Khris Middleton$/i).first().waitFor();
    const after = await page.locator('body').innerText();
    assert(after.includes(payroll(startSalary-124248)) && !/Matas Buzelis/i.test(after),'Chicago payroll and reload');
    const was = await visit('WAS','Matas Buzelis');
    assert(was.includes('$194,586,763') && !/Khris Middleton/i.test(was),'Washington payroll and reload');
    await visit('CHI','Khris Middleton');
    for(const tab of ['Team History','Compare','Guide']){
      await page.getByRole('tab',{name:tab,exact:true}).click();
      await page.waitForTimeout(1100);
      const changed=await page.locator('body').innerText();
      console.log('AFTER TRADE',tab,'players',/Middleton|Buzelis/i.test(changed),'pick year',/2028/.test(changed),'salary change',/124,248|124.2K/i.test(changed),'raw fields',/capTotalDelta|draftAssetDelta|exceptionDelta|eventId|view model/.test(changed),'missing',/needs input/i.test(changed));
    }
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
    assert((await visit('BOS','Max Shulga')).includes('$200,907,522'));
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

it.runIf(hosted)('walks every team page on desktop and phone', async () => {
  const browser = await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});
  try{
    const page = await browser.newPage({viewport:{width:1280,height:720}});
    page.setDefaultTimeout(75000);
    const errors:string[]=[];
    page.on('pageerror', e=>errors.push(e.name));
    await page.goto(site+'/gm',{waitUntil:'domcontentloaded'});
    await page.getByText(/30 of 30 team snapshots loaded/i).first().waitFor();
    const rows=await page.locator('[data-testid^=league-view-team-row]').allInnerTexts();
    console.log('League on a first visit',rows.length,'estimated',rows.filter(r=>/Team \(est\.\)/i.test(r)).length,'missing',rows.filter(r=>/needs input/i.test(r)).length);
    await page.goto(site+'/gm/SAS',{waitUntil:'domcontentloaded'});
    await page.getByTestId('cockpit-status-total-cap-value').waitFor();
    async function inspect(name:string){
      for(const width of [1280,390]){
        await page.setViewportSize({width,height:width===390?844:720});
        await page.waitForTimeout(450);
        const body=await page.locator('body').innerText();
        const findings:Record<string,RegExp>={
          needsInput:/needs input/i, rawField:/capTotalDelta|draftAssetDelta|exceptionDelta|eventId|view model/,
          wrongWorld:/committed world|active world\s+saved world\s+sandbox/i, noWarnings:/No warnings observed/i,
          rawSeason:/season 2027\b/i, noPicks:/pick inventory is not available/i,
          deferred:/deferred \/ unavailable/i, noAmount:/TAX SALARY\s+Measured/i, capEstimate:/est\. team salary/i,
          invalid:/NaN|\bundefined\b|\[object Object\]|source\/version/i,
          conflict:/salary books need|league read failed/i
        };
        const flags=Object.entries(findings).filter(([,re])=>re.test(body)).map(([label])=>label);
        const hidden=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1);
        console.log('PUBLIC PAGE',name,width,'flags',flags.join(','),'page overflow',hidden);
        assert(!flags.includes('invalid')&&!flags.includes('conflict'));
      }
      await page.setViewportSize({width:1280,height:720});
    }
    const tab=async (name:string)=>page.getByRole('tab',{name,exact:true}).click();
    for(const name of ['Roster','Cap Sheet','Free Agency','Team History','Compare','Guide','Full Cap Table','Trade Machine']){
      await tab(name);
      if(name==='Free Agency')await page.getByPlaceholder('Search name, team, or position...').waitFor();
      if(name==='Trade Machine')await page.getByTestId('trade-team-card-SAS').waitFor();
      await inspect(name);
      if(name==='Trade Machine'){
        const text=await page.getByTestId('trade-team-card-SAS').innerText();
        console.log('Trade card labels estimates',/est\. team salary|estimated team salary/i.test(text),'shows tax room',/tax room/i.test(text));
      }
    }
    await page.getByTestId('trade-overlay-close').click();
    await page.getByTestId('cockpit-world-menu-trigger').click();
    await inspect('World menu');
    assert.deepEqual(errors,[]);
  } finally {await browser.close()}
},360000);

it.runIf(hosted)('checks all 30 live cap tables',async()=>{
  const browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1280,height:720}});
    page.setDefaultTimeout(75000);
    const totals = await checkPublishedBooks();
    for (const [code, total] of Object.entries(totals)) {
      await page.goto(site + '/gm/' + code, {waitUntil:'domcontentloaded'});
      const cell = page.locator('[data-salary-cap-year="2027"][data-testid^="cap-sheet-full-total-cell"]').first();
      await cell.waitFor();
      const current = await cell.innerText();
      assert(current.includes('$'+total.toLocaleString('en-US')), code + ' total ' + current);
      const estimate = ['SAS','UTA','CHA','DET'].includes(code);
      assert.equal(/estimated/i.test(current),estimate,code);
      const strip = page.getByTestId('cockpit-team-status-strip');
      const labels = await strip.innerText();
      assert(!/needs input|apr 11|salary books need/i.test(labels), code + ' header');
      assert.equal(/est\. team salary/i.test(labels),estimate,code);
      assert.match(labels,/est\. tax room/i);
      const space = (d:number) => (d<0?'−':'')+'$'+
        (Math.abs(d)>=1e6 ? (Math.abs(d)/1e6).toFixed(1)+'M' : (Math.abs(d)/1e3).toFixed(1)+'K');
      assert.equal(await page.getByTestId('cockpit-status-cap-space-value').innerText(), space(164961000-total),code);
      assert.equal(await page.getByTestId('cockpit-status-tax-salary-value').innerText(), space(200428000-total),code);
      assert.equal(await strip.getAttribute('data-tax-salary'),null);
      const warning = page.getByTestId('cap-sheet-full-rights-totals-incomplete');
      assert.equal(await warning.count(),estimate ? 1 : 0,code);
      if(estimate) assert.match(await warning.innerText(),/reported cap hold.*\$/);
      for (const option of await page.locator('[data-action-exposure-classification="Needs input"]').all()) {
        assert.doesNotMatch(await option.innerText(), /needs input/i);
        assert.match(await option.innerText(), /\$/);
        assert.match(await option.getAttribute('title') ?? '',/decision unavailable/);
      }
      assert((await strip.evaluate(el=>Array.from(el.querySelectorAll('.truncate')).every(d=>d.scrollWidth<=d.clientWidth+1))),code+' header fits');
      console.log('Live cap table OK',code,estimate?'estimated':'confirmed');
    }

  } finally {await browser.close()}
}, 750000);
